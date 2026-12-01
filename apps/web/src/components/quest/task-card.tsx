import { useState } from "react"
import { Dices, Flame, Hourglass, Timer } from "lucide-react"
import { toast } from "sonner"
import { api, errorMessage } from "@/api/client"
import type { ChallengeState, LogKind, QuestDay, TaskState, Units } from "@/api/types"
import { Meter } from "@/components/hud"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { amount, clock, parseClock } from "@/lib/format"
import { entriesFor, logEntry, removeEntry, setSeconds } from "@/lib/log"
import { receiveDay } from "@/lib/outbox"
import { cn } from "@/lib/utils"
import type { HoldSpec } from "./hold-timer"
import { EntryList } from "./sheets"
import type { TimedSetSpec } from "./timed-set"

const TYPE_HINT: Record<TaskState["type"], string> = {
  reps: "Reps, any number of sets",
  hold: "Total hold time, in as many holds as you like",
  timer: "Total time",
  time_trial: "One set, against the clock",
}

/**
 * The day's optional challenge or the mandatory penalty quest. Both log the
 * same way; only the framing and log kind differ.
 */
export function TaskCard({
  day,
  task,
  kind,
  units,
  onTimedSet,
  onHold,
}: {
  day: QuestDay
  task: TaskState | ChallengeState
  kind: Extract<LogKind, "challenge" | "penalty">
  units: Units
  onTimedSet: (spec: TimedSetSpec) => void
  onHold: (spec: HoldSpec) => void
}) {
  const [open, setOpen] = useState(false)
  const [manual, setManual] = useState("")
  const [rerolling, setRerolling] = useState(false)
  const penalty = kind === "penalty"
  const remaining = Math.max(0, task.target - task.done)
  const entries = entriesFor(day, kind, task.slug)
  const timeBased = task.type === "hold" || task.type === "timer"
  const editable = day.editable

  const label = task.name
  const log = (value: number) =>
    void logEntry(
      day.date,
      { kind, target_ref: task.slug, amount: value },
      `${amount(value, task.unit, units)} ${label.toLowerCase()} logged`,
    )

  const manualValue = timeBased ? parseClock(manual) : Math.round(Number(manual))
  const manualValid = manualValue !== null && Number.isFinite(manualValue) && manualValue > 0

  const reroll = async () => {
    setRerolling(true)
    try {
      await receiveDay(await api<QuestDay>("/quests/today/reroll", { method: "POST" }))
      toast("New challenge drawn")
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setRerolling(false)
    }
  }

  const canReroll =
    !penalty && editable && "rerolls_left" in task && task.rerolls_left > 0 && task.done === 0 && !task.complete

  return (
    <section
      className={cn(
        "panel p-4",
        penalty && "border-ember/60 bg-ember/[0.06] shadow-[inset_0_0_24px_rgb(255_90_110/0.08)]",
      )}
      aria-labelledby={`task-${task.slug}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={cn("flex items-center gap-1.5 text-sm", penalty ? "text-ember" : "text-haze")}>
            {penalty ? <Flame className="size-4" /> : <Hourglass className="size-4" />}
            {penalty ? "Penalty quest, required today" : "Daily challenge, optional"}
          </p>
          <h3 id={`task-${task.slug}`} className="mt-1 text-lg font-semibold text-frost">
            {label}
          </h3>
          <p className="text-sm text-haze">{task.description || TYPE_HINT[task.type]}</p>
        </div>
        <p className="num shrink-0 pt-6 text-right text-frost">
          {amount(task.done, task.unit, units)}
          <span className="text-haze"> / {amount(task.target, task.unit, units)}</span>
        </p>
      </div>
      <Meter value={task.done} max={task.target} tone={penalty && !task.complete ? "ember" : "arc"} className="mt-3" />

      {task.complete && (
        <p className={cn("mt-3 text-sm", penalty ? "text-frost" : "text-glow")}>
          {penalty ? "Penalty cleared." : "Challenge complete. Bonus XP earned."}
        </p>
      )}

      {editable && (
        <div className="mt-4 space-y-2">
          {task.type === "time_trial" ? (
            <Button
              className="w-full"
              variant={penalty ? "destructive" : "default"}
              onClick={() =>
                onTimedSet({ date: day.date, kind, ref: task.slug, label, target: task.target, trial: true })
              }
            >
              <Timer />
              Start time trial
            </Button>
          ) : timeBased ? (
            <Button
              className="w-full"
              variant={penalty ? "destructive" : "default"}
              onClick={() =>
                onHold({ date: day.date, kind, ref: task.slug, label, target: task.target, done: task.done })
              }
            >
              <Timer />
              {task.done > 0 ? "Start another hold" : task.type === "timer" ? "Start timer" : "Start hold"}
            </Button>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Button variant={penalty ? "destructive" : "default"} onClick={() => log(remaining > 0 ? Math.min(remaining, 10) : 10)}>
                Log {remaining > 0 ? Math.min(remaining, 10) : 10}
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  onTimedSet({
                    date: day.date,
                    kind,
                    ref: task.slug,
                    label,
                    target: remaining > 0 ? Math.min(remaining, 25) : 10,
                  })
                }
              >
                <Timer />
                Timed set
              </Button>
            </div>
          )}

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-11 flex-1 justify-start text-haze"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? "Hide details" : timeBased ? "Enter a time, see entries" : "Custom amount, see entries"}
            </Button>
            {canReroll && (
              <Button variant="outline" size="sm" className="h-11" onClick={reroll} disabled={rerolling}>
                <Dices />
                Reroll
              </Button>
            )}
          </div>
        </div>
      )}

      {open && editable && task.type !== "time_trial" && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (manualValid) {
              log(manualValue)
              setManual("")
            }
          }}
        >
          <Input
            inputMode={timeBased ? "text" : "numeric"}
            type={timeBased ? "text" : "number"}
            placeholder={timeBased ? "m:ss, e.g. 2:30" : "Reps"}
            aria-label={timeBased ? "Time held" : "Reps"}
            className="num"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={!manualValid}>
            Log
          </Button>
        </form>
      )}

      {(open || !editable) && (
        <EntryList
          entries={entries}
          canRemove={editable}
          onRemove={(id) => void removeEntry(day.date, id)}
          render={(e) => {
            const s = setSeconds(e)
            return (
              <>
                <span className="num text-frost">{amount(e.amount, task.unit, units)}</span>
                {task.unit === "reps" && <span className="text-haze"> reps</span>}
                {s && task.unit === "reps" && <span className="num ml-2 text-sm text-haze">in {clock(s)}</span>}
              </>
            )
          }}
        />
      )}
    </section>
  )
}
