import type * as React from "react"
import { cn } from "@/lib/utils"

/** The bracketed System window. Reserve for the quest panel and System messages. */
export function SysWindow({ className, children, ...props }: React.ComponentProps<"section">) {
  return (
    <section className={cn("sys-window rounded-[3px] scanlines", className)} {...props}>
      <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
        <span className="sys-sweep absolute inset-x-0 top-0 h-[12%] bg-linear-to-b from-transparent via-arc/12 to-transparent" />
      </span>
      {children}
    </section>
  )
}

/** "[ DAILY QUEST ]" style title. Children are the plain words. */
export function SysTitle({
  children,
  className,
  as: Tag = "h2",
}: {
  children: React.ReactNode
  className?: string
  as?: "h1" | "h2" | "h3"
}) {
  return (
    <Tag className={cn("sys-title flex items-center gap-2", className)}>
      <span aria-hidden className="text-arc/60">[</span>
      <span>{children}</span>
      <span aria-hidden className="text-arc/60">]</span>
    </Tag>
  )
}

export function Panel({ className, ...props }: React.ComponentProps<"section">) {
  return <section className={cn("panel p-4", className)} {...props} />
}

export function SectionHeading({
  children,
  action,
  className,
}: {
  children: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("mb-2 flex items-end justify-between gap-2 px-1", className)}>
      <h2 className="text-base font-semibold text-frost">{children}</h2>
      {action}
    </div>
  )
}

/**
 * Set pips: one segment per prescribed set, filled by how much of the day's
 * total has been logged so far.
 */
export function Pips({
  sets,
  done,
  className,
  size = "md",
}: {
  sets: number[]
  done: number
  className?: string
  size?: "sm" | "md"
}) {
  const before = sets.map((_, i) => sets.slice(0, i).reduce((a, b) => a + b, 0))
  return (
    <div className={cn("flex gap-1", className)} aria-hidden>
      {sets.map((s, i) => {
        const fill = Math.max(0, Math.min(1, (done - before[i]) / s))
        return (
          <span
            key={i}
            className={cn(
              "relative flex-1 overflow-hidden rounded-[1px] bg-frame/60",
              size === "sm" ? "h-1.5" : "h-2.5",
            )}
          >
            <span
              className={cn(
                "absolute inset-y-0 left-0 transition-[width] duration-300",
                fill >= 1 ? "bg-glow shadow-[0_0_8px_rgb(139_233_255/0.7)]" : "bg-arc",
              )}
              style={{ width: `${fill * 100}%` }}
            />
          </span>
        )
      })}
    </div>
  )
}

/** Thin progress meter. */
export function Meter({
  value,
  max,
  className,
  tone = "arc",
}: {
  value: number
  max: number
  className?: string
  tone?: "arc" | "ember"
}) {
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) * 100 : 0
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className={cn("h-1.5 overflow-hidden rounded-[1px] bg-frame/60", className)}
    >
      <div
        className={cn(
          "h-full transition-[width] duration-300",
          tone === "ember" ? "bg-ember" : pct >= 100 ? "bg-glow" : "bg-arc",
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}

/** Rank colour: steel for the low ranks, climbing to glow, with S in ember. */
const RANK_TONE: Record<string, string> = {
  E: "#7c93ad",
  D: "#a9c4e0",
  C: "#4fc3ff",
  B: "#4fc3ff",
  A: "#8be9ff",
  S: "#ff5a6e",
}
const RANK_TIER: Record<string, number> = { E: 0, D: 1, C: 2, B: 3, A: 4, S: 5 }

/** Hexagon point on a circle of radius r around (24, 24), pointy-top. */
const hex = (r: number) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i - Math.PI / 2
    return `${(24 + r * Math.cos(a)).toFixed(2)},${(24 + r * Math.sin(a)).toFixed(2)}`
  }).join(" ")
const OUTER = hex(21)
const INNER = hex(16.5)

/**
 * The hunter's rank emblem: a glowing hex frame with an inner ring. Higher
 * ranks light more of the vertex studs and fill the core brighter.
 */
export function RankBadge({ rank, className }: { rank: string; className?: string }) {
  const tone = RANK_TONE[rank] ?? RANK_TONE.C
  const tier = RANK_TIER[rank] ?? 2
  return (
    <span
      role="img"
      aria-label={`Rank ${rank}`}
      className={cn("relative inline-grid size-11 shrink-0 place-items-center font-heading text-lg", className)}
      style={{ color: tone }}
    >
      <svg viewBox="0 0 48 48" aria-hidden className="absolute inset-0 size-full overflow-visible">
        <polygon points={OUTER} fill="currentColor" fillOpacity={0.06 + tier * 0.025} />
        <polygon
          points={OUTER}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          style={{ filter: "drop-shadow(0 0 3px currentColor)" }}
        />
        <polygon points={INNER} fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="0.75" />
        {/* Vertex studs, lit clockwise from the top: one per rank above E. */}
        {Array.from({ length: 6 }, (_, i) => {
          const a = (Math.PI / 3) * i - Math.PI / 2
          const lit = i < tier + 1
          return (
            <circle
              key={i}
              cx={24 + 21 * Math.cos(a)}
              cy={24 + 21 * Math.sin(a)}
              r={lit ? 1.6 : 1.1}
              fill={lit ? "currentColor" : "#05070d"}
              stroke="currentColor"
              strokeWidth={lit ? 0 : 0.75}
            />
          )
        })}
      </svg>
      <span
        aria-hidden
        className="relative leading-none font-bold text-frost"
        style={{ textShadow: `0 0 10px ${tone}, 0 0 2px ${tone}` }}
      >
        {rank}
      </span>
    </span>
  )
}

export function EmptyState({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="panel px-4 py-8 text-center">
      <p className="font-medium text-frost">{title}</p>
      {children && <div className="mt-1 text-sm text-muted-foreground">{children}</div>}
    </div>
  )
}

export function PageHeader({
  title,
  children,
  className,
}: {
  title: string
  children?: React.ReactNode
  className?: string
}) {
  return (
    <header className={cn("flex items-center justify-between gap-3 px-1 pt-4 pb-3", className)}>
      <h1 className="font-heading text-2xl font-semibold tracking-tight text-frost">{title}</h1>
      {children}
    </header>
  )
}
