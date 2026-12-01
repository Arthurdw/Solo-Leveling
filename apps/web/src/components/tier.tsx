import type * as React from "react"
import type { Rank } from "@/api/types"
import { type Tier, tierFor, tierStyle } from "@/lib/tiers"
import { cn } from "@/lib/utils"
import { RankBadge, SysTitle, SysWindow } from "./hud"

/** Which effects a tier has earned. Each tier keeps everything below it. */
export function tierFx(t: Tier) {
  const i = t.index
  return {
    runes: i >= 2,
    aura: i >= 3,
    embers: i >= 4,
    sweep: i >= 5,
    rays: i >= 6,
    prism: i >= 7,
    glitch: i >= 8,
  }
}

const fxAttr = (t: Tier) =>
  Object.entries(tierFx(t))
    .filter(([, on]) => on)
    .map(([k]) => k)
    .join(" ")

const around = (n: number, r: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => {
    const a = (Math.PI * 2 * i) / n - Math.PI / 2 + offset
    return { x: 50 + r * Math.cos(a), y: 50 + r * Math.sin(a), deg: (a * 180) / Math.PI + 90 }
  })

/**
 * The level sigil: the level number inside a hex core, with rings that grow
 * with the tier. Rune ring at Hunter, a counter-turning marker ring at Elite,
 * radiant rays at Sovereign.
 */
export function LevelSigil({ level, className }: { level: number; className?: string }) {
  const t = tierFor(level)
  const fx = tierFx(t)
  const digits = String(level).length
  const core = around(6, 29)
    .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
    .join(" ")
  return (
    <span
      role="img"
      aria-label={`Level ${level}, ${t.name}`}
      className={cn("relative inline-block size-22 shrink-0", className)}
      style={{ ...tierStyle(t), color: t.color }}
    >
      <svg viewBox="0 0 100 100" aria-hidden className="size-full overflow-visible">
        <defs>
          <radialGradient id={`sg-core-${t.index}`} cx="50%" cy="40%" r="60%">
            <stop offset="0%" stopColor={t.color2} stopOpacity="0.35" />
            <stop offset="100%" stopColor={t.color} stopOpacity="0.04" />
          </radialGradient>
        </defs>
        {fx.rays && (
          <g className="spin-slow" data-reverse opacity="0.55">
            {Array.from({ length: 24 }, (_, i) => {
              const a = (Math.PI * 2 * i) / 24
              const r1 = 47
              const r2 = i % 2 ? 53 : 58
              return (
                <line
                  key={i}
                  x1={50 + r1 * Math.cos(a)}
                  y1={50 + r1 * Math.sin(a)}
                  x2={50 + r2 * Math.cos(a)}
                  y2={50 + r2 * Math.sin(a)}
                  stroke={i % 3 ? t.color : t.color2}
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              )
            })}
          </g>
        )}
        <circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1" />
        {fx.embers && (
          <g className="spin-slow" data-reverse>
            <circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1" strokeDasharray="1 7.2" />
            {around(8, 44).map((p, i) => (
              <rect
                key={i}
                x={p.x - 2}
                y={p.y - 2}
                width="4"
                height="4"
                transform={`rotate(45 ${p.x} ${p.y})`}
                fill={i % 2 ? t.color2 : "currentColor"}
              />
            ))}
          </g>
        )}
        {fx.runes && (
          <g className="spin-slow">
            <circle
              cx="50"
              cy="50"
              r="38"
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.75"
              strokeWidth="1.4"
              strokeDasharray="6 3 1 3"
            />
            {around(4, 38).map((p, i) => (
              <circle key={i} cx={p.x} cy={p.y} r="2.2" fill={t.color2} />
            ))}
          </g>
        )}
        <polygon points={core} fill={`url(#sg-core-${t.index})`} />
        <polygon
          points={core}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          style={{ filter: "drop-shadow(0 0 4px currentColor)" }}
        />
        <text
          x="50"
          y="51"
          textAnchor="middle"
          dominantBaseline="central"
          className="font-heading font-bold"
          fontSize={digits >= 3 ? 20 : digits === 2 ? 26 : 30}
          fill="#d6ecff"
          style={{ filter: `drop-shadow(0 0 6px ${t.color})` }}
        >
          {level}
        </text>
      </svg>
    </span>
  )
}

/** Small tier label for lists. */
export function TierChip({ level, className }: { level: number; className?: string }) {
  const t = tierFor(level)
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 text-xs font-medium", className)}
      style={{ ...tierStyle(t), color: t.color }}
    >
      <span aria-hidden className="size-1.5 rotate-45 bg-current shadow-[0_0_6px_currentColor]" />
      <span className={cn(t.index >= 5 && "tier-ink")}>{t.name}</span>
    </span>
  )
}

/** Rising motes, placed deterministically so they don't jump on re-render. */
function Embers({ count = 14 }: { count?: number }) {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
      {Array.from({ length: count }, (_, i) => {
        const r = (n: number) => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1
        return (
          <span
            key={i}
            className="tier-ember"
            style={
              {
                left: `${4 + r(1) * 92}%`,
                "--s": `${2 + r(2) * 2.5}px`,
                "--d": `${4 + r(3) * 4}s`,
                "--delay": `${-r(4) * 8}s`,
                "--drift": `${(r(5) - 0.5) * 40}px`,
              } as React.CSSProperties
            }
          />
        )
      })}
    </span>
  )
}

/**
 * The player card. Its frame, glow and effects follow the level tier, so the
 * same card at Lv 3 and Lv 30 look like different objects.
 */
export function TierCard({
  name,
  level,
  rank,
  title,
  heading = "Player",
  className,
  children,
}: {
  name: string
  level: number
  rank: Rank
  title: string | null
  heading?: string
  className?: string
  children?: React.ReactNode
}) {
  const t = tierFor(level)
  const fx = tierFx(t)
  return (
    <SysWindow className={cn("tier-card p-4 sm:p-5", className)} data-fx={fxAttr(t)} style={tierStyle(t)}>
      {fx.embers && <Embers count={fx.prism ? 22 : 14} />}
      {fx.sweep && <span aria-hidden className="tier-sweep" data-prism={fx.prism || undefined} />}
      <div className="relative z-[2]">
        <div className="flex items-center justify-between gap-2">
          <SysTitle as="h2">{heading}</SysTitle>
          <span className="text-xs font-semibold tracking-[0.16em] uppercase" style={{ color: t.color }}>
            <span className={cn(t.index >= 5 && "tier-ink")}>{t.name}</span>
          </span>
        </div>
        <div className="mt-4 flex items-center gap-4">
          <LevelSigil level={level} className="size-22 sm:size-24" />
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                "truncate font-heading text-2xl font-semibold text-frost",
                fx.glitch && "tier-glitch",
              )}
            >
              {name}
            </p>
            <p className="text-sm text-haze">{title ?? "No title yet"}</p>
            <div className="mt-2 flex items-center gap-2">
              <RankBadge rank={rank} className="size-8 text-sm" />
              <span className="text-sm text-haze">
                Rank <span className="text-frost">{rank}</span>
              </span>
            </div>
          </div>
        </div>
        {children}
      </div>
    </SysWindow>
  )
}
