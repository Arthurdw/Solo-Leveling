import { v7 as uuidv7 } from "uuid"
import { toast } from "sonner"
import { api, ApiError, NetworkError } from "@/api/client"
import { keys, queryClient } from "@/api/query-client"
import type { LogEntry, LogInput, QuestDay } from "@/api/types"
import { db, saveSnapshot, type OutboxItem } from "./db"

// Offline-first logging. Every log is written to IndexedDB, applied to the
// cached QuestDay optimistically, then sent with PUT /logs/{id} (idempotent).
// Server responses replace the cache, with still-pending items re-applied.

/* ---------- pending-count store (for the sync indicator) ---------- */

let pending = 0
const listeners = new Set<() => void>()

async function refreshPending() {
  try {
    pending = await db.outbox.count()
  } catch {
    pending = 0
  }
  listeners.forEach((l) => l())
}

export const pendingStore = {
  subscribe(l: () => void) {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  get: () => pending,
}

/* ---------- pure QuestDay helpers ---------- */

function recompute(day: QuestDay): QuestDay {
  const objectives = day.objectives.map((o) => ({
    ...o,
    complete: o.done >= o.target,
    base_complete: o.done >= (o.base_target ?? o.target),
  }))
  const challenge = day.challenge
    ? { ...day.challenge, complete: day.challenge.done >= day.challenge.target }
    : null
  const penalty = day.penalty ? { ...day.penalty, complete: day.penalty.done >= day.penalty.target } : null
  const extras = (day.extras ?? []).map((x) => ({ ...x, complete: x.done >= x.target }))
  const counted = objectives.filter((o) => o.active && !o.disabled)
  const allObjectives = counted.every((o) => o.base_complete)
  const complete = allObjectives && (!penalty || penalty.complete)
  const ultra_complete = !!day.ultra && complete && counted.every((o) => o.complete)
  return { ...day, objectives, challenge, penalty, extras, complete, ultra_complete }
}

function shift(day: QuestDay, kind: LogEntry["kind"], ref: string, delta: number): QuestDay {
  if (kind === "objective") {
    return {
      ...day,
      objectives: day.objectives.map((o) =>
        o.objective === ref ? { ...o, done: Math.max(0, o.done + delta) } : o,
      ),
    }
  }
  if (kind === "challenge" && day.challenge?.slug === ref) {
    return { ...day, challenge: { ...day.challenge, done: Math.max(0, day.challenge.done + delta) } }
  }
  if (kind === "penalty" && day.penalty?.slug === ref) {
    return { ...day, penalty: { ...day.penalty, done: Math.max(0, day.penalty.done + delta) } }
  }
  if (kind === "extra") {
    return {
      ...day,
      extras: day.extras.map((x) => (x.slug === ref ? { ...x, done: Math.max(0, x.done + delta) } : x)),
    }
  }
  return day
}

function applyPut(day: QuestDay, id: string, input: LogInput): QuestDay {
  if (day.entries.some((e) => e.id === id)) return day
  const entry: LogEntry = {
    id,
    quest_date: day.date,
    kind: input.kind,
    target_ref: input.target_ref,
    amount: input.amount,
    occurred_at: input.occurred_at,
    started_at: input.started_at ?? null,
    ended_at: input.ended_at ?? null,
    rep_offsets_ms: input.rep_offsets_ms ?? null,
    walked: input.walked ?? false,
    backfilled: !!input.quest_date,
  }
  const next = shift(day, input.kind, input.target_ref, input.amount)
  return recompute({ ...next, entries: [...next.entries, entry] })
}

function applyDelete(day: QuestDay, id: string): QuestDay {
  const entry = day.entries.find((e) => e.id === id)
  if (!entry) return day
  const next = shift(day, entry.kind, entry.target_ref, -entry.amount)
  return recompute({ ...next, entries: next.entries.filter((e) => e.id !== id) })
}

function applyItem(day: QuestDay, item: OutboxItem): QuestDay {
  if (item.op === "put" && item.input) return applyPut(day, item.id, item.input)
  if (item.op === "delete") return applyDelete(day, item.id)
  return day
}

/** Re-apply every still-pending change for this day on top of server data. */
export async function withPending(day: QuestDay): Promise<QuestDay> {
  let items: OutboxItem[] = []
  try {
    items = await db.outbox.orderBy("seq").toArray()
  } catch {
    return day
  }
  return items.filter((i) => i.date === day.date).reduce(applyItem, day)
}

/* ---------- cache plumbing ---------- */

function updateDay(date: string, fn: (d: QuestDay) => QuestDay) {
  const today = queryClient.getQueryData<QuestDay>(keys.today)
  if (today?.date === date) queryClient.setQueryData<QuestDay>(keys.today, fn(today))
  const dated = queryClient.getQueryData<QuestDay>(keys.quest(date))
  if (dated) queryClient.setQueryData<QuestDay>(keys.quest(date), fn(dated))
}

/** Store a QuestDay coming from the server (any endpoint returning one). */
export async function receiveDay(day: QuestDay) {
  const merged = await withPending(day)
  const today = queryClient.getQueryData<QuestDay>(keys.today)
  if (!today || today.date === day.date) {
    queryClient.setQueryData(keys.today, merged)
    void saveSnapshot("quest:today", day)
  }
  queryClient.setQueryData(keys.quest(day.date), merged)
  updateBadge(merged)
}

export function updateBadge(day: QuestDay) {
  const nav = navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>
    clearAppBadge?: () => Promise<void>
  }
  if (!nav.setAppBadge) return
  const left = day.objectives.filter((o) => o.active && !o.disabled && !o.complete).length
  const p = left > 0 && day.status === "open" ? nav.setAppBadge(left) : nav.clearAppBadge?.()
  p?.catch(() => {})
}

/* ---------- public API ---------- */

export interface LogResult {
  id: string
}

/** Queue a log entry. `date` is the quest day it belongs to (for the cache). */
export async function queueLog(date: string, input: LogInput): Promise<LogResult> {
  const id = uuidv7()
  const item: OutboxItem = { id, op: "put", input, date, queued_at: Date.now() }
  await db.outbox.add(item)
  updateDay(date, (d) => applyPut(d, id, input))
  void refreshPending()
  void flush()
  return { id }
}

/** Undo a log entry: drop it if still unsent, otherwise queue a delete. */
export async function undoLog(date: string, id: string) {
  const queued = await db.outbox.where("id").equals(id).toArray()
  const unsentPut = queued.find((i) => i.op === "put")
  if (unsentPut && !inFlight.has(unsentPut.seq!)) {
    await db.outbox.delete(unsentPut.seq!)
    updateDay(date, (d) => applyDelete(d, id))
  } else {
    await db.outbox.add({ id, op: "delete", date, queued_at: Date.now() })
    updateDay(date, (d) => applyDelete(d, id))
  }
  void refreshPending()
  void flush()
}

const inFlight = new Set<number>()
let flushing: Promise<void> | null = null

export function flush(): Promise<void> {
  if (!flushing) flushing = doFlush().finally(() => (flushing = null))
  return flushing
}

async function doFlush() {
  let sent = 0
  for (;;) {
    let item: OutboxItem | undefined
    try {
      item = await db.outbox.orderBy("seq").first()
    } catch {
      return
    }
    if (!item || item.seq === undefined) break
    const seq = item.seq
    inFlight.add(seq)
    try {
      const day =
        item.op === "put"
          ? await api<QuestDay>(`/logs/${item.id}`, { method: "PUT", body: item.input })
          : await api<QuestDay>(`/logs/${item.id}`, { method: "DELETE" })
      await db.outbox.delete(seq)
      sent++
      if (day) await receiveDay(day)
    } catch (e) {
      if (e instanceof NetworkError) break
      if (e instanceof ApiError && e.status === 401) break
      // Rejected for good (day locked, unknown target, already deleted…).
      await db.outbox.delete(seq)
      if (!(e instanceof ApiError && e.status === 404 && item.op === "delete")) {
        toast.error("A log entry was rejected", {
          description: e instanceof Error ? e.message : undefined,
        })
      }
      void queryClient.invalidateQueries({ queryKey: ["quest"] })
    } finally {
      inFlight.delete(seq)
      await refreshPending()
    }
  }
  if (sent > 0) {
    void queryClient.invalidateQueries({ queryKey: keys.me })
    void queryClient.invalidateQueries({ queryKey: keys.player })
    void queryClient.invalidateQueries({ queryKey: ["history"] })
    void queryClient.invalidateQueries({ queryKey: ["calendar"] })
    void queryClient.invalidateQueries({ queryKey: keys.records })
    void queryClient.invalidateQueries({ queryKey: keys.extrasHistory })
    void queryClient.invalidateQueries({ queryKey: keys.totals })
  }
}

/** Flush on load, when the network returns and when the app becomes visible. */
export function startOutbox() {
  void refreshPending()
  void flush()
  window.addEventListener("online", () => void flush())
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flush()
  })
}
