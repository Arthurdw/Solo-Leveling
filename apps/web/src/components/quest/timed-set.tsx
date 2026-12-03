import { type ReactNode, useEffect, useRef, useState } from "react"
import { useHoldUpdates } from "@/lib/app-update"
import { ArrowRight, Minus, Plus, Volume2, VolumeX, X } from "lucide-react"
import type { LogKind } from "@/api/types"
import { burst, celebrate } from "@/components/fx"
import { Button } from "@/components/ui/button"
import { SysTitle } from "@/components/hud"
import { bell, primeAudio, setSoundOn, sfx, soundOn, useNow, useWakeLock, vibrate } from "@/lib/device"
import { clock, stopwatch } from "@/lib/format"
import { logEntry, nextSet } from "@/lib/log"
import { cn } from "@/lib/utils"

export interface TimedSetSpec {
  date: string
  kind: LogKind
  ref: string
  label: string
  /** Suggested rep count for the set. */
  target: number
  /** Time trial: one long set against the clock. */
  trial?: boolean
}

/** Today's running total for the item, kept live by the caller. */
export interface SetProgress {
  done: number
  target: number
  /** Planned set sizes (rep objectives); the next set follows them. */
  sets?: number[]
}

/** The next unfinished item of the day, offered once this one's goal is met. */
export interface NextTask {
  label: string
  open: () => void
}

type Phase =
  | { name: "ready" }
  | { name: "countin"; goAt: number }
  | { name: "running"; startedAt: number; taps: number[] }
  | { name: "confirm"; startedAt: number; endedAt: number; taps: number[]; count: number }
  | { name: "goal" }
  | { name: "rest"; until: number }

const COUNT_IN = 3
/** The rest timer counts the last seconds out loud. */
const REST_COUNT = 5
/** Back after longer than this past the rest's end: don't start a set behind the user's back. */
const STALE_MS = 3000

function nextSize(p: SetProgress): number {
  if (p.sets?.length) return nextSet(p.sets, p.done)
  const left = p.target - p.done
  return left > 0 ? Math.min(left, 25) : 10
}

/**
 * Full-screen timed set: count-in, big timer, optional tap-to-count, confirm
 * the reps, then a rest countdown that can roll straight into the next set.
 * Meeting the day's goal stops the loop and asks what's next.
 */
export function TimedSet({
  spec,
  restSeconds,
  autoStart,
  progress,
  next,
  onClose,
}: {
  spec: TimedSetSpec
  restSeconds: number
  autoStart: boolean
  progress?: SetProgress
  next?: NextTask | null
  onClose: () => void
}) {
  const [phase, setPhase] = useState<Phase>({ name: "ready" })
  const [saving, setSaving] = useState(false)
  const [sound, setSound] = useState(soundOn)
  const timed = phase.name === "running" || phase.name === "rest" || phase.name === "countin"
  const now = useNow(100, timed)
  useWakeLock(phase.name !== "confirm" && phase.name !== "goal")
  useHoldUpdates(true)

  const size = progress && !spec.trial ? nextSize(progress) : spec.target
  const busy = phase.name === "running" || phase.name === "countin"

  // Close on Escape unless a set is under way.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [busy, onClose])

  // Counted seconds before a set (count-in, end of rest), then go.
  const lastCount = useRef<number | null>(null)
  useEffect(() => {
    const end = phase.name === "countin" ? phase.goAt : phase.name === "rest" ? phase.until : null
    if (end === null) {
      lastCount.current = null
      return
    }
    const left = Math.ceil((end - now) / 1000)
    if (left > 0) {
      if (left <= REST_COUNT && lastCount.current !== left) {
        lastCount.current = left
        sfx.count(left)
        vibrate(40)
      }
      return
    }
    if (lastCount.current === 0) return
    lastCount.current = 0
    const fresh = now - end < STALE_MS
    if (phase.name === "countin" || (autoStart && fresh)) {
      sfx.go()
      vibrate(120)
      // The countdown ends on the clock, not on a user event.
      // oxlint-disable-next-line react/set-state-in-effect
      setPhase({ name: "running", startedAt: fresh ? end : Date.now(), taps: [] })
    } else {
      bell(880)
      vibrate([200, 100, 200])
    }
  }, [phase, now, autoStart])

  const toggleSound = () => {
    const on = !sound
    setSoundOn(on)
    setSound(on)
    if (on) {
      primeAudio()
      sfx.blip()
    }
  }

  const start = () => {
    primeAudio()
    lastCount.current = null
    vibrate(20)
    setPhase({ name: "countin", goAt: Date.now() + COUNT_IN * 1000 })
  }

  const tap = () => {
    if (phase.name !== "running") return
    const taps = [...phase.taps, Date.now() - phase.startedAt]
    if (taps.length === size) sfx.target()
    else sfx.tick()
    vibrate(8)
    setPhase({ ...phase, taps })
  }

  const done = () => {
    if (phase.name !== "running") return
    sfx.stop()
    vibrate(30)
    setPhase({
      name: "confirm",
      startedAt: phase.startedAt,
      endedAt: Date.now(),
      taps: phase.taps,
      count: phase.taps.length > 0 ? phase.taps.length : size,
    })
  }

  const rest = () => {
    if (restSeconds > 0) setPhase({ name: "rest", until: Date.now() + restSeconds * 1000 })
    else setPhase({ name: "ready" })
  }

  const save = async () => {
    if (phase.name !== "confirm" || phase.count <= 0) return
    setSaving(true)
    try {
      const before = progress?.done ?? 0
      const seconds = (phase.endedAt - phase.startedAt) / 1000
      await logEntry(
        spec.date,
        {
          kind: spec.kind,
          target_ref: spec.ref,
          amount: phase.count,
          started_at: new Date(phase.startedAt).toISOString(),
          ended_at: new Date(phase.endedAt).toISOString(),
          ...(phase.taps.length === phase.count ? { rep_offsets_ms: phase.taps } : {}),
        },
        `${phase.count} ${spec.label.toLowerCase()} in ${clock(seconds)}`,
      )
      if (progress && before < progress.target && before + phase.count >= progress.target) {
        setPhase({ name: "goal" })
        vibrate([180, 80, 180, 80, 360])
        // After the "saved" chirp, and once the goal window is on screen.
        setTimeout(() => {
          sfx.goal()
          celebrate(window.innerWidth / 2, window.innerHeight * 0.32)
        }, 180)
      } else if (spec.trial || restSeconds <= 0) onClose()
      else rest()
    } finally {
      setSaving(false)
    }
  }

  const tally = progress && (
    <p className="num mt-3 text-sm text-haze">
      Today <span className="text-frost">{progress.done}</span> / {progress.target}
    </p>
  )

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Timed set: ${spec.label}`}
      className="fixed inset-0 z-50 flex flex-col bg-void pt-safe pb-safe"
    >
      <header className="flex items-center justify-between gap-2 px-4 pt-2">
        <SysTitle as="h2">{spec.trial ? "Time trial" : "Timed set"}</SysTitle>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={sound ? "Mute sounds" : "Turn sounds on"}
            aria-pressed={!sound}
            onClick={toggleSound}
          >
            {sound ? <Volume2 /> : <VolumeX />}
          </Button>
          {!busy && (
            <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
              <X />
            </Button>
          )}
        </div>
      </header>

      {phase.name === "ready" && (
        <div className="flex flex-1 flex-col justify-between px-5 pb-5">
          <div className="pt-10 text-center">
            <p className="text-haze">{spec.label}</p>
            <p className="num mt-2 text-7xl font-bold text-frost">{size}</p>
            <p className="mt-1 text-haze">{spec.trial ? "as fast as you can" : "reps this set"}</p>
            {tally}
            <p className="mx-auto mt-8 max-w-xs text-sm text-haze">
              Tap the screen on each rep to count it, or just press Done at the end and enter the number.
            </p>
          </div>
          <Button size="lg" className="h-16 w-full text-lg" onClick={start}>
            Start
          </Button>
        </div>
      )}

      {phase.name === "countin" && (
        <div className="flex flex-1 flex-col items-center justify-between px-5 pb-5">
          <div className="flex flex-1 flex-col items-center justify-center">
            <span
              key={Math.ceil((phase.goAt - now) / 1000)}
              className="count-pop num text-[min(48vw,14rem)] leading-none font-bold text-glow glow-text"
              aria-live="assertive"
            >
              {Math.max(1, Math.ceil((phase.goAt - now) / 1000))}
            </span>
            <p className="mt-6 text-haze">
              Get in position. <span className="num text-frost">{size}</span> {spec.label.toLowerCase()}.
            </p>
          </div>
          <Button variant="ghost" className="w-full" onClick={() => setPhase({ name: "ready" })}>
            Cancel
          </Button>
        </div>
      )}

      {phase.name === "running" && (
        <div className="flex flex-1 flex-col px-5 pb-5">
          <p className="num pt-6 text-center text-5xl text-glow glow-text" aria-live="off">
            {stopwatch(now - phase.startedAt)}
          </p>
          <button
            type="button"
            onClick={(e) => {
              tap()
              const hit = phase.taps.length + 1 === size
              burst(
                e.clientX || window.innerWidth / 2,
                e.clientY || window.innerHeight / 2,
                hit ? { count: 40, power: 380, rings: 2 } : { count: 8, power: 180, rings: 1 },
              )
            }}
            className="mt-5 flex flex-1 touch-manipulation flex-col items-center justify-center rounded-md border border-frame bg-abyss select-none active:bg-arc/10"
            aria-label={`Count a rep. ${phase.taps.length} counted`}
          >
            <span className="num text-[7rem] leading-none font-bold text-frost">{phase.taps.length}</span>
            <span className="mt-3 text-sm text-haze">
              {phase.taps.length === 0 ? "Tap here on each rep" : `of ${size}`}
            </span>
          </button>
          <Button size="lg" className="mt-4 h-16 w-full text-lg" onClick={done}>
            Done
          </Button>
        </div>
      )}

      {phase.name === "confirm" && (
        <div className="flex flex-1 flex-col justify-between px-5 pb-5">
          <div className="pt-10 text-center">
            <p className="text-haze">How many reps?</p>
            <div className="mt-4 flex items-center justify-center gap-5">
              <Button
                variant="outline"
                size="icon-lg"
                aria-label="One less"
                onClick={() => setPhase({ ...phase, count: Math.max(0, phase.count - 1) })}
              >
                <Minus />
              </Button>
              <span className="num w-32 text-7xl font-bold text-frost" aria-live="polite">
                {phase.count}
              </span>
              <Button
                variant="outline"
                size="icon-lg"
                aria-label="One more"
                onClick={() => setPhase({ ...phase, count: phase.count + 1 })}
              >
                <Plus />
              </Button>
            </div>
            <p className="mt-6 text-haze">
              Time <span className="num text-frost">{stopwatch(phase.endedAt - phase.startedAt)}</span>
              {phase.count > 0 && (
                <>
                  {"  "}
                  <span className="num text-frost">
                    {(phase.count / ((phase.endedAt - phase.startedAt) / 60000)).toFixed(1)}
                  </span>{" "}
                  reps/min
                </>
              )}
            </p>
          </div>
          <div className="space-y-2">
            <Button size="lg" className="h-16 w-full text-lg" onClick={save} disabled={saving || phase.count <= 0}>
              Save set
            </Button>
            <Button variant="ghost" className="w-full" onClick={onClose}>
              Discard
            </Button>
          </div>
        </div>
      )}

      {phase.name === "goal" && (
        <div className="flex flex-1 flex-col justify-between px-5 pb-5">
          <div className="pt-12 text-center">
            <SysTitle className="justify-center">Goal complete</SysTitle>
            <p className="mt-5 font-heading text-3xl font-bold text-balance text-frost glow-text">{spec.label}</p>
            {progress && (
              <p className="num mt-2 text-5xl font-bold text-glow glow-text">
                {progress.done}
                <span className="text-2xl text-haze"> / {progress.target}</span>
              </p>
            )}
            <p className="mx-auto mt-5 max-w-xs text-haze">
              Today's goal for this one is done. Extra sets still count.
            </p>
          </div>
          <div className="space-y-2">
            {next && (
              <Button size="lg" className="h-16 w-full text-lg" onClick={next.open}>
                Next: {next.label}
                <ArrowRight />
              </Button>
            )}
            <Button
              size="lg"
              variant={next ? "outline" : "default"}
              className={cn("w-full", !next && "h-16 text-lg")}
              onClick={onClose}
            >
              Done
            </Button>
            <Button variant="ghost" className="w-full" onClick={rest}>
              Keep going
            </Button>
          </div>
        </div>
      )}

      {phase.name === "rest" && (
        <RestView
          remaining={Math.max(0, (phase.until - now) / 1000)}
          total={restSeconds}
          size={size}
          label={spec.label}
          autoStart={autoStart}
          tally={tally}
          onNext={start}
          onClose={onClose}
        />
      )}
    </div>
  )
}

function RestView({
  remaining,
  total,
  size,
  label,
  autoStart,
  tally,
  onNext,
  onClose,
}: {
  remaining: number
  total: number
  size: number
  label: string
  autoStart: boolean
  tally: ReactNode
  onNext: () => void
  onClose: () => void
}) {
  const over = remaining <= 0
  const secs = Math.ceil(remaining)
  const counting = !over && secs <= REST_COUNT
  return (
    <div className="flex flex-1 flex-col justify-between px-5 pb-5">
      <div className="pt-10 text-center">
        <p className="text-haze">{over ? "Rest over" : "Rest"}</p>
        {counting ? (
          <p key={secs} className="count-pop num mt-2 text-7xl font-bold text-glow glow-text" aria-live="assertive">
            {secs}
          </p>
        ) : (
          <p className={cn("num mt-2 text-7xl font-bold", over ? "text-glow glow-text" : "text-frost")}>
            {clock(secs)}
          </p>
        )}
        <div className="mx-auto mt-6 h-1 max-w-xs overflow-hidden rounded-[1px] bg-frame/60">
          <div
            className="h-full bg-arc transition-[width] duration-200"
            style={{ width: `${(1 - remaining / total) * 100}%` }}
          />
        </div>
        <p className="mt-6 text-haze">
          Next: <span className="num text-frost">{size}</span> {label.toLowerCase()}
          {autoStart && !over && ". Starts on its own."}
        </p>
        {tally}
      </div>
      <div className="space-y-2">
        <Button size="lg" className="h-16 w-full text-lg" onClick={onNext}>
          {over ? "Next set" : "Start now"}
        </Button>
        <Button variant="ghost" className="w-full" onClick={onClose}>
          Finish
        </Button>
      </div>
    </div>
  )
}
