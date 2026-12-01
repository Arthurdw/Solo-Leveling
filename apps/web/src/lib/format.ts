import type { Objective, PersonalRecord, Unit, Units } from "@/api/types"

export const OBJECTIVES: Objective[] = ["pushups", "situps", "squats", "run"]

export const OBJECTIVE_LABEL: Record<Objective, string> = {
  pushups: "Push-ups",
  situps: "Sit-ups",
  squats: "Squats",
  run: "Run",
}

export const OBJECTIVE_NOUN: Record<Objective, string> = {
  pushups: "push-ups",
  situps: "sit-ups",
  squats: "squats",
  run: "run",
}

const M_PER_MI = 1609.344

export function distance(m: number, units: Units, digits = 2): string {
  if (units === "imperial") return `${trim((m / M_PER_MI).toFixed(digits))} mi`
  if (m < 1000) return `${Math.round(m)} m`
  return `${trim((m / 1000).toFixed(digits))} km`
}

export function distanceValue(m: number, units: Units): number {
  return units === "imperial" ? m / M_PER_MI : m / 1000
}

export function toMetres(value: number, units: Units): number {
  return Math.round(units === "imperial" ? value * M_PER_MI : value * 1000)
}

export const distanceUnit = (units: Units) => (units === "imperial" ? "mi" : "km")

function trim(s: string) {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function clock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m)
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`
}

/** "1:23.4" from milliseconds, for the live set timer. */
export function stopwatch(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100)
  const s = Math.floor(tenths / 10)
  return `${clock(s)}.${tenths % 10}`
}

/** "12 min", "1 h 20 min". */
export function duration(totalSeconds: number): string {
  const s = Math.round(totalSeconds)
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim()
}

/** Parse "2:30", "150", "1:02:05" into seconds. */
export function parseClock(input: string): number | null {
  const parts = input.trim().split(":").map((p) => p.trim())
  if (parts.some((p) => p === "" || !/^\d+(\.\d+)?$/.test(p))) return null
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0)
}

export function amount(value: number, unit: Unit, units: Units): string {
  if (unit === "m") return distance(value, units)
  if (unit === "s") return clock(value)
  return value.toLocaleString()
}

export function pacePerKm(secondsPerKm: number, units: Units): string {
  const perUnit = units === "imperial" ? secondsPerKm * (M_PER_MI / 1000) : secondsPerKm
  return `${clock(perUnit)} /${distanceUnit(units)}`
}

export function recordValue(r: PersonalRecord, units: Units): string {
  switch (r.unit) {
    case "reps":
      return `${r.value.toLocaleString()} reps`
    case "m":
      return distance(r.value, units)
    case "s":
      return clock(r.value)
    case "rpm":
      return `${r.value.toFixed(1)} reps/min`
    case "s_per_km":
      return pacePerKm(r.value, units)
  }
}

/* ---------- dates (YYYY-MM-DD, calendar arithmetic in UTC) ---------- */

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function localDate(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

export function formatDate(date: string, opts: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" }) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: "UTC" })
}

export function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
}

export function relativeTime(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
  if (Math.abs(diff) < 60) return "just now"
  if (Math.abs(diff) < 3600) return rtf.format(-Math.round(diff / 60), "minute")
  if (Math.abs(diff) < 86400) return rtf.format(-Math.round(diff / 3600), "hour")
  return rtf.format(-Math.round(diff / 86400), "day")
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

const PLAN_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

/** "Mon, Thu" for weekdays numbered from Monday = 0. */
export const planDays = (days: number[]) => days.map((d) => PLAN_DAYS[d]).join(", ")
