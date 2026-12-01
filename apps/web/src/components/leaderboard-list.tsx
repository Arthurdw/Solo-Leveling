import { Link } from "@tanstack/react-router"
import { ChevronRight } from "lucide-react"
import type { LeaderboardEntry } from "@/api/types"
import { tierFor, tierStyle } from "@/lib/tiers"
import { cn } from "@/lib/utils"
import { RankBadge } from "./hud"
import { TierChip } from "./tier"

const PLACE = ["#ffcf5a", "#d6ecff", "#e0a372"]

/**
 * One leaderboard row: place, name, tier and level. The row's edge carries the tier colour.
 * A public profile makes the whole row open it.
 */
export function LeaderRow({ e, className }: { e: LeaderboardEntry; className?: string }) {
  const t = tierFor(e.level)
  const podium = e.position <= 3
  return (
    <li
      className={cn(
        "relative flex items-center gap-3 px-3 py-2.5",
        e.profile && "transition-colors hover:bg-arc/6 has-[a:focus-visible]:bg-arc/8",
        e.you && "bg-arc/8 shadow-[inset_0_0_0_1px_rgb(79_195_255/0.45)]",
        className,
      )}
      style={tierStyle(t)}
      aria-current={e.you ? "true" : undefined}
    >
      <span
        aria-hidden
        className="absolute inset-y-1.5 left-0 w-0.5 rounded-full"
        style={{ background: t.color, boxShadow: t.index >= 3 ? `0 0 8px ${t.color}` : undefined }}
      />
      <span
        className={cn("num w-8 shrink-0 text-center text-sm", podium ? "font-bold" : "text-haze")}
        style={podium ? { color: PLACE[e.position - 1], textShadow: `0 0 8px ${PLACE[e.position - 1]}` } : undefined}
      >
        {e.position}
      </span>
      <RankBadge rank={e.rank} className="size-8 text-sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-frost">
          {e.profile ? (
            // Stretched over the row so the whole row is the target.
            <Link
              to="/u/$slug"
              params={{ slug: e.profile }}
              className="outline-none after:absolute after:inset-0 after:content-[''] hover:text-glow"
              aria-label={`${e.display_name}, open profile`}
            >
              {e.display_name}
            </Link>
          ) : (
            e.display_name
          )}
          {e.you && <span className="ml-2 text-xs font-normal text-arc">You</span>}
        </p>
        <TierChip level={e.level} />
      </div>
      <span className="text-right">
        <span className="block text-[0.6875rem] text-haze">Lv</span>
        <span className="num block text-lg leading-none font-semibold" style={{ color: t.index >= 1 ? t.color : undefined }}>
          {e.level}
        </span>
      </span>
      {e.profile ? (
        <ChevronRight aria-hidden className="-mr-1 size-4 shrink-0 text-haze" />
      ) : (
        <span aria-hidden className="-mr-1 w-4 shrink-0" />
      )}
    </li>
  )
}
