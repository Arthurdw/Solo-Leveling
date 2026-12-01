import { type ReactNode, useEffect, useRef, useState } from "react"
import { useHoldUpdates } from "@/lib/app-update"
import { Volume2, VolumeX, X } from "lucide-react"
import type { LogKind } from "@/api/types"
import { SysTitle } from "@/components/hud"
import { Button } from "@/components/ui/button"
import { beep, bell, primeAudio, setSoundOn, soundOn, useNow, useWakeLock, vibrate } from "@/lib/device"
import { clock } from "@/lib/format"
import { logEntry } from "@/lib/log"
import { cn } from "@/lib/utils"

export interface HoldSpec {
  date: string
  kind: LogKind
  ref: string
  label: string
  /** Daily total to reach, in seconds. */
  target: number
  /** Seconds already logged today. */
  done: number
}

const COUNTDOWN = 3

type Phase =
  | { name: "idle" }
  | { name: "countdown"; goAt: number }
  | { name: "holding"; startedAt: number }

/**
 * Full-screen hold timer. A 3-2-1 count-in, then the clock counts down to
 * today's target and rings a bell when it gets there. The hold can carry on
 * past it; each hold is saved as its own entry and holds add up.
 */
export function HoldTimer({ spec, onClose }: { spec: HoldSpec; onClose: () => void }) {
  const [phase, setPhase] = useState<Phase>({ name: "idle" })
  const [logged, setLogged] = useState(0)
  const [sound, setSound] = useState(soundOn)
  const [flash, setFlash] = useState(0)
  const live = phase.name !== "idle"
  const now = useNow(100, live)
  useWakeLock(true)
  useHoldUpdates(true)

  const elapsed = phase.name === "holding" ? Math.max(0, (now - phase.startedAt) / 1000) : 0
  const total = spec.done + logged + elapsed
  const remaining = spec.target - total
  const reached = remaining <= 0
  const progress = spec.target > 0 ? Math.min(1, total / spec.target) : 1

  // Count-in beeps (3, 2, 1, go) and the switch to holding.
  const lastBeep = useRef<number | null>(null)
  useEffect(() => {
    if (phase.name !== "countdown") return
    const left = Math.ceil((phase.goAt - now) / 1000)
    if (left <= 0) {
      beep(990, 320, 0.3)
      vibrate(120)
      lastBeep.current = null
      // The countdown ends on the clock, not on a user event.
      // oxlint-disable-next-line react/set-state-in-effect
      setPhase({ name: "holding", startedAt: phase.goAt })
    } else if (lastBeep.current !== left) {
      lastBeep.current = left
      beep(660, 140, 0.22)
      vibrate(40)
    }
  }, [phase, now])

  // Last three seconds before the target tick, then the bell.
  const announced = useRef(spec.done >= spec.target)
  const lastTick = useRef<number | null>(null)
  useEffect(() => {
    if (phase.name !== "holding") return
    if (reached && !announced.current) {
      announced.current = true
      bell(880)
      vibrate([180, 80, 180, 80, 360])
      // oxlint-disable-next-line react/set-state-in-effect
      setFlash((n) => n + 1)
      return
    }
    const left = Math.ceil(remaining)
    if (!announced.current && left <= 3 && left >= 1 && lastTick.current !== left) {
      lastTick.current = left
      beep(520, 90, 0.18)
    }
  }, [phase.name, reached, remaining])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase.name === "idle") onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [phase.name, onClose])

  const toggleSound = () => {
    const on = !sound
    setSoundOn(on)
    setSound(on)
    if (on) {
      primeAudio()
      beep(880, 80, 0.15)
    }
  }

  const start = () => {
    primeAudio()
    lastTick.current = null
    setPhase({ name: "countdown", goAt: Date.now() + COUNTDOWN * 1000 })
  }

  const stop = async () => {
    if (phase.name === "countdown") return setPhase({ name: "idle" })
    if (phase.name !== "holding") return
    const endedAt = Date.now()
    const seconds = Math.round((endedAt - phase.startedAt) / 1000)
    setPhase({ name: "idle" })
    vibrate(30)
    if (seconds < 1) return
    setLogged((l) => l + seconds)
    await logEntry(
      spec.date,
      {
        kind: spec.kind,
        target_ref: spec.ref,
        amount: seconds,
        started_at: new Date(phase.startedAt).toISOString(),
        ended_at: new Date(endedAt).toISOString(),
      },
      `${clock(seconds)} ${spec.label.toLowerCase()} saved`,
    )
  }

  const countdownLeft = phase.name === "countdown" ? Math.max(1, Math.ceil((phase.goAt - now) / 1000)) : 0
  // Before the target: time left, counting down. Past it: overtime, counting up.
  const big = reached ? `+${clock(Math.max(0, -remaining))}` : clock(Math.ceil(remaining))
  const caption =
    phase.name === "countdown"
      ? "Get in position"
      : phase.name === "holding"
        ? reached
          ? "Target reached. Keep going or stop."
          : "Hold"
        : reached
          ? "Today's target is done. Extra time still counts."
          : logged > 0
            ? "Rest, then go again"
            : "Ready"

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Hold timer: ${spec.label}`}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-void pt-safe pb-safe"
    >
      {flash > 0 && <div key={flash} aria-hidden className="hold-flash pointer-events-none absolute inset-0" />}

      <header className="relative flex items-center justify-between gap-2 px-4 pt-2">
        <SysTitle as="h2">{spec.label}</SysTitle>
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
          {phase.name === "idle" && (
            <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
              <X />
            </Button>
          )}
        </div>
      </header>

      <div className="relative flex flex-1 flex-col items-center justify-center px-5">
        {phase.name === "countdown" ? (
          <div className="grid size-[min(78vw,22rem)] place-items-center">
            <span
              key={countdownLeft}
              className="count-pop num text-[min(48vw,14rem)] leading-none font-bold text-glow glow-text"
              aria-live="assertive"
            >
              {countdownLeft}
            </span>
          </div>
        ) : (
          <Ring progress={progress} active={phase.name === "holding"} done={reached}>
            <p className={cn("num text-[min(17vw,5rem)] leading-none font-bold", reached ? "text-glow glow-text" : "text-frost")}>
              {big}
            </p>
            <p className="mt-3 text-xs tracking-wide text-haze uppercase">{reached ? "Over target" : "Left today"}</p>
          </Ring>
        )}
        <p className={cn("mt-6 text-center", reached && phase.name === "holding" ? "text-glow" : "text-haze")}>
          {caption}
        </p>
        {phase.name !== "countdown" && (
          <p className="num mt-1 text-sm text-haze">
            This hold {clock(elapsed)} · Today {clock(Math.min(total, 359999))} / {clock(spec.target)}
          </p>
        )}
      </div>

      <div className="relative space-y-2 px-5 pb-5">
        {phase.name === "idle" ? (
          <>
            <Button size="lg" className="h-16 w-full text-lg" onClick={start}>
              {logged > 0 ? "Start another hold" : "Start"}
            </Button>
            {logged > 0 && (
              <Button variant="ghost" className="w-full" onClick={onClose}>
                Finish
              </Button>
            )}
          </>
        ) : (
          <Button
            size="lg"
            variant={phase.name === "countdown" ? "outline" : "default"}
            className="h-16 w-full text-lg"
            onClick={stop}
          >
            {phase.name === "countdown" ? "Cancel" : "Stop"}
          </Button>
        )}
      </div>
    </div>
  )
}

/** Progress ring around the clock: fills toward today's target, pulses once it is met. */
function Ring({
  progress,
  active,
  done,
  children,
}: {
  progress: number
  active: boolean
  done: boolean
  children: ReactNode
}) {
  return (
    <div className="relative grid size-[min(78vw,22rem)] place-items-center">
      <svg viewBox="0 0 100 100" aria-hidden className={cn("absolute inset-0 size-full -rotate-90", done && active && "ring-pulse")}>
        <circle cx="50" cy="50" r="46" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-frame/70" />
        <circle
          cx="50"
          cy="50"
          r="46"
          fill="none"
          stroke="currentColor"
          strokeWidth={done ? 3 : 2.25}
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray={`${progress} 1`}
          className={cn(
            "transition-[stroke-dasharray] duration-150 ease-linear",
            done ? "text-glow" : "text-arc",
            active && "drop-shadow-[0_0_6px_rgb(79_195_255/0.6)]",
          )}
        />
        {/* Tick marks every tenth of the target. */}
        {Array.from({ length: 10 }, (_, i) => {
          const a = (i / 10) * Math.PI * 2
          return (
            <line
              key={i}
              x1={50 + 40.5 * Math.cos(a)}
              y1={50 + 40.5 * Math.sin(a)}
              x2={50 + 42.5 * Math.cos(a)}
              y2={50 + 42.5 * Math.sin(a)}
              stroke="currentColor"
              strokeWidth="0.6"
              className={i / 10 < progress ? "text-arc/80" : "text-frame"}
            />
          )
        })}
      </svg>
      <div className="relative text-center">{children}</div>
    </div>
  )
}
