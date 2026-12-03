import { toast } from "sonner"
import { keys, queryClient } from "@/api/query-client"
import type { LogEntry, LogInput, Objective, QuestDay } from "@/api/types"
import { sfx, vibrate } from "./device"
import { queueLog, undoLog } from "./outbox"

/**
 * Log something for a quest day: queued offline-first, applied to the screen
 * immediately, with a 5-second undo toast.
 */
export async function logEntry(
  date: string,
  input: Omit<LogInput, "occurred_at" | "quest_date"> & { occurred_at?: string },
  message: string,
) {
  const today = queryClient.getQueryData<QuestDay>(keys.today)
  const backfill = !!today && today.date !== date
  const full: LogInput = {
    occurred_at: new Date().toISOString(),
    ...input,
    ...(backfill ? { quest_date: date } : {}),
  }
  const { id } = await queueLog(date, full)
  vibrate(12)
  sfx.saved()
  toast.success(message, {
    duration: 5000,
    action: {
      label: "Undo",
      onClick: () => {
        sfx.undo()
        void undoLog(date, id)
      },
    },
  })
  return id
}

export async function removeEntry(date: string, id: string) {
  await undoLog(date, id)
  sfx.undo()
  toast("Entry removed")
}

/** Size of the next set: what's left of the current pip, or a full set once done. */
export function nextSet(sets: number[], done: number): number {
  if (sets.length === 0) return 10
  let cum = 0
  for (const s of sets) {
    cum += s
    if (cum > done) return cum - done
  }
  return sets[0]
}

export function entriesFor(day: QuestDay, kind: LogEntry["kind"], ref: string) {
  return day.entries
    .filter((e) => e.kind === kind && e.target_ref === ref)
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
}

export function setSeconds(e: LogEntry): number | null {
  if (!e.started_at || !e.ended_at) return null
  const s = (new Date(e.ended_at).getTime() - new Date(e.started_at).getTime()) / 1000
  return s > 0 ? s : null
}

/** Today's timing metrics for one rep objective, from its timed sets. */
export function repMetrics(day: QuestDay, objective: Objective, setSize: number) {
  const timed = entriesFor(day, "objective", objective)
    .map((e) => ({ e, s: setSeconds(e) }))
    .filter((x): x is { e: LogEntry; s: number } => x.s !== null)
  if (timed.length === 0) return null
  const active = timed.reduce((t, x) => t + x.s, 0)
  const reps = timed.reduce((t, x) => t + x.e.amount, 0)
  const full = timed.filter((x) => x.e.amount >= setSize)
  const fastest = full.length ? Math.min(...full.map((x) => x.s)) : null
  return { sets: timed.length, active, pace: reps / (active / 60), fastest }
}
