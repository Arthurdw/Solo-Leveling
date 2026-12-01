import Dexie, { type EntityTable } from "dexie"
import type { LogInput } from "@/api/types"

export interface OutboxItem {
  seq?: number
  /** Log entry id (client UUIDv7). */
  id: string
  op: "put" | "delete"
  input?: LogInput
  /** Quest date the optimistic change was applied to. */
  date: string
  queued_at: number
}

export interface Snapshot {
  key: string
  value: unknown
  saved_at: number
}

class DailyQuestDB extends Dexie {
  outbox!: EntityTable<OutboxItem, "seq">
  snapshots!: EntityTable<Snapshot, "key">

  constructor() {
    super("daily-quest")
    this.version(1).stores({
      outbox: "++seq, id",
      snapshots: "key",
    })
  }
}

export const db = new DailyQuestDB()

export async function saveSnapshot(key: string, value: unknown) {
  try {
    await db.snapshots.put({ key, value, saved_at: Date.now() })
  } catch {
    // Storage can be unavailable (private mode); offline render just won't work.
  }
}

export async function loadSnapshot<T>(key: string): Promise<T | undefined> {
  try {
    return (await db.snapshots.get(key))?.value as T | undefined
  } catch {
    return undefined
  }
}

export async function clearLocalData() {
  try {
    await Promise.all([db.outbox.clear(), db.snapshots.clear()])
  } catch {
    // ignore
  }
}
