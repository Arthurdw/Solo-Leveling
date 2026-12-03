import { useState } from "react"
import { createPortal } from "react-dom"
import { Link } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { BedDouble, ChevronRight, Flame, TrendingDown } from "lucide-react"
import { toast } from "sonner"
import { api, errorMessage } from "@/api/client"
import { useMe, useQuest, useToday } from "@/api/queries"
import { keys } from "@/api/query-client"
import type { Feedback, Me, Objective, QuestDay, Suggestion } from "@/api/types"
import { Segmented } from "@/components/controls"
import { Meter, Panel, RankBadge } from "@/components/hud"
import { ExtrasCard } from "@/components/quest/extras-card"
import { HoldTimer, type HoldSpec } from "@/components/quest/hold-timer"
import { QuestPanel } from "@/components/quest/quest-panel"
import { RepSheet, RunSheet } from "@/components/quest/sheets"
import { TaskCard } from "@/components/quest/task-card"
import { taskOverlay } from "@/components/quest/task-overlay"
import { type NextTask, type SetProgress, TimedSet, type TimedSetSpec } from "@/components/quest/timed-set"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useNow } from "@/lib/device"
import { addDays, OBJECTIVE_LABEL, plural } from "@/lib/format"
import { nextSet } from "@/lib/log"
import { receiveDay } from "@/lib/outbox"

type Overlay = { kind: "timed"; spec: TimedSetSpec } | { kind: "hold"; spec: HoldSpec } | null

export function QuestPage() {
  const { data: me } = useMe()
  const { data: today, isPending, error, refetch } = useToday()
  const [sheet, setSheet] = useState<{ date: string; objective: Objective } | null>(null)
  const [overlay, setOverlay] = useState<Overlay>(null)

  // Yesterday can be backfilled until noon.
  const now = useNow(60_000)
  const beforeNoon = new Date(now).getHours() < 12
  const { data: yesterday } = useQuest(today && beforeNoon ? addDays(today.date, -1) : null)
  const showYesterday = !!yesterday?.editable && yesterday.status !== "rest" && yesterday.status !== "paused"

  if (isPending || !me) return <QuestSkeleton />
  if (error || !today)
    return (
      <div className="panel mt-6 p-5 text-center">
        <p className="text-frost">The quest couldn't be loaded.</p>
        <p className="mt-1 text-sm text-haze">{errorMessage(error)}</p>
        <Button className="mt-4" variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    )

  const units = me.settings.units
  const sheetDay = sheet ? (sheet.date === today.date ? today : yesterday) : undefined
  const sheetObjective = sheetDay?.objectives.find((o) => o.objective === sheet?.objective)
  const closeSheet = (open: boolean) => !open && setSheet(null)

  // The open timed set follows its day live: totals for the goal check, and what's left to do next.
  const timedDay =
    overlay?.kind === "timed" ? (overlay.spec.date === today.date ? today : yesterday) : undefined
  const nextAfter = (day: QuestDay, spec: TimedSetSpec): NextTask | null => {
    const current = (kind: string, ref: string) => spec.kind === kind && spec.ref === ref
    for (const o of day.objectives) {
      if (!o.active || o.disabled || o.complete || current("objective", o.objective)) continue
      const label = OBJECTIVE_LABEL[o.objective]
      return {
        label,
        open:
          o.objective === "run"
            ? () => {
                setOverlay(null)
                setSheet({ date: day.date, objective: o.objective })
              }
            : () =>
                setOverlay({
                  kind: "timed",
                  spec: { date: day.date, kind: "objective", ref: o.objective, label, target: nextSet(o.sets, o.done) },
                }),
      }
    }
    for (const [kind, task] of [
      ["penalty", day.penalty],
      ["challenge", day.challenge],
    ] as const) {
      if (!task || task.complete || current(kind, task.slug)) continue
      return { label: task.name, open: () => setOverlay(taskOverlay(day, task, kind)) }
    }
    return null
  }

  return (
    <div className="flex flex-col gap-4 pt-3 lg:grid lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start lg:gap-6 lg:pt-2">
      {/* Mobile is one column in reading order; desktop puts the quest on the left. */}
      <div className="contents lg:flex lg:flex-col lg:gap-4">
        <div className="flex flex-col gap-4 max-lg:order-2">
          <QuestPanel day={today} units={units} onOpen={(objective) => setSheet({ date: today.date, objective })} />
          <ExtrasCard day={today} onHold={(spec) => setOverlay({ kind: "hold", spec })} />
        </div>

        {showYesterday && yesterday && (
          <section aria-label="Yesterday" className="max-lg:order-4">
            <QuestPanel
              day={yesterday}
              units={units}
              title="Yesterday"
              showCountdown={false}
              onOpen={(objective) => setSheet({ date: yesterday.date, objective })}
            />
            <p className="mt-2 px-1 text-sm text-haze">Forgot to log something? You can add it until noon.</p>
          </section>
        )}
      </div>

      <div className="contents lg:sticky lg:top-6 lg:flex lg:flex-col lg:gap-4">
        <div className="max-lg:order-1 lg:panel lg:p-3">
          <PlayerStrip me={me} />
        </div>

        <div className="space-y-4 empty:hidden max-lg:order-3">
          {today.suggestions.map((s) => (
            <SuggestionBanner key={s.objective} s={s} />
          ))}

          {today.penalty && (
            <TaskCard
              day={today}
              task={today.penalty}
              kind="penalty"
              units={units}
              onTimedSet={(spec) => setOverlay({ kind: "timed", spec })}
              onHold={(spec) => setOverlay({ kind: "hold", spec })}
            />
          )}

          {today.challenge && (
            <TaskCard
              day={today}
              task={today.challenge}
              kind="challenge"
              units={units}
              onTimedSet={(spec) => setOverlay({ kind: "timed", spec })}
              onHold={(spec) => setOverlay({ kind: "hold", spec })}
            />
          )}

          {today.complete && (today.awakening_day === null || today.awakening_day >= 3) && (
            <FeedbackPanel day={today} />
          )}

          {!today.complete && today.status === "open" && today.editable && today.rest_tokens > 0 && (
            <RestTokenButton tokens={today.rest_tokens} />
          )}
        </div>
      </div>

      {sheetDay && sheetObjective && sheetObjective.objective !== "run" && (
        <RepSheet
          day={sheetDay}
          objective={sheetObjective}
          open
          onOpenChange={closeSheet}
          onTimedSet={(reps) => {
            setSheet(null)
            setOverlay({
              kind: "timed",
              spec: {
                date: sheetDay.date,
                kind: "objective",
                ref: sheetObjective.objective,
                label: OBJECTIVE_LABEL[sheetObjective.objective],
                target: reps,
              },
            })
          }}
        />
      )}
      {sheetDay && sheetObjective?.objective === "run" && (
        <RunSheet day={sheetDay} objective={sheetObjective} units={units} open onOpenChange={closeSheet} />
      )}

      {/* Portalled: the page's entry animation leaves a transform that would trap a fixed overlay. */}
      {overlay?.kind === "timed" &&
        createPortal(
          <TimedSet
            key={`${overlay.spec.kind}:${overlay.spec.ref}`}
            spec={overlay.spec}
            restSeconds={me.settings.rest_timer_seconds}
            autoStart={me.settings.auto_start_sets ?? true}
            progress={timedDay && progressOf(timedDay, overlay.spec)}
            next={timedDay?.editable ? nextAfter(timedDay, overlay.spec) : null}
            onClose={() => setOverlay(null)}
          />,
          document.body,
        )}
      {overlay?.kind === "hold" &&
        createPortal(<HoldTimer spec={overlay.spec} onClose={() => setOverlay(null)} />, document.body)}
    </div>
  )
}

function progressOf(day: QuestDay, spec: TimedSetSpec): SetProgress | undefined {
  if (spec.kind === "objective") {
    const o = day.objectives.find((x) => x.objective === spec.ref)
    return o && { done: o.done, target: o.target, sets: o.sets }
  }
  const task = spec.kind === "penalty" ? day.penalty : spec.kind === "challenge" ? day.challenge : null
  return task?.slug === spec.ref ? { done: task.done, target: task.target } : undefined
}

function PlayerStrip({ me }: { me: Me }) {
  const p = me.player
  return (
    <Link
      to="/status"
      className="flex items-center gap-3 rounded-md px-1 py-1 outline-none focus-visible:ring-2 focus-visible:ring-arc/60"
    >
      <RankBadge rank={p.rank} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate font-medium text-frost">
            {me.display_name}
            <span className="num ml-2 text-sm text-haze">Lv {p.level}</span>
          </p>
          {p.streak_current > 0 && (
            <span className="flex shrink-0 items-center gap-1 text-sm text-frost">
              <Flame className="size-4 text-arc" />
              <span className="num">{p.streak_current}</span>
              <span className="sr-only">day streak</span>
            </span>
          )}
        </div>
        <Meter value={p.xp_into_level} max={p.xp_for_next} className="mt-1.5" />
        <p className="num mt-1 text-[0.6875rem] text-haze">
          {p.xp_into_level} / {p.xp_for_next} XP
        </p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-haze" />
    </Link>
  )
}

const FEEDBACK: { value: Feedback; label: string }[] = [
  { value: "easy", label: "Easy" },
  { value: "good", label: "Good" },
  { value: "hard", label: "Hard" },
]

function FeedbackPanel({ day }: { day: QuestDay }) {
  const [saving, setSaving] = useState(false)
  const send = async (feedback: Feedback) => {
    setSaving(true)
    try {
      await receiveDay(await api<QuestDay>(`/quests/${day.date}/feedback`, { method: "PUT", body: { feedback } }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Panel aria-label="How did today feel?">
      <p className="font-medium text-frost">How did today feel?</p>
      <p className="mb-3 text-sm text-haze">This helps decide when your sets get bigger.</p>
      <fieldset disabled={saving}>
        <Segmented label="How did today feel?" value={day.feedback} options={FEEDBACK} onChange={(v) => void send(v)} />
      </fieldset>
    </Panel>
  )
}

function SuggestionBanner({ s }: { s: Suggestion }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const answer = async (accept: boolean) => {
    setBusy(true)
    try {
      await api(`/progression/${s.objective}/suggestion`, { method: "POST", body: { accept } })
      toast(accept ? `${OBJECTIVE_LABEL[s.objective]} eased to tier ${s.to_tier} from tomorrow` : "Keeping your current level")
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.today }),
        qc.invalidateQueries({ queryKey: keys.progression }),
      ])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel className="border-arc/50">
      <p className="flex items-center gap-2 font-medium text-frost">
        <TrendingDown className="size-4 text-arc" />
        Ease off {OBJECTIVE_LABEL[s.objective].toLowerCase()}?
      </p>
      <p className="mt-1 text-sm text-haze">{s.reason}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button onClick={() => void answer(true)} disabled={busy}>
          Go to tier {s.to_tier}
        </Button>
        <Button variant="outline" onClick={() => void answer(false)} disabled={busy}>
          Keep tier {s.from_tier}
        </Button>
      </div>
    </Panel>
  )
}

function RestTokenButton({ tokens }: { tokens: number }) {
  const [busy, setBusy] = useState(false)
  const rest = async () => {
    setBusy(true)
    try {
      await receiveDay(await api<QuestDay>("/quests/today/rest", { method: "POST" }))
      toast("Rest day taken. Your streak is safe.")
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="w-full text-haze">
          <BedDouble />
          Take a rest day ({plural(tokens, "token")} left)
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Take today off?</AlertDialogTitle>
          <AlertDialogDescription>
            This uses one rest token. Today earns no XP, but your streak is kept and there's no penalty.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep going</AlertDialogCancel>
          <AlertDialogAction onClick={() => void rest()} disabled={busy}>
            Use a rest token
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function QuestSkeleton() {
  return (
    <div className="space-y-4 pt-3" aria-busy="true" aria-label="Loading quest">
      <div className="flex items-center gap-3 px-1">
        <Skeleton className="size-9" />
        <Skeleton className="h-8 flex-1" />
      </div>
      <Skeleton className="h-80 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  )
}
