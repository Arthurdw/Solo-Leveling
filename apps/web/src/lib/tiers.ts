/**
 * Level tiers: the long game on top of ranks. Ranks follow ability (the
 * evaluation); tiers follow persistence (total level). Each tier changes how
 * the player's card, emblem and leaderboard row look. Vanguard, Lv 25, takes
 * about a year of daily quests; everything past it is for the truly stubborn.
 */
export interface Tier {
  index: number
  name: string
  min: number
  /** Main colour. */
  color: string
  /** Secondary colour, for gradients. */
  color2: string
  blurb: string
}

export const TIERS: Tier[] = [
  { index: 0, name: "Initiate", min: 1, color: "#7c93ad", color2: "#4fc3ff", blurb: "The System has noticed you." },
  { index: 1, name: "Awakened", min: 5, color: "#4fc3ff", color2: "#8be9ff", blurb: "Your mana answers." },
  { index: 2, name: "Hunter", min: 10, color: "#8be9ff", color2: "#d6ecff", blurb: "A rune ring turns around you now." },
  { index: 3, name: "Veteran", min: 15, color: "#5eead4", color2: "#8be9ff", blurb: "Your aura is visible to others." },
  { index: 4, name: "Elite", min: 20, color: "#b18cff", color2: "#4fc3ff", blurb: "Embers rise where you stand." },
  { index: 5, name: "Vanguard", min: 25, color: "#ffcf5a", color2: "#ff9a3c", blurb: "A year of quests. Crowned in gold." },
  { index: 6, name: "Sovereign", min: 30, color: "#ff5a6e", color2: "#ffcf5a", blurb: "The gate bends to your will." },
  { index: 7, name: "Ascendant", min: 40, color: "#e0b3ff", color2: "#5eead4", blurb: "Light itself refracts around you." },
  { index: 8, name: "Transcendent", min: 50, color: "#ffffff", color2: "#ff5a6e", blurb: "Beyond the System's measure." },
]

export function tierFor(level: number): Tier {
  let t = TIERS[0]
  for (const x of TIERS) if (level >= x.min) t = x
  return t
}

export function nextTier(level: number): Tier | null {
  return TIERS.find((t) => t.min > level) ?? null
}

/** CSS custom properties for a tier, used by the .tier-* utilities. */
export function tierStyle(t: Tier): React.CSSProperties {
  return { "--tier": t.color, "--tier2": t.color2 } as React.CSSProperties
}
