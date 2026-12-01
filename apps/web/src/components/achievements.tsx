import { useState } from "react"
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Award,
  BedDouble,
  CalendarCheck,
  Crown,
  Dumbbell,
  Flag,
  Flame,
  Footprints,
  Gem,
  HeartPulse,
  Hourglass,
  InfinityIcon,
  Lock,
  type LucideIcon,
  Medal,
  Moon,
  Mountain,
  Repeat,
  Rocket,
  Route,
  Shield,
  Skull,
  Sparkles,
  StretchHorizontal,
  Sunrise,
  Sword,
  Swords,
  Target,
  Timer,
  TrendingUp,
  Trophy,
  Zap,
} from "lucide-react"
import type { Achievement, AchievementCategory } from "@/api/types"
import { formatDate } from "@/lib/format"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** The server names icons in lucide kebab-case; unknown names fall back to a medal. */
const ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  award: Award,
  "bed-double": BedDouble,
  "calendar-check": CalendarCheck,
  crown: Crown,
  dumbbell: Dumbbell,
  flag: Flag,
  flame: Flame,
  footprints: Footprints,
  gem: Gem,
  "heart-pulse": HeartPulse,
  hourglass: Hourglass,
  infinity: InfinityIcon,
  medal: Medal,
  moon: Moon,
  mountain: Mountain,
  repeat: Repeat,
  rocket: Rocket,
  route: Route,
  shield: Shield,
  skull: Skull,
  sparkles: Sparkles,
  "stretch-horizontal": StretchHorizontal,
  sunrise: Sunrise,
  sword: Sword,
  swords: Swords,
  target: Target,
  timer: Timer,
  "trending-up": TrendingUp,
  trophy: Trophy,
  zap: Zap,
}

const CATEGORY: Record<AchievementCategory, string> = {
  quests: "Quests",
  streak: "Streaks",
  level: "Levels",
  rank: "Ranks",
  volume: "Volume",
  running: "Running",
  speed: "Speed",
  challenges: "Challenges",
  extras: "Extras",
  special: "Special",
}
const ORDER = Object.keys(CATEGORY) as AchievementCategory[]

const hexPts = Array.from({ length: 6 }, (_, i) => {
  const a = (Math.PI / 3) * i
  return `${(20 + 18 * Math.cos(a)).toFixed(2)},${(20 + 18 * Math.sin(a)).toFixed(2)}`
}).join(" ")

/** An achievement's icon in a flat-top hex: lit when earned, dim and locked when not. */
export function AchievementIcon({ icon, earned, className }: { icon: string; earned: boolean; className?: string }) {
  const Icon = ICONS[icon] ?? Medal
  return (
    <span
      aria-hidden
      className={cn("relative grid size-11 shrink-0 place-items-center", earned ? "text-glow" : "text-haze/60", className)}
    >
      <svg viewBox="0 0 40 40" className="absolute inset-0 size-full">
        <polygon points={hexPts} fill="currentColor" fillOpacity={earned ? 0.12 : 0.04} />
        <polygon
          points={hexPts}
          fill="none"
          stroke="currentColor"
          strokeOpacity={earned ? 0.9 : 0.35}
          strokeWidth="1.2"
          strokeLinejoin="round"
          style={earned ? { filter: "drop-shadow(0 0 3px currentColor)" } : undefined}
        />
      </svg>
      <Icon className={cn("relative size-5", earned && "drop-shadow-[0_0_5px_rgb(139_233_255/0.8)]")} strokeWidth={1.75} />
      {!earned && (
        <span className="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full border border-frame bg-void">
          <Lock className="size-2.5" />
        </span>
      )}
    </span>
  )
}

/**
 * Achievements grouped by category, earned first within each. With `collapsible`, it opens on a
 * short flat list: what is earned, plus the next one to earn in each category.
 */
export function AchievementGroups({
  achievements,
  showLocked = true,
  wide = false,
  collapsible = false,
}: {
  achievements: Achievement[]
  showLocked?: boolean
  /** Full page width on desktop: more tiles per row. */
  wide?: boolean
  collapsible?: boolean
}) {
  const [open, setOpen] = useState(false)
  const groups = ORDER.map((c) => {
    const all = achievements.filter((a) => a.category === c)
    const earned = all.filter((a) => a.earned_at)
    const locked = all.filter((a) => !a.earned_at)
    const list = showLocked ? [...earned, ...locked] : earned
    return { c, all, earned, locked, list }
  }).filter((g) => g.list.length > 0)
  const grid = cn("grid gap-2 sm:grid-cols-2", wide && "lg:grid-cols-3 xl:grid-cols-4")

  if (collapsible && !open) {
    const earned = groups
      .flatMap((g) => g.earned)
      .sort((x, y) => (y.earned_at ?? "").localeCompare(x.earned_at ?? ""))
    const next = groups.flatMap((g) => g.locked.slice(0, 1))
    const hidden = achievements.length - earned.length - next.length
    return (
      <div>
        <ul className={grid}>
          {earned.map((a) => (
            <AchievementTile key={a.slug} a={a} />
          ))}
          {next.map((a) => (
            <AchievementTile key={a.slug} a={a} label={`Next · ${CATEGORY[a.category] ?? a.category}`} />
          ))}
        </ul>
        {hidden > 0 && (
          <Button variant="ghost" size="sm" className="mt-2 w-full text-arc" onClick={() => setOpen(true)}>
            Show all {achievements.length} <ChevronDown />
          </Button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {groups.map((g) => (
        <section key={g.c} aria-labelledby={`ach-${g.c}`}>
          <div className="mb-1.5 flex items-baseline justify-between px-1">
            <h3 id={`ach-${g.c}`} className="text-xs font-semibold tracking-[0.14em] text-haze uppercase">
              {CATEGORY[g.c]}
            </h3>
            <span className="num text-xs text-haze">
              {g.earned.length}/{g.all.length}
            </span>
          </div>
          <ul className={grid}>
            {g.list.map((a) => (
              <AchievementTile key={a.slug} a={a} />
            ))}
          </ul>
        </section>
      ))}
      {collapsible && (
        <Button variant="ghost" size="sm" className="w-full text-arc" onClick={() => setOpen(false)}>
          Show less <ChevronUp />
        </Button>
      )}
    </div>
  )
}

function AchievementTile({ a, label }: { a: Achievement; label?: string }) {
  return (
    <li className={cn("panel flex items-center gap-3 px-3 py-2.5", a.earned_at ? "border-arc/40" : "opacity-70")}>
      <AchievementIcon icon={a.icon} earned={!!a.earned_at} />
      <div className="min-w-0">
        {label && <p className="text-[0.6875rem] font-semibold tracking-[0.12em] text-haze uppercase">{label}</p>}
        <p className={cn("font-medium", a.earned_at ? "text-frost" : "text-haze")}>{a.name}</p>
        <p className="text-sm text-haze">{a.description}</p>
        <p className="num mt-0.5 flex flex-wrap gap-x-2 text-xs">
          {a.earned_at && (
            <span className="text-arc/80">
              {formatDate(a.earned_at.slice(0, 10), { day: "numeric", month: "short", year: "numeric" })}
            </span>
          )}
          <span className={rarityTone(a.global_pct)} title="Share of all hunters who hold this">
            {rarityLabel(a.global_pct)}
          </span>
        </p>
      </div>
    </li>
  )
}

/** "12% of hunters", with the rare ones called out. */
function rarityLabel(pct: number | undefined): string {
  if (pct == null) return ""
  if (pct === 0) return "No hunter yet"
  const n = pct < 1 ? "<1" : pct < 10 ? pct.toFixed(1).replace(/\.0$/, "") : Math.round(pct).toString()
  return `${n}% of hunters${pct < 5 ? " · Rare" : ""}`
}

function rarityTone(pct: number | undefined): string {
  return pct != null && pct > 0 && pct < 5 ? "text-[#ffcf5a]" : "text-haze"
}
