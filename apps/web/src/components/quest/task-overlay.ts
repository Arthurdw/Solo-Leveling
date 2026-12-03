import type { LogKind, QuestDay, TaskState } from "@/api/types"
import type { HoldSpec } from "./hold-timer"
import type { TimedSetSpec } from "./timed-set"

/** What starting this task opens: a timed set (reps, time trial) or the hold timer. */
export function taskOverlay(
  day: QuestDay,
  task: TaskState,
  kind: Extract<LogKind, "challenge" | "penalty">,
): { kind: "timed"; spec: TimedSetSpec } | { kind: "hold"; spec: HoldSpec } {
  const base = { date: day.date, kind, ref: task.slug, label: task.name }
  if (task.type === "time_trial") return { kind: "timed", spec: { ...base, target: task.target, trial: true } }
  if (task.type === "hold" || task.type === "timer")
    return { kind: "hold", spec: { ...base, target: task.target, done: task.done } }
  const remaining = task.target - task.done
  return { kind: "timed", spec: { ...base, target: remaining > 0 ? Math.min(remaining, 25) : 10 } }
}
