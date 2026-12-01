import { type ReactNode, useEffect, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import { BedDouble, Check, ChevronRight, Copy, Flame, RefreshCw, Share2 } from "lucide-react"
import { toast } from "sonner"
import { api, errorMessage } from "@/api/client"
import { useLeaderboard, useLeaderboardVisibility, useMe, usePlayer, useShare } from "@/api/queries"
import { keys, queryClient } from "@/api/query-client"
import type { LeaderboardVisibility, Player, ShareState } from "@/api/types"
import { AchievementGroups } from "@/components/achievements"
import { Segmented } from "@/components/controls"
import { EmptyState, Meter, PageHeader, Panel, SectionHeading } from "@/components/hud"
import { LeaderRow } from "@/components/leaderboard-list"
import { TierCard } from "@/components/tier"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { nextTier, tierFor } from "@/lib/tiers"
import { cn } from "@/lib/utils"

const STATS: { key: keyof Player["stats"]; name: string; from: string }[] = [
  { key: "str", name: "Strength", from: "Push-ups and squats" },
  { key: "vit", name: "Vitality", from: "Sit-ups and holds" },
  { key: "agi", name: "Agility", from: "Running distance and pace" },
  { key: "end", name: "Endurance", from: "Streaks and time trials" },
  { key: "sen", name: "Sense", from: "Logging before the evening reminder" },
]

const MODE_BY_MULT: Record<string, string> = { "0.8": "Gentle", "1": "Standard", "1.5": "Hardcore" }

export function StatusPage() {
  const { data: me } = useMe()
  const { data: player, isPending, error } = usePlayer()

  if (isPending)
    return (
      <div className="space-y-4 pt-3">
        <Skeleton className="h-10 w-40" />
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    )
  if (error || !player) return <EmptyState title="Status is unavailable right now.">Check your connection and try again.</EmptyState>

  // Scale against the next round 50 above the best stat, so a fresh player does not show full bars.
  const maxStat = Math.floor(Math.max(...Object.values(player.stats)) / 50) * 50 + 50
  const earned = player.achievements.filter((a) => a.earned_at).length
  const next = nextTier(player.level)
  const mult = player.xp_multiplier ?? 1

  return (
    <div className="pb-4">
      <PageHeader title="Status" />
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-6 lg:gap-y-10">
        <div className="contents lg:flex lg:flex-col lg:gap-6">
          <TierCard
            name={me?.display_name ?? "Player"}
            level={player.level}
            rank={player.rank}
            title={player.title}
            className="max-lg:order-1"
          >
            <div className="mt-5">
              <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
                <span className="text-haze">XP to Lv {player.level + 1}</span>
                <span className="num text-frost">
                  {player.xp_into_level.toLocaleString()}{" "}
                  <span className="text-haze">/ {player.xp_for_next.toLocaleString()}</span>
                </span>
              </div>
              <Meter value={player.xp_into_level} max={player.xp_for_next} className="h-2" />
              <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-haze">
                <span>
                  {next ? (
                    <>
                      Next tier: <span style={{ color: next.color }}>{next.name}</span> at Lv {next.min}
                    </>
                  ) : (
                    "Final tier reached. Levels keep going."
                  )}
                </span>
                <span className="num">
                  XP ×{mult} · {MODE_BY_MULT[String(mult)] ?? "Custom"}
                </span>
              </div>
            </div>
            <p className="mt-3 text-sm text-haze italic">{tierFor(player.level).blurb}</p>
            {player.best_rank !== player.rank && (
              <p className="mt-2 text-sm text-haze">Best rank reached: {player.best_rank}</p>
            )}
          </TierCard>

          <dl className="grid grid-cols-3 gap-2 max-lg:order-2">
            <Tile icon={<Flame className="size-4 text-arc" />} label="Streak" value={player.streak_current} />
            <Tile label="Best streak" value={player.streak_best} />
            <Tile icon={<BedDouble className="size-4 text-arc" />} label="Rest tokens" value={player.rest_tokens} />
          </dl>

          <Sharing className="max-lg:order-6" />
        </div>

        <div className="contents lg:flex lg:flex-col lg:gap-6">
          {/* Heading inside the panel so the column tops line up with the player card. */}
          <Panel aria-labelledby="stats-title" className="max-lg:order-3">
            <h2 id="stats-title" className="mb-3 text-base font-semibold text-frost">
              Stats
            </h2>
            <ul className="space-y-3">
              {STATS.map((s) => (
                <li key={s.key}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-frost">
                      {s.name} <span className="text-sm text-haze">{s.key.toUpperCase()}</span>
                    </span>
                    <span className="num text-lg text-frost">{player.stats[s.key]}</span>
                  </div>
                  <Meter value={player.stats[s.key]} max={maxStat} className="mt-1" />
                  <p className="mt-1 text-xs text-haze">{s.from}</p>
                </li>
              ))}
            </ul>
          </Panel>

          <LeaderboardPreview className="max-lg:order-4" />
        </div>

        <section className="max-lg:order-5 lg:col-span-2">
          <SectionHeading action={<span className="num text-sm text-haze">{earned} of {player.achievements.length}</span>}>
            Achievements
          </SectionHeading>
          {player.achievements.length === 0 ? (
            <EmptyState title="No achievements yet.">Your first full quest earns one.</EmptyState>
          ) : (
            <AchievementGroups achievements={player.achievements} wide collapsible />
          )}
        </section>
      </div>
    </div>
  )
}

function Tile({ label, value, icon }: { label: string; value: number; icon?: ReactNode }) {
  return (
    <div className="panel px-3 py-3">
      <dt className="flex items-center gap-1 text-xs text-haze">
        {icon}
        {label}
      </dt>
      <dd className="num mt-1 text-2xl font-semibold text-frost">{value}</dd>
    </div>
  )
}

function LeaderboardPreview({ className }: { className?: string }) {
  const { data, isPending, error } = useLeaderboard()
  const top = data?.entries.slice(0, 5) ?? []
  const youBelow = data?.you && !top.some((e) => e.you) ? data.you : null
  return (
    <section className={className}>
      <SectionHeading
        action={
          <Link to="/leaderboard" className="flex items-center gap-0.5 text-sm text-arc hover:text-glow">
            Full board <ChevronRight className="size-4" />
          </Link>
        }
      >
        Leaderboard
      </SectionHeading>
      {isPending ? (
        <Skeleton className="h-56 w-full" />
      ) : error || !data ? (
        <EmptyState title="The leaderboard is unavailable right now." />
      ) : top.length === 0 ? (
        <EmptyState title="No one on the board yet." />
      ) : (
        <ol className="panel divide-y divide-frame/60">
          {top.map((e) => (
            <LeaderRow key={e.position} e={e} />
          ))}
          {youBelow && <LeaderRow e={youBelow} className="border-t-2 border-dashed border-frame" />}
        </ol>
      )}
    </section>
  )
}

type ProfileLevel = "private" | "link" | "public"
const PROFILE_LEVELS: { value: ProfileLevel; label: string }[] = [
  { value: "private", label: "Private" },
  { value: "link", label: "Link only" },
  { value: "public", label: "Public" },
]

/** Who can see this player: private, link-only or public profile, and the leaderboard listing. */
function Sharing({ className }: { className?: string }) {
  const { data: share } = useShare()
  const { data: vis } = useLeaderboardVisibility()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [confirmRotate, setConfirmRotate] = useState(false)
  const rotateTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(rotateTimer.current), [])

  const level: ProfileLevel | null = !share ? null : share.public ? "public" : share.enabled ? "link" : "private"
  const setLevel = async (to: ProfileLevel) => {
    if (to === level) return
    setBusy(true)
    try {
      const body = { enabled: to !== "private", public: to === "public" }
      queryClient.setQueryData(keys.share, await api<ShareState>("/profile/share", { method: "PUT", body }))
      void queryClient.invalidateQueries({ queryKey: keys.leaderboard })
    } catch (e) {
      toast.error("Sharing not changed", { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  const rotate = async () => {
    if (!confirmRotate) {
      setConfirmRotate(true)
      rotateTimer.current = setTimeout(() => setConfirmRotate(false), 4000)
      return
    }
    clearTimeout(rotateTimer.current)
    setConfirmRotate(false)
    setBusy(true)
    try {
      queryClient.setQueryData(keys.share, await api<ShareState>("/profile/share/rotate", { method: "POST" }))
      toast.success("New link made", { description: "The old link no longer works." })
    } catch (e) {
      toast.error("Link not changed", { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!share?.url) return
    try {
      await navigator.clipboard.writeText(share.url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      toast("Copy failed. Select the link and copy it by hand.")
    }
  }

  const nativeShare = () => {
    if (!share?.url) return
    void navigator.share?.({ title: "My Daily Quest profile", url: share.url }).catch(() => {})
  }

  const setVisible = async (visible: boolean) => {
    const prev = queryClient.getQueryData<LeaderboardVisibility>(keys.leaderboardVisibility)
    queryClient.setQueryData(keys.leaderboardVisibility, { visible })
    try {
      await api<LeaderboardVisibility>("/profile/leaderboard", { method: "PUT", body: { visible } })
      void queryClient.invalidateQueries({ queryKey: keys.leaderboard })
    } catch (e) {
      queryClient.setQueryData(keys.leaderboardVisibility, prev)
      toast.error("Not changed", { description: errorMessage(e) })
    }
  }

  return (
    <section id="sharing" className={className}>
      <SectionHeading>Sharing</SectionHeading>
      <div className="panel divide-y divide-frame/60">
        <div className="px-4 py-3">
          <p id="profile-level" className="font-medium text-frost">
            Who can see your profile
          </p>
          <p className="text-sm text-haze">Your card, stats, totals and achievements. Never your email or schedule.</p>
          <Segmented
            label="Who can see your profile"
            value={level}
            onChange={(v) => !busy && void setLevel(v)}
            options={PROFILE_LEVELS}
            size="sm"
            className={cn("mt-3", (!share || busy) && "pointer-events-none opacity-60")}
          />
          <p className="mt-2 text-sm text-haze" aria-live="polite">
            {level === "public"
              ? vis?.visible
                ? "Hunters on the leaderboard can open it from your row. The link works too."
                : "You are hidden from the leaderboard, so for now only the link opens it."
              : level === "link"
                ? "Only people you send the link to."
                : "Only you."}
          </p>
          {share?.enabled && share.url && (
            <div className="mt-3 space-y-2">
              <div className="flex items-center gap-2 rounded-[3px] border border-frame bg-void/60 py-1 pr-1 pl-3">
                <span className="num min-w-0 flex-1 truncate text-sm text-frost select-all">{share.url}</span>
                <Button variant="ghost" size="icon-sm" aria-label="Copy link" onClick={() => void copy()}>
                  {copied ? <Check className="text-glow" /> : <Copy />}
                </Button>
                {"share" in navigator && (
                  <Button variant="ghost" size="icon-sm" aria-label="Share link" onClick={nativeShare}>
                    <Share2 />
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" asChild>
                  <a href={share.url} target="_blank" rel="noreferrer">
                    Preview
                  </a>
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void rotate()}>
                  <RefreshCw />
                  {confirmRotate ? "Tap again: old link stops working" : "New link"}
                </Button>
              </div>
            </div>
          )}
        </div>
        <div className="flex items-start gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <label htmlFor="lb-visible" className="font-medium text-frost">
              Show me on the leaderboard
            </label>
            <p className="text-sm text-haze">Your name and level only.</p>
          </div>
          <Switch
            id="lb-visible"
            checked={!!vis?.visible}
            disabled={!vis}
            onCheckedChange={(on) => void setVisible(on)}
          />
        </div>
      </div>
    </section>
  )
}
