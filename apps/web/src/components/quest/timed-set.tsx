import { useEffect, useRef, useState } from "react"
import { useHoldUpdates } from "@/lib/app-update"
import { Minus, Plus, X } from "lucide-react"
import type { LogKind } from "@/api/types"
import { burst } from "@/components/fx"
import { Button } from "@/components/ui/button"
import { SysTitle } from "@/components/hud"
import { bell, primeAudio, useNow, useWakeLock, vibrate } from "@/lib/device"
import { clock, stopwatch } from "@/lib/format"
import { logEntry } from "@/lib/log"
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

type Phase =
  | { name: "ready" }
  | { name: "running"; startedAt: number; taps: number[] }
  | { name: "confirm"; startedAt: number; endedAt: number; taps: number[]; count: number }
  | { name: "rest"; until: number }

/**
 * Full-screen timed set: big timer, optional tap-to-count, confirm the reps,
 * then a rest countdown.
 */
export function TimedSet({
  spec,
  restSeconds,
  onClose,
}: {
  spec: TimedSetSpec
  restSeconds: number
  onClose: () => void
}) {
  const [phase, setPhase] = useState<Phase>({ name: "ready" })
  const [saving, setSaving] = useState(false)
  const live = phase.name === "running" || phase.name === "rest"
  const now = useNow(phase.name === "running" ? 100 : 250, live)
  useWakeLock(phase.name !== "confirm")
  useHoldUpdates(true)

  // Close on Escape unless a set is in progress.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase.name !== "running") onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [phase.name, onClose])

  // Rest finished: sound + vibration, once.
  const restDone = useRef(false)
  useEffect(() => {
    if (phase.name !== "rest") {
      restDone.current = false
      return
    }
    if (!restDone.current && now >= phase.until) {
      restDone.current = true
      bell(880)
      vibrate([200, 100, 200])
    }
  }, [phase, now])

  const start = () => {
    primeAudio()
    vibrate(20)
    setPhase({ name: "running", startedAt: Date.now(), taps: [] })
  }

  const tap = () => {
    if (phase.name !== "running") return
    vibrate(8)
    setPhase({ ...phase, taps: [...phase.taps, Date.now() - phase.startedAt] })
  }

  const done = () => {
    if (phase.name !== "running") return
    vibrate(30)
    setPhase({
      name: "confirm",
      startedAt: phase.startedAt,
      endedAt: Date.now(),
      taps: phase.taps,
      count: phase.taps.length > 0 ? phase.taps.length : spec.target,
    })
  }

  const save = async () => {
    if (phase.name !== "confirm" || phase.count <= 0) return
    setSaving(true)
    try {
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
      if (spec.trial || restSeconds <= 0) onClose()
      else setPhase({ name: "rest", until: Date.now() + restSeconds * 1000 })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Timed set: ${spec.label}`}
      className="fixed inset-0 z-50 flex flex-col bg-void pt-safe pb-safe"
    >
      <header className="flex items-center justify-between px-4 pt-2">
        <SysTitle as="h2">{spec.trial ? "Time trial" : "Timed set"}</SysTitle>
        {phase.name !== "running" && (
          <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        )}
      </header>

      {phase.name === "ready" && (
        <div className="flex flex-1 flex-col justify-between px-5 pb-5">
          <div className="pt-10 text-center">
            <p className="text-haze">{spec.label}</p>
            <p className="num mt-2 text-7xl font-bold text-frost">{spec.target}</p>
            <p className="mt-1 text-haze">{spec.trial ? "as fast as you can" : "reps this set"}</p>
            <p className="mx-auto mt-8 max-w-xs text-sm text-haze">
              Tap the screen on each rep to count it, or just press Done at the end and enter the number.
            </p>
          </div>
          <Button size="lg" className="h-16 w-full text-lg" onClick={start}>
            Start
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
              const hit = phase.taps.length + 1 === spec.target
              burst(e.clientX || window.innerWidth / 2, e.clientY || window.innerHeight / 2, hit ? { count: 40, power: 380, rings: 2 } : { count: 8, power: 180, rings: 1 })
            }}
            className="mt-5 flex flex-1 touch-manipulation flex-col items-center justify-center rounded-md border border-frame bg-abyss select-none active:bg-arc/10"
            aria-label={`Count a rep. ${phase.taps.length} counted`}
          >
            <span className="num text-[7rem] leading-none font-bold text-frost">{phase.taps.length}</span>
            <span className="mt-3 text-sm text-haze">
              {phase.taps.length === 0 ? "Tap here on each rep" : `of ${spec.target}`}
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

      {phase.name === "rest" && (
        <RestView
          remaining={Math.max(0, (phase.until - now) / 1000)}
          total={restSeconds}
          onNext={() => setPhase({ name: "ready" })}
          onClose={onClose}
        />
      )}
    </div>
  )
}

function RestView({
  remaining,
  total,
  onNext,
  onClose,
}: {
  remaining: number
  total: number
  onNext: () => void
  onClose: () => void
}) {
  const over = remaining <= 0
  return (
    <div className="flex flex-1 flex-col justify-between px-5 pb-5">
      <div className="pt-10 text-center">
        <p className="text-haze">{over ? "Rest over" : "Rest"}</p>
        <p className={cn("num mt-2 text-7xl font-bold", over ? "text-glow glow-text" : "text-frost")}>
          {clock(Math.ceil(remaining))}
        </p>
        <div className="mx-auto mt-6 h-1 max-w-xs overflow-hidden rounded-[1px] bg-frame/60">
          <div className="h-full bg-arc transition-[width] duration-200" style={{ width: `${(1 - remaining / total) * 100}%` }} />
        </div>
      </div>
      <div className="space-y-2">
        <Button size="lg" className="h-16 w-full text-lg" onClick={onNext}>
          Next set
        </Button>
        <Button variant="ghost" className="w-full" onClick={onClose}>
          Finish
        </Button>
      </div>
    </div>
  )
}
