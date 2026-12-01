import { Star } from "lucide-react"
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts"
import { useCalendar, useExtras, useExtrasHistory, useHistory, useMe, useRecords, useToday, useTotals } from "@/api/queries"
import type { CalendarDay, HistoryPoint, Objective, QuestStatus, Units } from "@/api/types"
import { Segmented } from "@/components/controls"
import { EmptyState, Meter, PageHeader, Panel, SectionHeading } from "@/components/hud"
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart"
import { Skeleton } from "@/components/ui/skeleton"
import {
  addDays,
  clock,
  distance,
  distanceValue,
  distanceUnit,
  duration,
  formatDate,
  localDate,
  OBJECTIVE_LABEL,
  OBJECTIVES,
  pacePerKm,
  recordValue,
  weekday,
} from "@/lib/format"
import { cn } from "@/lib/utils"

type Range = "7" | "30" | "90" | "365"
const RANGES: { value: Range; label: string }[] = [
  { value: "7", label: "7 d" },
  { value: "30", label: "30 d" },
  { value: "90", label: "90 d" },
  { value: "365", label: "Year" },
]

export function ProgressPage() {
  const { data: me } = useMe()
  const { data: today } = useToday()
  const [range, setRange] = useState<Range>("30")
  const [objective, setObjective] = useState<Objective>("pushups")
  const units: Units = me?.settings.units ?? "metric"
  const days = Number(range)
  const to = today?.date ?? localDate()
  const from = addDays(to, -(days - 1))

  return (
    <div className="space-y-6 pb-4">
      <div className="lg:flex lg:items-center lg:justify-between lg:gap-6 lg:pt-4">
        <PageHeader title="Progress" className="lg:p-0" />
        <Segmented label="Time range" value={range} options={RANGES} onChange={setRange} className="lg:w-96" />
      </div>

      <section>
        <SectionHeading>Quest calendar</SectionHeading>
        <Calendar from={from} to={to} />
      </section>

      <section>
        <SectionHeading>By objective</SectionHeading>
        <Segmented
          label="Objective"
          size="sm"
          value={objective}
          onChange={setObjective}
          options={OBJECTIVES.map((o) => ({ value: o, label: OBJECTIVE_LABEL[o] }))}
          className="mb-3"
        />
        <ObjectiveCharts objective={objective} days={days} units={units} />
      </section>

      <Extras />

      <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
        <Records units={units} />
        <Totals units={units} />
      </div>
    </div>
  )
}

/* ---------------- quest calendar ---------------- */

const STATUS_NAME: Record<QuestStatus, string> = {
  open: "In progress",
  completed: "Completed",
  failed: "Missed",
  rest: "Rest day",
  paused: "Paused",
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
/** Monday = 0. */
const monIndex = (date: string) => (weekday(date) + 6) % 7

/** Status colours. Tiles carry a number, so they also set the text colour. */
function tone(d: CalendarDay | undefined): string {
  if (!d) return "bg-frame/20 text-haze/60"
  switch (d.status) {
    case "completed":
      return "bg-glow text-void shadow-[0_2px_10px_-2px_rgb(139_233_255/0.55)]"
    case "failed":
      return "bg-ember/25 text-ember shadow-[inset_0_0_0_1px_rgb(255_90_110/0.55)]"
    case "rest":
      return "bg-transparent text-arc shadow-[inset_0_0_0_1px_rgb(79_195_255/0.55)]"
    case "paused":
      return "bg-haze/15 text-haze"
    case "open":
      return "bg-arc/10 text-frost"
  }
}

function dayLabel(date: string, d: CalendarDay | undefined) {
  const when = formatDate(date, { weekday: "short", day: "numeric", month: "short" })
  if (!d) return `${when}: no quest`
  return `${when}: ${STATUS_NAME[d.status]}${d.status === "open" || d.status === "failed" ? `, ${Math.round(d.completion * 100)}%` : ""}`
}

/** One day. `open` days fill from the bottom with their progress. */
function DayCell({
  date,
  d,
  today,
  i,
  children,
  className,
}: {
  date: string
  d: CalendarDay | undefined
  today: boolean
  i: number
  children?: ReactNode
  className?: string
}) {
  const label = dayLabel(date, d)
  return (
    <span
      role="gridcell"
      aria-label={label}
      title={label}
      aria-current={today ? "date" : undefined}
      className={cn(
        "cell-in relative isolate overflow-hidden rounded-[3px]",
        tone(d),
        today && "outline-1 outline-offset-2 outline-arc",
        className,
      )}
      style={{ "--i": i } as CSSProperties}
    >
      {d?.status === "open" && d.completion > 0 && (
        <span
          aria-hidden
          className="absolute inset-x-0 bottom-0 -z-10 bg-arc/45"
          style={{ height: `${Math.round(d.completion * 100)}%` }}
        />
      )}
      {children}
    </span>
  )
}

function Calendar({ from, to }: { from: string; to: string }) {
  const { data, isPending } = useCalendar(from, to)
  const byDate = useMemo(() => new Map((data ?? []).map((d) => [d.date, d])), [data])
  const dates = useMemo(() => {
    const out: string[] = []
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
    return out
  }, [from, to])

  if (isPending) return <Skeleton className="h-48 w-full" />

  const count = (s: QuestStatus) => data?.filter((d) => d.status === s).length ?? 0
  const completed = count("completed")
  const tracked = data?.length ?? 0
  const props = { dates, byDate, today: to }

  return (
    <Panel className="overflow-hidden">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-sm text-haze">
          <span className="num text-lg text-frost">{completed}</span>
          <span className="num text-haze"> / {tracked}</span> quest days cleared
        </p>
        <p className="num text-sm text-haze">
          {tracked > 0 ? Math.round((completed / tracked) * 100) : 0}%
        </p>
      </div>

      {dates.length <= 7 ? (
        <WeekStrip {...props} />
      ) : dates.length <= 31 ? (
        <MonthGrid {...props} />
      ) : (
        <Heatmap {...props} />
      )}

      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-haze">
        {(["completed", "open", "failed", "rest", "paused"] as const).map((s) => (
          <li key={s} className="flex items-center gap-1.5">
            <span
              className={cn("relative size-3 overflow-hidden rounded-[2px]", tone({ date: "", status: s, completion: 0 }))}
            >
              {s === "open" && <span className="absolute inset-x-0 bottom-0 h-1/2 bg-arc/45" />}
            </span>
            {STATUS_NAME[s]}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

interface GridProps {
  dates: string[]
  byDate: Map<string, CalendarDay>
  today: string
}

/** The last seven days as one row of labelled tiles. */
function WeekStrip({ dates, byDate, today }: GridProps) {
  return (
    <div role="grid" aria-label="Quest days" className="grid grid-cols-7 gap-1.5 sm:gap-2.5">
      <div role="row" className="contents">
        {dates.map((date, i) => {
          const d = byDate.get(date)
          return (
            <div key={date} className="flex min-w-0 flex-col items-center gap-1.5">
              <span aria-hidden className={cn("text-xs", date === today ? "text-arc" : "text-haze")}>
                {WEEKDAYS[monIndex(date)].slice(0, date === today ? 5 : 3)}
              </span>
              <DayCell
                date={date}
                d={d}
                today={date === today}
                i={i * 3}
                className="flex aspect-[3/4] w-full flex-col items-center justify-center gap-0.5"
              >
                <span className="num text-base font-semibold sm:text-lg">{Number(date.slice(8))}</span>
                {d && (d.status === "open" || d.status === "failed") && (
                  <span className="num text-[0.65rem] opacity-80">{Math.round(d.completion * 100)}%</span>
                )}
              </DayCell>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** About a month: Monday-first weeks with the date in each tile. */
function MonthGrid({ dates, byDate, today }: GridProps) {
  const lead = monIndex(dates[0])
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...dates]
  while (cells.length % 7) cells.push(null)
  const rows = Array.from({ length: cells.length / 7 }, (_, r) => cells.slice(r * 7, r * 7 + 7))
  return (
    <div role="grid" aria-label="Quest days" className="mx-auto max-w-lg space-y-1.5">
      <div role="row" className="grid grid-cols-7 gap-1.5">
        {WEEKDAYS.map((w) => (
          <span key={w} role="columnheader" className="text-center text-xs text-haze">
            {w.slice(0, 2)}
          </span>
        ))}
      </div>
      {rows.map((row, r) => (
        <div key={r} role="row" className="grid grid-cols-7 gap-1.5">
          {row.map((date, c) =>
            date ? (
              <DayCell
                key={date}
                date={date}
                d={byDate.get(date)}
                today={date === today}
                i={r * 7 + c}
                className="aspect-square p-1"
              >
                <span className="num text-xs font-semibold">{Number(date.slice(8))}</span>
              </DayCell>
            ) : (
              <span key={c} aria-hidden />
            ),
          )}
        </div>
      ))}
    </div>
  )
}

/** Months to a year: weeks run left to right, newest on the right. */
function Heatmap({ dates, byDate, today }: GridProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const lead = monIndex(dates[0])
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...dates]
  const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, w) => cells.slice(w * 7, w * 7 + 7))

  // Month label over the first week that starts a new month.
  const months = weeks.map((week, w) => {
    const first = week.find((d): d is string => !!d)
    if (!first) return null
    const prev = w > 0 ? weeks[w - 1].find((d): d is string => !!d) : null
    if (prev && prev.slice(5, 7) === first.slice(5, 7)) return null
    return formatDate(first, { month: "short" })
  })

  // Newest week in view on narrow screens.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [dates])

  // Columns share the width evenly: they shrink to fit the panel, never below
  // 11px (then the strip scrolls) and never above ~31px (then it centres).
  const n = weeks.length
  const cols = `1.75rem repeat(${n}, minmax(0, 1fr))`
  return (
    <div ref={scroller} className="-mx-1 overflow-x-auto pb-1">
      <div role="grid" aria-label="Quest days" className="mx-auto grid w-full gap-[3px] p-1"
        style={{ gridTemplateColumns: cols, minWidth: 36 + n * 14, maxWidth: 36 + n * 34 }}
      >
        <span aria-hidden />
        {months.map((m, w) => (
          <span key={w} aria-hidden className="h-4 w-0 overflow-visible text-[0.65rem] whitespace-nowrap text-haze">
            {m}
          </span>
        ))}
        {WEEKDAYS.map((name, r) => (
          <div key={name} role="row" className="contents">
            <span aria-hidden className="flex h-0 items-center self-center pr-1 text-[0.65rem] leading-none text-haze">
              {r % 2 === 0 ? name : ""}
            </span>
            {weeks.map((week, w) => {
              const date = week[r]
              if (!date) return <span key={w} aria-hidden />
              return (
                <DayCell
                  key={date}
                  date={date}
                  d={byDate.get(date)}
                  today={date === today}
                  i={w + r}
                  className="aspect-square rounded-[2px] outline-offset-1"
                />
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

/* ---------------- charts ---------------- */

const shortDate = (v: unknown) => formatDate(String(v), { day: "numeric", month: "short" })

interface TipProps {
  active?: boolean
  payload?: readonly { value?: unknown; name?: unknown; color?: string; dataKey?: unknown }[]
  label?: unknown
}

function tip(format: (value: number, key: string) => string, names: Record<string, string>) {
  return function Tip({ active, payload, label }: TipProps) {
    if (!active || !payload?.length) return null
    return (
      <div className="rounded-md border border-frame bg-abyss px-2.5 py-1.5 text-xs shadow-lg">
        <p className="mb-1 text-haze">{shortDate(label)}</p>
        {payload
          .filter((p) => typeof p.value === "number")
          .map((p) => (
            <p key={String(p.dataKey)} className="flex items-center gap-2 text-frost">
              <span className="size-2 rounded-[1px]" style={{ background: p.color }} />
              <span className="text-haze">{names[String(p.dataKey)] ?? String(p.name)}</span>
              <span className="num ml-auto">{format(p.value as number, String(p.dataKey))}</span>
            </p>
          ))}
      </div>
    )
  }
}

function ChartCard({
  title,
  description,
  empty,
  children,
}: {
  title: string
  description?: string
  empty?: string | false
  children: ReactNode
}) {
  return (
    <Panel className="px-3 pt-3 pb-2">
      <h3 className="px-1 font-medium text-frost">{title}</h3>
      {description && <p className="px-1 text-xs text-haze">{description}</p>}
      {empty ? <p className="px-1 py-8 text-center text-sm text-haze">{empty}</p> : <div className="mt-2">{children}</div>}
    </Panel>
  )
}

const axis = {
  tickLine: false,
  axisLine: false,
  tickMargin: 6,
  fontSize: 11,
} as const

function ObjectiveCharts({ objective, days, units }: { objective: Objective; days: number; units: Units }) {
  const { data, isPending, error } = useHistory(objective, days)
  if (isPending)
    return (
      <div className="space-y-3">
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    )
  if (error || !data) return <EmptyState title="History is unavailable right now." />
  if (data.length === 0) return <EmptyState title="Nothing logged in this range yet." />
  return objective === "run" ? <RunCharts data={data} units={units} /> : <RepCharts data={data} label={OBJECTIVE_LABEL[objective]} />
}

function RepCharts({ data, label }: { data: HistoryPoint[]; label: string }) {
  const timed = data.some((d) => d.timed_sets > 0)
  const hasF100 = data.some((d) => d.fastest_100_seconds !== null)
  const noun = label.toLowerCase()

  const totalCfg = {
    total: { label: "Done", color: "var(--chart-1)" },
    target: { label: "Target", color: "var(--chart-4)" },
  } satisfies ChartConfig
  const setCfg = { value: { label: "Set size", color: "var(--chart-1)" } } satisfies ChartConfig
  const paceCfg = { best_pace: { label: "Best pace", color: "var(--chart-1)" } } satisfies ChartConfig
  const fastCfg = { fastest_set_seconds: { label: "Fastest set", color: "var(--chart-2)" } } satisfies ChartConfig
  const f100Cfg = { fastest_100_seconds: { label: "Fastest 100", color: "var(--chart-2)" } } satisfies ChartConfig
  const activeCfg = { active_seconds: { label: "Active time", color: "var(--chart-3)" } } satisfies ChartConfig

  return (
    <div className="grid gap-3 lg:grid-cols-2 lg:[&>:first-child]:col-span-2">
      <ChartCard title="Daily total" description={`${label} per day against the day's target`}>
        <ChartContainer config={totalCfg} className="aspect-auto h-48 w-full">
          <ComposedChart data={data} margin={{ left: -16, right: 4, top: 4 }}>
            <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
            <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
            <YAxis {...axis} width={44} allowDecimals={false} />
            <ChartTooltip cursor={{ fill: "rgb(79 195 255 / 0.08)" }} content={tip((v) => v.toLocaleString(), { total: "Done", target: "Target" })} />
            <Bar dataKey="total" fill="var(--color-total)" radius={[2, 2, 0, 0]} maxBarSize={18} />
            <Line dataKey="target" type="stepAfter" stroke="var(--color-target)" strokeDasharray="4 3" dot={false} strokeWidth={1.5} />
          </ComposedChart>
        </ChartContainer>
      </ChartCard>

      <ChartCard title="Set size" description="Reps per prescribed set. It steps up as you progress.">
        <ChartContainer config={setCfg} className="aspect-auto h-36 w-full">
          <LineChart data={data} margin={{ left: -16, right: 4, top: 4 }}>
            <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
            <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
            <YAxis {...axis} width={44} allowDecimals={false} domain={[0, "dataMax + 2"]} />
            <ChartTooltip content={tip((v) => `${v} reps`, { value: "Set size" })} />
            <Line dataKey="value" type="stepAfter" stroke="var(--color-value)" strokeWidth={2} dot={false} />
          </LineChart>
        </ChartContainer>
      </ChartCard>

      <ChartCard
        title="Pace"
        description="Best reps per minute in a timed set"
        empty={!timed && `Use "Start timed set" on ${noun} to track your speed.`}
      >
        <ChartContainer config={paceCfg} className="aspect-auto h-40 w-full">
          <LineChart data={data} margin={{ left: -16, right: 4, top: 4 }}>
            <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
            <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
            <YAxis {...axis} width={44} />
            <ChartTooltip content={tip((v) => `${v.toFixed(1)}/min`, { best_pace: "Best pace" })} />
            <Line dataKey="best_pace" stroke="var(--color-best_pace)" strokeWidth={2} dot={{ r: 2.5 }} connectNulls />
          </LineChart>
        </ChartContainer>
      </ChartCard>

      {timed && (
        <ChartCard title="Fastest full set" description="Lower is faster">
          <ChartContainer config={fastCfg} className="aspect-auto h-40 w-full">
            <LineChart data={data} margin={{ left: -8, right: 4, top: 4 }}>
              <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
              <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
              <YAxis {...axis} width={44} tickFormatter={(v: number) => clock(v)} />
              <ChartTooltip content={tip((v) => clock(v), { fastest_set_seconds: "Fastest set" })} />
              <Line dataKey="fastest_set_seconds" stroke="var(--color-fastest_set_seconds)" strokeWidth={2} dot={{ r: 2.5 }} connectNulls />
            </LineChart>
          </ChartContainer>
        </ChartCard>
      )}

      {timed && (
        <ChartCard
          title="Fastest 100"
          description="Quickest 100 reps in one session, rests of 3 minutes or less"
          empty={!hasF100 && "Time all your sets in one go to get a fastest 100."}
        >
          <ChartContainer config={f100Cfg} className="aspect-auto h-40 w-full">
            <LineChart data={data} margin={{ left: -8, right: 4, top: 4 }}>
              <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
              <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
              <YAxis {...axis} width={44} tickFormatter={(v: number) => clock(v)} />
              <ChartTooltip content={tip((v) => clock(v), { fastest_100_seconds: "Fastest 100" })} />
              <Line dataKey="fastest_100_seconds" stroke="var(--color-fastest_100_seconds)" strokeWidth={2} dot={{ r: 2.5 }} connectNulls />
            </LineChart>
          </ChartContainer>
        </ChartCard>
      )}

      {timed && (
        <ChartCard title="Active time" description="Time spent in timed sets each day">
          <ChartContainer config={activeCfg} className="aspect-auto h-36 w-full">
            <BarChart data={data} margin={{ left: -8, right: 4, top: 4 }}>
              <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
              <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
              <YAxis {...axis} width={44} tickFormatter={(v: number) => clock(v)} />
              <ChartTooltip cursor={{ fill: "rgb(79 195 255 / 0.08)" }} content={tip((v) => duration(v), { active_seconds: "Active time" })} />
              <Bar dataKey="active_seconds" fill="var(--color-active_seconds)" radius={[2, 2, 0, 0]} maxBarSize={18} />
            </BarChart>
          </ChartContainer>
        </ChartCard>
      )}
    </div>
  )
}

function RunCharts({ data, units }: { data: HistoryPoint[]; units: Units }) {
  const unit = distanceUnit(units)
  const rows = data.map((d) => ({
    date: d.date,
    total: distanceValue(d.total, units),
    target: distanceValue(d.target, units),
    pace: d.best_pace,
  }))
  const hasPace = rows.some((r) => r.pace !== null)
  const distCfg = {
    total: { label: "Distance", color: "var(--chart-1)" },
    target: { label: "Target", color: "var(--chart-4)" },
  } satisfies ChartConfig
  const paceCfg = { pace: { label: "Pace", color: "var(--chart-2)" } } satisfies ChartConfig
  const paceFmt = (v: number) => pacePerKm(v, units)

  return (
    <div className="grid gap-3 lg:grid-cols-2 lg:[&>:first-child]:col-span-2">
      <ChartCard title="Distance" description={`${unit} per day against the day's target`}>
        <ChartContainer config={distCfg} className="aspect-auto h-48 w-full">
          <ComposedChart data={rows} margin={{ left: -16, right: 4, top: 4 }}>
            <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
            <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
            <YAxis {...axis} width={44} />
            <ChartTooltip
              cursor={{ fill: "rgb(79 195 255 / 0.08)" }}
              content={tip((v) => `${v.toFixed(2)} ${unit}`, { total: "Distance", target: "Target" })}
            />
            <Bar dataKey="total" fill="var(--color-total)" radius={[2, 2, 0, 0]} maxBarSize={18} />
            <Line dataKey="target" type="stepAfter" stroke="var(--color-target)" strokeDasharray="4 3" dot={false} strokeWidth={1.5} />
          </ComposedChart>
        </ChartContainer>
      </ChartCard>
      <ChartCard title="Best pace" description="Lower is faster" empty={!hasPace && "Add a time to your runs to see your pace."}>
        <ChartContainer config={paceCfg} className="aspect-auto h-40 w-full">
          <LineChart data={rows} margin={{ left: 0, right: 4, top: 4 }}>
            <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
            <XAxis dataKey="date" {...axis} tickFormatter={shortDate} minTickGap={24} />
            <YAxis
              {...axis}
              width={48}
              reversed
              domain={["dataMin - 15", "dataMax + 15"]}
              tickFormatter={(v: number) => clock(units === "imperial" ? v * 1.609344 : v)}
            />
            <ChartTooltip content={tip(paceFmt, { pace: "Pace" })} />
            <Line dataKey="pace" stroke="var(--color-pace)" strokeWidth={2} dot={{ r: 2.5 }} connectNulls />
          </LineChart>
        </ChartContainer>
      </ChartCard>
    </div>
  )
}

/* ---------------- extras ---------------- */

/**
 * Extras on their own: weekly time held as a chart, then where each extra
 * stands on its way to the longest hold. Hidden until extras are in use.
 */
function Extras() {
  const { data: overview } = useExtras()
  const { data: weeks } = useExtrasHistory()
  if (!overview || !weeks) return null
  const on = overview.extras.filter((x) => x.enabled)
  if (on.length === 0 && !weeks.some((w) => w.seconds > 0)) return null

  const data = weeks.map((w) => ({ ...w, minutes: Math.round(w.seconds / 6) / 10 }))
  const cfg = { minutes: { label: "Held", color: "var(--chart-1)" } } satisfies ChartConfig
  const done = weeks.reduce((n, w) => n + w.done, 0)
  const planned = weeks.reduce((n, w) => n + w.planned, 0)

  return (
    <section>
      <SectionHeading>Extras</SectionHeading>
      <div className="grid gap-3 lg:grid-cols-2 lg:items-start">
        <ChartCard
          title="Time held per week"
          description={`Last 12 weeks${planned > 0 ? `. ${done} of ${planned} planned sessions held to target.` : "."}`}
        >
          <ChartContainer config={cfg} className="aspect-auto h-40 w-full">
            <BarChart data={data} margin={{ left: -16, right: 4, top: 4 }}>
              <CartesianGrid vertical={false} strokeDasharray="2 4" stroke="var(--color-frame)" />
              <XAxis dataKey="week" {...axis} tickFormatter={shortDate} minTickGap={24} />
              <YAxis {...axis} width={44} allowDecimals={false} unit="m" />
              <ChartTooltip cursor={{ fill: "rgb(79 195 255 / 0.08)" }} content={<WeekTip />} />
              <Bar dataKey="minutes" fill="var(--color-minutes)" radius={[2, 2, 0, 0]} maxBarSize={22} />
            </BarChart>
          </ChartContainer>
        </ChartCard>
        {on.length > 0 && (
          <Panel className="px-3 pt-3 pb-1">
            <h3 className="px-1 font-medium text-frost">Building up</h3>
            <p className="px-1 text-xs text-haze">Current hold and sessions a week. Bars fill toward {clock(overview.max_seconds)}.</p>
            <ul className="mt-1.5 divide-y divide-frame/40" aria-label="Extras in progress">
              {on.map((x) => (
                <li key={x.slug} className="grid grid-cols-[minmax(0,1fr)_4.5rem_auto] items-center gap-3 px-1 py-2 text-sm">
                  <span className="flex min-w-0 items-center gap-1.5 text-frost">
                    <span className="truncate">{x.name}</span>
                    {x.priority && <Star aria-label="Priority" className="size-3 shrink-0 fill-current text-glow" />}
                  </span>
                  <Meter value={x.level} max={x.max_level} />
                  <span className="num w-[6.5rem] text-right text-frost">
                    {clock(x.target_seconds)}
                    <span className="text-haze"> · {x.per_week}×/wk</span>
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    </section>
  )
}

function WeekTip({ active, payload }: TipProps) {
  const w = active ? (payload?.[0] as { payload?: { week: string; seconds: number; planned: number; done: number } })?.payload : undefined
  if (!w) return null
  return (
    <div className="rounded-md border border-frame bg-abyss px-2.5 py-1.5 text-xs shadow-lg">
      <p className="mb-1 text-haze">Week of {shortDate(w.week)}</p>
      <p className="num text-frost">{clock(w.seconds)} held</p>
      {w.planned > 0 && (
        <p className="num text-haze">
          {w.done} / {w.planned} sessions
        </p>
      )}
    </div>
  )
}

/* ---------------- records & totals ---------------- */

function Records({ units }: { units: Units }) {
  const { data, isPending } = useRecords()
  return (
    <section>
      <SectionHeading>Personal records</SectionHeading>
      {isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : !data?.length ? (
        <EmptyState title="No records yet.">Timed sets and runs with a time set your first records.</EmptyState>
      ) : (
        <ul className="panel divide-y divide-frame/60">
          {data.map((r) => (
            <li key={r.key} className="flex min-h-12 items-center justify-between gap-3 px-4 py-2">
              <span className="min-w-0">
                <span className="block text-frost">{r.label}</span>
                <span className="text-xs text-haze">{formatDate(r.achieved_on, { day: "numeric", month: "short", year: "numeric" })}</span>
              </span>
              <span className="num shrink-0 text-lg text-glow">{recordValue(r, units)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Totals({ units }: { units: Units }) {
  const { data, isPending } = useTotals()
  if (isPending) return <Skeleton className="h-40 w-full" />
  if (!data) return null
  const items: [string, string][] = [
    ["Push-ups", data.pushups.toLocaleString()],
    ["Sit-ups", data.situps.toLocaleString()],
    ["Squats", data.squats.toLocaleString()],
    ["Distance", distance(data.run_m, units, 1)],
    ["Time holding", duration(data.hold_seconds)],
    ["Quests completed", data.quests_completed.toLocaleString()],
    ["Days logged", data.days_logged.toLocaleString()],
    ["Challenges done", data.challenges_completed.toLocaleString()],
  ]
  return (
    <section>
      <SectionHeading>Lifetime</SectionHeading>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2">
        {items.map(([label, value]) => (
          <div key={label} className="panel px-3 py-3">
            <dt className="text-xs text-haze">{label}</dt>
            <dd className="num mt-1 text-xl font-semibold text-frost">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
