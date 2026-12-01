import { useEffect } from "react"
import { Link, useCanGoBack, useParams, useRouter } from "@tanstack/react-router"
import { ChevronLeft, Flame, Trophy } from "lucide-react"
import { usePublicProfile } from "@/api/queries"
import type { CalendarDay, PublicProfile } from "@/api/types"
import { AchievementGroups } from "@/components/achievements"
import { EmptyState, Meter, Panel, SectionHeading } from "@/components/hud"
import { TierCard } from "@/components/tier"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { distance, duration, formatDate } from "@/lib/format"
import { tierFor } from "@/lib/tiers"
import { cn } from "@/lib/utils"

const STATS: { key: keyof PublicProfile["stats"]; name: string }[] = [
  { key: "str", name: "Strength" },
  { key: "vit", name: "Vitality" },
  { key: "agi", name: "Agility" },
  { key: "end", name: "Endurance" },
  { key: "sen", name: "Sense" },
]

/** A player's shared card. Public: works without a session. */
export function PublicProfilePage() {
  const { slug } = useParams({ from: "/u/$slug" })
  const { data: p, isPending, error } = usePublicProfile(slug)
  const router = useRouter()
  const canGoBack = useCanGoBack()

  useEffect(() => {
    if (p) document.title = `${p.display_name} · Lv ${p.level} ${tierFor(p.level).name} · Daily Quest`
    return () => {
      document.title = "Daily Quest"
    }
  }, [p])

  return (
    <div className="mx-auto min-h-dvh max-w-md px-4 pt-safe pb-12 sm:max-w-2xl lg:max-w-4xl">
      <header className="flex items-center justify-between gap-3 py-4">
        <Link to="/" className="sys-title glow-text outline-none">
          <span className="text-arc/60">[ </span>Daily Quest<span className="text-arc/60"> ]</span>
        </Link>
        {canGoBack ? (
          // Opened from inside the app (the leaderboard): go back there.
          <Button size="sm" variant="outline" onClick={() => router.history.back()}>
            <ChevronLeft />
            Back
          </Button>
        ) : (
          <Button size="sm" variant="outline" asChild>
            <Link to="/welcome">Start your own</Link>
          </Button>
        )}
      </header>

      {isPending ? (
        <div className="space-y-4">
          <Skeleton className="h-60 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : error || !p ? (
        <EmptyState title="This profile isn't shared.">The link may have been switched off or replaced.</EmptyState>
      ) : (
        <Profile p={p} />
      )}
    </div>
  )
}

function Profile({ p }: { p: PublicProfile }) {
  const maxStat = Math.floor(Math.max(...Object.values(p.stats)) / 50) * 50 + 50
  const t = p.totals
  return (
    <div className="flex flex-col gap-5 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6">
      <div className="flex flex-col gap-5">
        <TierCard name={p.display_name} level={p.level} rank={p.rank} title={p.title} heading="Hunter">
          <p className="mt-4 text-sm text-haze italic">{tierFor(p.level).blurb}</p>
          <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
            <Fact label="Streak" value={p.streak_current} icon={<Flame className="size-3.5 text-arc" />} />
            <Fact label="Best" value={p.streak_best} />
            <Fact label="Quests" value={t.quests_completed} icon={<Trophy className="size-3.5 text-arc" />} />
          </dl>
          <p className="mt-3 text-xs text-haze">
            Hunting since {formatDate(p.member_since.slice(0, 10), { month: "long", year: "numeric" })}
          </p>
        </TierCard>

        {p.recent.length > 0 && <Recent days={p.recent} />}

        <section>
          <SectionHeading>Lifetime</SectionHeading>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Total label="Push-ups" value={t.pushups.toLocaleString()} />
            <Total label="Sit-ups" value={t.situps.toLocaleString()} />
            <Total label="Squats" value={t.squats.toLocaleString()} />
            <Total label="Distance run" value={distance(t.run_m, "metric", 1)} />
            <Total label="Time in holds" value={duration(t.hold_seconds)} />
          </dl>
        </section>
      </div>

      <div className="flex flex-col gap-5">
        <section>
          <SectionHeading>Stats</SectionHeading>
          <Panel>
            <ul className="space-y-3">
              {STATS.map((s) => (
                <li key={s.key}>
                  <div className="flex items-baseline justify-between">
                    <span className="text-frost">
                      {s.name} <span className="text-sm text-haze">{s.key.toUpperCase()}</span>
                    </span>
                    <span className="num text-frost">{p.stats[s.key]}</span>
                  </div>
                  <Meter value={p.stats[s.key]} max={maxStat} className="mt-1" />
                </li>
              ))}
            </ul>
          </Panel>
        </section>

        <section>
          <SectionHeading action={<span className="num text-sm text-haze">{p.achievements.length}</span>}>
            Achievements
          </SectionHeading>
          {p.achievements.length === 0 ? (
            <EmptyState title="None yet." />
          ) : (
            <AchievementGroups achievements={p.achievements} showLocked={false} />
          )}
        </section>
      </div>
    </div>
  )
}

function Fact({ label, value, icon }: { label: string; value: number; icon?: React.ReactNode }) {
  return (
    <div className="rounded-[3px] border border-frame/70 bg-void/40 px-2 py-2">
      <dt className="flex items-center justify-center gap-1 text-[0.6875rem] text-haze">
        {icon}
        {label}
      </dt>
      <dd className="num mt-0.5 text-xl font-semibold text-frost">{value}</dd>
    </div>
  )
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div className="panel px-3 py-2.5">
      <dt className="text-xs text-haze">{label}</dt>
      <dd className="num mt-0.5 text-lg font-semibold text-frost">{value}</dd>
    </div>
  )
}

/** The last 30 quest days as a strip of cells. */
function Recent({ days }: { days: CalendarDay[] }) {
  const done = days.filter((d) => d.status === "completed").length
  return (
    <section>
      <SectionHeading action={<span className="num text-sm text-haze">{done} / {days.length}</span>}>
        Last 30 days
      </SectionHeading>
      <Panel className="py-3">
        <ol className="grid grid-cols-[repeat(15,minmax(0,1fr))] gap-1" aria-label="Recent quest days">
          {days.map((d) => (
            <li
              key={d.date}
              title={`${formatDate(d.date, { day: "numeric", month: "short" })}: ${d.status}`}
              className={cn(
                "aspect-square rounded-[2px]",
                d.status === "completed"
                  ? "bg-glow shadow-[0_0_6px_rgb(139_233_255/0.6)]"
                  : d.status === "failed"
                    ? "bg-ember/50"
                    : d.status === "rest" || d.status === "paused"
                      ? "bg-haze/30"
                      : d.completion > 0
                        ? "bg-arc/40"
                        : "bg-frame/60",
              )}
            >
              <span className="sr-only">
                {d.date} {d.status}
              </span>
            </li>
          ))}
        </ol>
      </Panel>
    </section>
  )
}
