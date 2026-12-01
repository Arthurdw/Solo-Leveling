import { getRouteApi, Link } from "@tanstack/react-router"
import { ChevronLeft, ChevronRight, LocateFixed, Search, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useLeaderboard, useLeaderboardVisibility } from "@/api/queries"
import type { Leaderboard, LeaderboardEntry } from "@/api/types"
import { EmptyState, PageHeader } from "@/components/hud"
import { LeaderRow } from "@/components/leaderboard-list"
import { LevelSigil } from "@/components/tier"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { tierFor, tierStyle } from "@/lib/tiers"
import { cn } from "@/lib/utils"

const route = getRouteApi("/app/leaderboard")

export function LeaderboardPage() {
  const { page = 1, q } = route.useSearch()
  const navigate = route.useNavigate()
  const { data, isPending, isPlaceholderData, error } = useLeaderboard({ page, q })
  const { data: vis } = useLeaderboardVisibility()
  const listRef = useRef<HTMLDivElement>(null)

  // The box follows the URL (back/forward), and the URL follows the box after a pause.
  const [text, setText] = useState(q ?? "")
  const [seenQ, setSeenQ] = useState(q)
  if (seenQ !== q) {
    setSeenQ(q)
    if (text.trim() !== (q ?? "")) setText(q ?? "")
  }
  useEffect(() => {
    const t = text.trim()
    if (t === (q ?? "")) return
    const id = setTimeout(() => void navigate({ search: { q: t || undefined }, replace: true }), 250)
    return () => clearTimeout(id)
  }, [text, q, navigate])

  const goTo = (p: number, keepSearch = true) => {
    void navigate({ search: (prev) => ({ q: keepSearch ? prev.q : undefined, page: p > 1 ? p : undefined }) })
    listRef.current?.scrollIntoView({ block: "start", behavior: "smooth" })
  }

  const searching = !!q
  const youHere = !!data?.entries.some((e) => e.you)
  const podium = !!data && data.page === 1 && !searching

  return (
    <div className="space-y-5 pb-4">
      <PageHeader title="Leaderboard">
        {data && <span className="num text-sm text-haze">{data.total} hunters</span>}
      </PageHeader>
      <p className="-mt-2 px-1 text-sm text-haze">Ranked by total XP. Names and levels only; tap a hunter with a public profile to see more.</p>

      {vis && !vis.visible && (
        <p className="panel px-4 py-3 text-sm text-haze">
          You're hidden from the leaderboard.{" "}
          <Link to="/status" hash="sharing" className="text-arc underline-offset-4 hover:underline">
            Change this in Status
          </Link>
          .
        </p>
      )}

      <div role="search" className="space-y-1.5">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-haze" />
          <Input
            type="search"
            aria-label="Search hunters by name"
            placeholder="Search hunters"
            value={text}
            maxLength={40}
            autoComplete="off"
            enterKeyHint="search"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && text) {
                e.preventDefault()
                setText("")
              }
            }}
            className="pr-11 pl-9 [&::-webkit-search-cancel-button]:appearance-none"
          />
          {text && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Clear search"
              className="absolute top-1/2 right-1 -translate-y-1/2 text-haze hover:text-frost"
              onClick={() => {
                setText("")
                void navigate({ search: {}, replace: true })
              }}
            >
              <X />
            </Button>
          )}
        </div>
        {data && searching && data.matches > 0 && (
          <p className="num px-1 text-xs text-haze" aria-live="polite">
            {data.matches} {data.matches === 1 ? "match" : "matches"}
          </p>
        )}
      </div>

      {isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : error || !data ? (
        <EmptyState title="The leaderboard is unavailable right now.">Check your connection and try again.</EmptyState>
      ) : data.total === 0 ? (
        <EmptyState title="No one on the board yet.">Finish a day to place.</EmptyState>
      ) : (
        <>
          <div
            ref={listRef}
            className={cn("scroll-mt-4 space-y-5 transition-opacity", isPlaceholderData && "opacity-60")}
            aria-busy={isPlaceholderData}
          >
            {searching && data.matches === 0 ? (
              <EmptyState title={`No hunters match \u201c${q}\u201d.`}>Try part of a name.</EmptyState>
            ) : podium ? (
              <>
                <Podium entries={data.entries.slice(0, 3)} />
                {data.entries.length > 3 && (
                  <ol className="panel divide-y divide-frame/60" start={4}>
                    {data.entries.slice(3).map((e) => (
                      <LeaderRow key={e.position} e={e} />
                    ))}
                  </ol>
                )}
              </>
            ) : (
              <ol className="panel divide-y divide-frame/60" start={searching ? undefined : data.entries[0]?.position}>
                {data.entries.map((e) => (
                  <LeaderRow key={e.position} e={e} />
                ))}
              </ol>
            )}
            {data.you && !youHere && !searching && (
              <section aria-label="Your place">
                <p className="mb-1.5 px-1 text-xs tracking-[0.14em] text-haze uppercase">Your place</p>
                <ol className="panel">
                  <LeaderRow e={data.you} />
                </ol>
              </section>
            )}
          </div>
          <Pager data={data} youHere={youHere} searching={searching} onPage={goTo} />
        </>
      )}
    </div>
  )
}

/** Prev / page count / Next, plus a jump to the page holding the caller's own row. */
function Pager({
  data,
  youHere,
  searching,
  onPage,
}: {
  data: Leaderboard
  youHere: boolean
  searching: boolean
  onPage: (page: number, keepSearch?: boolean) => void
}) {
  const yourPage = data.you ? Math.ceil(data.you.position / data.per_page) : null
  const jump = yourPage !== null && (searching || !youHere)
  if (data.pages <= 1 && !jump) return null
  return (
    <nav aria-label="Leaderboard pages" className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      {data.pages > 1 ? (
        <div className="flex items-center justify-between gap-2 sm:justify-start">
          <Button
            variant="outline"
            size="sm"
            disabled={data.page <= 1}
            onClick={() => onPage(data.page - 1)}
            aria-label="Previous page"
          >
            <ChevronLeft />
            Prev
          </Button>
          <span className="num px-1 text-center text-sm whitespace-nowrap text-haze" aria-current="page">
            Page <span className="text-frost">{data.page}</span> of {data.pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={data.page >= data.pages}
            onClick={() => onPage(data.page + 1)}
            aria-label="Next page"
          >
            Next
            <ChevronRight />
          </Button>
        </div>
      ) : null}
      {jump && (
        <Button
          variant="ghost"
          size="sm"
          className="text-arc hover:text-glow max-sm:w-full sm:ml-auto"
          onClick={() => onPage(yourPage, false)}
        >
          <LocateFixed />
          Jump to my place
        </Button>
      )}
    </nav>
  )
}

/** Top three as raised cards: first in the middle, tallest. */
function Podium({ entries }: { entries: LeaderboardEntry[] }) {
  const order = entries.length === 3 ? [entries[1], entries[0], entries[2]] : entries
  return (
    <ol className="grid grid-cols-3 items-end gap-2" aria-label="Top three">
      {order.map((e) => {
        const t = tierFor(e.level)
        const first = e.position === 1
        return (
          <li
            key={e.position}
            className={cn(
              "panel relative flex flex-col items-center px-2 pt-3 pb-3 text-center",
              e.profile && "transition-colors hover:bg-arc/6 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-arc/60",
              first ? "min-h-48" : "min-h-40",
              e.you && "shadow-[inset_0_0_0_1px_rgb(79_195_255/0.5)]",
            )}
            style={{
              ...tierStyle(t),
              borderColor: `color-mix(in oklab, ${t.color} 45%, transparent)`,
              boxShadow: first ? `0 0 30px -8px ${t.color}` : undefined,
            }}
          >
            <span className="num text-xs font-bold" style={{ color: ["#ffcf5a", "#d6ecff", "#e0a372"][e.position - 1] }}>
              #{e.position}
            </span>
            <LevelSigil level={e.level} className={cn("my-2", first ? "size-20" : "size-16")} />
            <p className="w-full truncate text-sm font-medium text-frost">
              {e.profile ? (
                // Stretched over the card so the whole card opens the profile.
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
            </p>
            <p className="text-xs" style={{ color: t.color }}>
              {t.name}
            </p>
          </li>
        )
      })}
    </ol>
  )
}
