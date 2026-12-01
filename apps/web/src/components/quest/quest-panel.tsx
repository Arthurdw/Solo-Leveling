import { useEffect, useRef, useState } from "react"
import { motion, useReducedMotion } from "motion/react"
import { ChevronRight, Lock, Plus, Zap } from "lucide-react"
import { toast } from "sonner"
import { api, errorMessage } from "@/api/client"
import { keys, queryClient } from "@/api/query-client"
import type { ObjectiveState, Objective, QuestDay, Units } from "@/api/types"
import { burstFrom, celebrate } from "@/components/fx"
import { Meter, Pips, SysTitle, SysWindow } from "@/components/hud"
import { Button } from "@/components/ui/button"
import { useNow } from "@/lib/device"
import { amount, distance, formatDate, OBJECTIVE_LABEL, OBJECTIVE_NOUN } from "@/lib/format"
import { logEntry, nextSet } from "@/lib/log"
import { receiveDay } from "@/lib/outbox"
import { cn } from "@/lib/utils"

const STATUS_LINE: Partial<Record<QuestDay["status"], string>> = {
  completed: "Quest complete. Well done.",
  failed: "Quest failed. The day closed before every objective was done.",
  rest: "Rest day. Your streak is safe.",
  paused: "Paused. This day doesn't count for or against you.",
}

function Countdown({ resetsAt }: { resetsAt: string }) {
  const now = useNow(1000)
  const left = Math.max(0, Math.floor((new Date(resetsAt).getTime() - now) / 1000))
  const fired = useRef(false)
  useEffect(() => {
    if (left === 0 && !fired.current) {
      fired.current = true
      // The day rolled over: fetch the new quest (finalize happens server side).
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: keys.today }), 1500)
    }
  }, [left])
  const h = Math.floor(left / 3600)
  const m = Math.floor((left % 3600) / 60)
  const s = left % 60
  return (
    <p className="text-sm text-haze">
      Resets in{" "}
      <span className={cn("num", left < 3600 ? "text-ember" : "text-frost")}>
        {h}:{String(m).padStart(2, "0")}:{String(s).padStart(2, "0")}
      </span>
    </p>
  )
}

/** The bracketed daily quest window with one row per objective. */
export function QuestPanel({
  day,
  units,
  onOpen,
  title = "Daily quest",
  showCountdown = true,
}: {
  day: QuestDay
  units: Units
  onOpen: (objective: Objective) => void
  title?: string
  showCountdown?: boolean
}) {
  const reduce = useReducedMotion()
  const panel = useRef<HTMLElement>(null)
  const wasUltra = useRef(day.ultra_complete)
  useEffect(() => {
    if (day.ultra_complete && !wasUltra.current) {
      const r = panel.current?.getBoundingClientRect()
      if (r) celebrate(r.left + r.width / 2, r.top + r.height / 2)
    }
    wasUltra.current = day.ultra_complete
  }, [day.ultra_complete])

  return (
    <SysWindow
      ref={panel}
      data-ultra={day.ultra || undefined}
      className={cn(
        "p-4 transition-shadow duration-700",
        day.complete && !day.ultra && "shadow-[0_0_32px_rgb(79_195_255/0.25)]",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <SysTitle as="h2">
            {title}
            {day.ultra && <span className="ml-1 text-glow glow-text">· Ultra</span>}
          </SysTitle>
          <p className="mt-1 text-sm text-haze">
            {formatDate(day.date)}
            {day.awakening_day !== null && <>, Awakening day {day.awakening_day} of 7</>}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {day.complete && (
            <motion.span
              key={day.ultra_complete ? "ultra" : "base"}
              initial={reduce ? false : { scale: 1.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: "spring", stiffness: 260, damping: 18 }}
              className="mt-0.5 rounded-[2px] border border-glow/70 px-2 py-0.5 text-sm font-semibold text-glow glow-text"
            >
              {day.ultra_complete ? "Ultra cleared" : "Cleared"}
            </motion.span>
          )}
          {showCountdown && <UltraToggle day={day} />}
        </div>
      </div>

      <ul className="mt-4 space-y-1">
        {day.objectives.map((o) => (
          <ObjectiveRow key={o.objective} day={day} o={o} units={units} onOpen={() => onOpen(o.objective)} />
        ))}
      </ul>

      <div className="mt-4 flex items-end justify-between gap-3 border-t border-frame/60 pt-3">
        {STATUS_LINE[day.status] && day.status !== "open" ? (
          <p className={cn("text-sm", day.status === "failed" ? "text-ember" : "text-frost")}>{STATUS_LINE[day.status]}</p>
        ) : day.ultra_complete ? (
          <p className="text-sm text-glow">Double quest done. Double XP when the day closes.</p>
        ) : day.complete && day.ultra ? (
          <p className="text-sm text-glow">Day cleared. Keep going for the ultra bonus.</p>
        ) : day.complete ? (
          <p className="text-sm text-glow">All objectives done.</p>
        ) : (
          <p className="text-sm text-haze">Tap an objective to log it.</p>
        )}
        {showCountdown && day.status === "open" && <Countdown resetsAt={day.resets_at} />}
      </div>
    </SysWindow>
  )
}

/**
 * Opt in to the ultra quest: every objective doubles, and the day's XP triples
 * if the doubled quest is finished. The normal targets still clear the day.
 */
function UltraToggle({ day }: { day: QuestDay }) {
  const [busy, setBusy] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const blocked =
    day.status !== "open" || !day.editable
      ? "Only while today's quest is open"
      : day.awakening_day !== null
        ? "Unlocks after the Awakening week"
        : null
  if (blocked && !day.ultra) return null

  const toggle = async () => {
    setBusy(true)
    try {
      const next = await api<QuestDay>("/quests/today/ultra", { method: "POST", body: { on: !day.ultra } })
      await receiveDay(next)
      if (next.ultra) {
        burstFrom(btn.current, { count: 28, power: 300, rings: 2 })
        toast("Ultra quest accepted. Targets doubled. Finish them all for triple XP.")
      } else toast("Back to the normal quest.")
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      ref={btn}
      type="button"
      onClick={() => void toggle()}
      disabled={busy || !!blocked}
      aria-pressed={day.ultra}
      title={blocked ?? (day.ultra ? "Turn the ultra quest off" : "Double today's targets for triple XP")}
      className={cn(
        "flex min-h-9 items-center gap-1.5 rounded-[2px] border px-2.5 text-xs font-semibold tracking-[0.12em] uppercase outline-none transition-colors focus-visible:ring-2 focus-visible:ring-arc/60 disabled:opacity-50",
        day.ultra
          ? "border-glow/80 bg-arc/15 text-glow shadow-[0_0_14px_rgb(79_195_255/0.45)]"
          : "border-frame text-haze hover:border-arc/60 hover:text-frost",
      )}
    >
      <Zap className={cn("size-3.5", day.ultra && "fill-current")} />
      Ultra ×2
    </button>
  )
}

function ObjectiveRow({
  day,
  o,
  units,
  onOpen,
}: {
  day: QuestDay
  o: ObjectiveState
  units: Units
  onOpen: () => void
}) {
  const label = OBJECTIVE_LABEL[o.objective]

  if (o.disabled || (!o.active && o.locked_until_day === null)) {
    return (
      <li className="flex min-h-14 items-center justify-between px-2 text-haze/70">
        <span>{label}</span>
        <span className="text-sm">Off for now</span>
      </li>
    )
  }
  if (!o.active) {
    return (
      <li className="flex min-h-14 items-center justify-between px-2 text-haze/70">
        <span className="flex items-center gap-2">
          <Lock className="size-4" />
          {label}
        </span>
        <span className="text-sm">Unlocks on day {o.locked_until_day}</span>
      </li>
    )
  }

  return <ActiveObjectiveRow day={day} o={o} units={units} onOpen={onOpen} />
}

function ActiveObjectiveRow({
  day,
  o,
  units,
  onOpen,
}: {
  day: QuestDay
  o: ObjectiveState
  units: Units
  onOpen: () => void
}) {
  const label = OBJECTIVE_LABEL[o.objective]
  const isRun = o.objective === "run"
  const row = useRef<HTMLLIElement>(null)
  const cleared = o.base_complete ?? o.complete
  const was = useRef({ base: cleared, full: o.complete })
  const [flash, setFlash] = useState(false)

  // Cleared just now (not on first render): shards off the row and a sweep of
  // light. The ultra target gets a second, bigger one.
  useEffect(() => {
    const prev = was.current
    was.current = { base: cleared, full: o.complete }
    const ultraHit = day.ultra && o.complete && !prev.full
    if ((cleared && !prev.base) || ultraHit) {
      burstFrom(row.current, ultraHit ? { count: 60, power: 460, rings: 2 } : { count: 36, power: 340, rings: 1 })
      setFlash(true)
      const t = setTimeout(() => setFlash(false), 900)
      return () => clearTimeout(t)
    }
  }, [cleared, o.complete, day.ultra])

  const base = o.base_target ?? o.target
  const marker = day.ultra && base < o.target ? base / o.target : null

  const quick = isRun ? null : nextSet(o.sets, o.done)
  return (
    <li ref={row} className={cn("relative flex items-stretch gap-2 rounded-[3px]", flash && "objective-clear")}>
      <button
        type="button"
        onClick={onOpen}
        className="group min-w-0 flex-1 rounded-[3px] px-2 py-2.5 text-left outline-none transition-colors hover:bg-arc/5 focus-visible:ring-2 focus-visible:ring-arc/60 active:bg-arc/10"
        aria-label={`${label}: ${amount(o.done, o.unit, units)} of ${amount(o.target, o.unit, units)}. Open to log.`}
      >
        <span className="flex items-baseline justify-between gap-2">
          <span className={cn("font-medium", cleared ? "text-glow" : "text-frost")}>
            {label}
            {marker !== null && cleared && !o.complete && (
              <span className="ml-2 text-xs font-normal text-haze">base cleared</span>
            )}
          </span>
          <span className="num flex items-center gap-1 text-frost">
            {isRun ? distance(o.done, units) : o.done}
            <span className="text-haze">/ {isRun ? distance(o.target, units) : o.target}</span>
            <ChevronRight className="size-4 text-haze transition-transform group-hover:translate-x-0.5" />
          </span>
        </span>
        <span className="relative mt-2 block">
          {isRun || o.sets.length === 0 ? (
            <Meter value={o.done} max={o.target} className="h-2.5" />
          ) : (
            <Pips sets={o.sets} done={o.done} />
          )}
          {marker !== null && (
            <span
              aria-hidden
              title="Normal target"
              className={cn(
                "absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full",
                cleared ? "bg-glow shadow-[0_0_6px_rgb(139_233_255/0.9)]" : "bg-frost/70",
              )}
              style={{ left: `${marker * 100}%` }}
            />
          )}
        </span>
      </button>
      {quick !== null && day.editable && (
        <Button
          variant="outline"
          className="num h-auto min-h-12 w-16 shrink-0 self-stretch px-0"
          aria-label={`Log ${quick} ${OBJECTIVE_NOUN[o.objective]}`}
          onClick={(e) => {
            burstFrom(e.currentTarget, { count: 10, power: 200 })
            void logEntry(
              day.date,
              { kind: "objective", target_ref: o.objective, amount: quick },
              `${quick} ${OBJECTIVE_NOUN[o.objective]} logged`,
            )
          }}
        >
          <Plus className="size-3.5" />
          {quick}
        </Button>
      )}
    </li>
  )
}
