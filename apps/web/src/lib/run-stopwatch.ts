import { useSyncExternalStore } from "react"

// The run stopwatch survives reloads and the app being closed: only the start
// time is stored, the elapsed time is always computed from it.

const KEY = "dq:run-started-at"
const listeners = new Set<() => void>()

function read(): number | null {
  try {
    const v = localStorage.getItem(KEY)
    return v ? Number(v) : null
  } catch {
    return null
  }
}

function emit() {
  listeners.forEach((l) => l())
}

window.addEventListener("storage", (e) => {
  if (e.key === KEY) emit()
})

export const runStopwatch = {
  start() {
    localStorage.setItem(KEY, String(Date.now()))
    emit()
  },
  /** Stops and returns { startedAt, endedAt } in ms, or null if not running. */
  stop(): { startedAt: number; endedAt: number } | null {
    const startedAt = read()
    localStorage.removeItem(KEY)
    emit()
    return startedAt ? { startedAt, endedAt: Date.now() } : null
  },
  cancel() {
    localStorage.removeItem(KEY)
    emit()
  },
}

export function useRunStartedAt(): number | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    read,
  )
}
