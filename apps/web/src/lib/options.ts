import type { Equipment, PenaltyMode } from "@/api/types"

export const PENALTY_MODES: { value: PenaltyMode; title: string; xp: string; description: string }[] = [
  {
    value: "gentle",
    title: "Gentle",
    xp: "XP ×0.8",
    description: "A missed day resets your streak. Nothing else. Easier on you, so it earns less.",
  },
  {
    value: "standard",
    title: "Standard",
    xp: "XP ×1",
    description: "Streak resets, and the next day adds a Penalty Quest you must finish.",
  },
  {
    value: "hardcore",
    title: "Hardcore",
    xp: "XP ×1.5",
    description: "Like Standard, and you also lose the XP that day would have earned. High risk, high reward.",
  },
]

export const EQUIPMENT: { value: Equipment; title: string; description: string }[] = [
  { value: "pullup_bar", title: "Pull-up bar", description: "Adds pull-ups and dead hangs to challenges." },
  { value: "wall", title: "A free wall", description: "Adds wall sits to challenges." },
  {
    value: "free_weights",
    title: "Free weights",
    description: "Dumbbells or kettlebells. Adds goblet squats, rows and carries to challenges.",
  },
  { value: "bench", title: "A bench", description: "Or a sturdy chair. Adds dips, step-ups and presses to challenges." },
]

export function timezones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (k: "timeZone") => string[] }
  const list = intl.supportedValuesOf?.("timeZone") ?? []
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone
  return list.includes(here) ? list : [here, ...list]
}
