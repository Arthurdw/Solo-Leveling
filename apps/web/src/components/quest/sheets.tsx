import { useState, type ReactNode } from "react"
import { Footprints, Play, Square, Timer, Trash2 } from "lucide-react"
import type { LogEntry, ObjectiveState, QuestDay, Units } from "@/api/types"
import { Pips, Meter } from "@/components/hud"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useNow } from "@/lib/device"
import {
  amount,
  clock,
  distance,
  distanceUnit,
  formatTime,
  OBJECTIVE_LABEL,
  OBJECTIVE_NOUN,
  pacePerKm,
  parseClock,
  toMetres,
} from "@/lib/format"
import { entriesFor, logEntry, nextSet, removeEntry, repMetrics, setSeconds } from "@/lib/log"
import { runStopwatch, useRunStartedAt } from "@/lib/run-stopwatch"

export function QuestSheet({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description: ReactNode
  children: ReactNode
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="mx-auto max-w-md border-frame bg-abyss">
        <DrawerHeader className="px-5 pb-2 text-left!">
          <DrawerTitle className="text-xl font-semibold text-frost">{title}</DrawerTitle>
          <DrawerDescription className="text-haze">{description}</DrawerDescription>
        </DrawerHeader>
        <div className="overflow-y-auto px-5 pb-[calc(var(--safe-bottom)+1.25rem)]">{children}</div>
      </DrawerContent>
    </Drawer>
  )
}

/* ---------------- rep objectives ---------------- */

export function RepSheet({
  day,
  objective,
  open,
  onOpenChange,
  onTimedSet,
}: {
  day: QuestDay
  objective: ObjectiveState
  open: boolean
  onOpenChange: (open: boolean) => void
  onTimedSet: (reps: number) => void
}) {
  const [custom, setCustom] = useState("")
  const [showCustom, setShowCustom] = useState(false)
  const o = objective
  const label = OBJECTIVE_LABEL[o.objective]
  const noun = OBJECTIVE_NOUN[o.objective]
  const next = nextSet(o.sets, o.done)
  const setSize = o.sets[0] ?? next
  const metrics = repMetrics(day, o.objective, setSize)
  const entries = entriesFor(day, "objective", o.objective)
  const canLog = day.editable

  const log = (reps: number) =>
    void logEntry(day.date, { kind: "objective", target_ref: o.objective, amount: reps }, `${reps} ${noun} logged`)

  const submitCustom = () => {
    const n = Math.round(Number(custom))
    if (n > 0) {
      log(n)
      setCustom("")
      setShowCustom(false)
    }
  }

  return (
    <QuestSheet
      open={open}
      onOpenChange={onOpenChange}
      title={label}
      description={`${o.sets.length} sets of ${setSize}${o.sets.some((s) => s !== setSize) ? " or so" : ""}, ${o.target} total.`}
    >
      <div className="flex items-baseline justify-between">
        <span className="num text-4xl font-bold text-frost">
          {o.done}
          <span className="text-xl text-haze"> / {o.target}</span>
        </span>
        {o.complete && <span className="text-sm text-glow">Complete</span>}
      </div>
      <Pips sets={o.sets} done={o.done} className="mt-3" />

      {canLog ? (
        <div className="mt-5 space-y-2">
          <Button size="lg" className="w-full" onClick={() => log(next)}>
            Log set of {next}
          </Button>
          <div className="grid grid-cols-3 gap-2">
            <Button variant="outline" onClick={() => log(5)}>
              +5
            </Button>
            <Button variant="outline" onClick={() => log(10)}>
              +10
            </Button>
            <Button variant="outline" onClick={() => setShowCustom((s) => !s)} aria-expanded={showCustom}>
              Custom
            </Button>
          </div>
          {showCustom && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                submitCustom()
              }}
            >
              <Input
                autoFocus
                type="number"
                inputMode="numeric"
                min={1}
                placeholder="Reps"
                aria-label="Reps"
                className="num"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
              <Button type="submit" disabled={!(Number(custom) > 0)}>
                Log
              </Button>
            </form>
          )}
          <Button variant="secondary" className="w-full" onClick={() => onTimedSet(next)}>
            <Timer />
            Start timed set
          </Button>
        </div>
      ) : (
        <p className="mt-5 text-sm text-haze">This day is closed. Entries can no longer change.</p>
      )}

      {metrics && (
        <dl className="mt-6 grid grid-cols-3 gap-2 border-y border-frame/70 py-3 text-center">
          <Metric label="Active time" value={clock(metrics.active)} />
          <Metric label="Pace" value={`${metrics.pace.toFixed(1)}/min`} />
          <Metric label={`Fastest ${setSize}`} value={metrics.fastest ? clock(metrics.fastest) : "–"} />
        </dl>
      )}

      <EntryList
        entries={entries}
        canRemove={canLog}
        onRemove={(id) => void removeEntry(day.date, id)}
        render={(e) => {
          const s = setSeconds(e)
          return (
            <>
              <span className="num text-frost">{e.amount}</span> <span className="text-haze">{noun}</span>
              {s && <span className="num ml-2 text-sm text-haze">in {clock(s)}</span>}
            </>
          )
        }}
      />
    </QuestSheet>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-haze">{label}</dt>
      <dd className="num mt-0.5 text-lg text-frost">{value}</dd>
    </div>
  )
}

export function EntryList({
  entries,
  canRemove,
  onRemove,
  render,
}: {
  entries: LogEntry[]
  canRemove: boolean
  onRemove: (id: string) => void
  render: (e: LogEntry) => ReactNode
}) {
  if (entries.length === 0) return <p className="mt-6 text-sm text-haze">Nothing logged yet today.</p>
  return (
    <section className="mt-6">
      <h3 className="mb-1 text-sm font-medium text-haze">Today's entries</h3>
      <ul className="divide-y divide-frame/60">
        {entries.map((e) => (
          <li key={e.id} className="flex min-h-12 items-center gap-3 py-1.5">
            <span className="num w-12 shrink-0 text-xs text-haze">{formatTime(e.occurred_at)}</span>
            <span className="min-w-0 flex-1">
              {render(e)}
              {e.backfilled && (
                <Badge variant="outline" className="ml-2 border-frame text-haze">
                  added late
                </Badge>
              )}
            </span>
            {canRemove && (
              <Button variant="ghost" size="icon-sm" aria-label="Remove entry" onClick={() => onRemove(e.id)}>
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ---------------- run ---------------- */

/** Run/walk is offered in the early distance tiers (up to 3 km). */
const runWalkAllowed = (o: ObjectiveState) => o.target <= 3000

export function RunSheet({
  day,
  objective,
  units,
  open,
  onOpenChange,
}: {
  day: QuestDay
  objective: ObjectiveState
  units: Units
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const o = objective
  const remaining = Math.max(0, o.target - o.done)
  const [dist, setDist] = useState("")
  const [time, setTime] = useState("")
  const [walked, setWalked] = useState(false)
  const [window, setWindow] = useState<{ startedAt: number; endedAt: number } | null>(null)
  const startedAt = useRunStartedAt()
  const now = useNow(1000, startedAt !== null && open)
  const entries = entriesFor(day, "objective", "run")
  const unit = distanceUnit(units)

  const seconds = time.trim() ? parseClock(time) : null
  const metres = Number(dist) > 0 ? toMetres(Number(dist), units) : 0
  const timeInvalid = time.trim() !== "" && (seconds === null || seconds <= 0)

  const stop = () => {
    const w = runStopwatch.stop()
    if (!w) return
    setWindow(w)
    setTime(clock((w.endedAt - w.startedAt) / 1000))
  }

  const save = async () => {
    if (metres <= 0 || timeInvalid) return
    const end = window?.endedAt ?? Date.now()
    const start = seconds ? (window && seconds === Math.round((window.endedAt - window.startedAt) / 1000) ? window.startedAt : end - seconds * 1000) : null
    await logEntry(
      day.date,
      {
        kind: "objective",
        target_ref: "run",
        amount: metres,
        ...(start !== null ? { started_at: new Date(start).toISOString(), ended_at: new Date(end).toISOString() } : {}),
        ...(runWalkAllowed(o) ? { walked } : {}),
      },
      `${distance(metres, units)} logged`,
    )
    setDist("")
    setTime("")
    setWindow(null)
  }

  return (
    <QuestSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Run"
      description={`${distance(o.target, units)} today, in as many runs as you like.`}
    >
      <div className="flex items-baseline justify-between">
        <span className="num text-4xl font-bold text-frost">
          {amount(o.done, "m", units)}
          <span className="text-xl text-haze"> / {distance(o.target, units)}</span>
        </span>
        {o.complete && <span className="text-sm text-glow">Complete</span>}
      </div>
      <Meter value={o.done} max={o.target} className="mt-3 h-2.5" />

      {day.editable ? (
        <>
          <div className="mt-5 rounded-md border border-frame bg-void/60 p-3">
            {startedAt !== null ? (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs text-haze">Stopwatch running</p>
                  <p className="num text-3xl text-glow glow-text">{clock((now - startedAt) / 1000)}</p>
                </div>
                <Button onClick={stop}>
                  <Square />
                  Stop
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-haze">Time your run here. It keeps going if you close the app.</p>
                <Button variant="secondary" onClick={() => runStopwatch.start()}>
                  <Play />
                  Start
                </Button>
              </div>
            )}
          </div>

          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1.5">
                <span className="text-sm text-frost">Distance</span>
                <div className="relative">
                  <Input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min={0}
                    className="num pr-10"
                    placeholder={remaining > 0 ? (remaining / (units === "imperial" ? 1609.344 : 1000)).toFixed(1) : "0"}
                    value={dist}
                    onChange={(e) => setDist(e.target.value)}
                  />
                  <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-haze">
                    {unit}
                  </span>
                </div>
              </label>
              <label className="space-y-1.5">
                <span className="text-sm text-frost">Time (optional)</span>
                <Input
                  inputMode="text"
                  placeholder="mm:ss"
                  className="num"
                  aria-invalid={timeInvalid}
                  value={time}
                  onChange={(e) => {
                    setTime(e.target.value)
                    setWindow(null)
                  }}
                />
              </label>
            </div>
            {metres > 0 && seconds && seconds > 0 && (
              <p className="text-sm text-haze">
                Pace <span className="num text-frost">{pacePerKm(seconds / (metres / 1000), units)}</span>
              </p>
            )}
            {runWalkAllowed(o) && (
              <label className="flex min-h-11 items-center justify-between gap-3">
                <span>
                  <span className="block text-frost">Run/walk</span>
                  <span className="text-sm text-haze">Walking breaks are fine at this stage.</span>
                </span>
                <Switch checked={walked} onCheckedChange={setWalked} />
              </label>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={metres <= 0 || timeInvalid}>
              <Footprints />
              Log run
            </Button>
          </form>
        </>
      ) : (
        <p className="mt-5 text-sm text-haze">This day is closed. Entries can no longer change.</p>
      )}

      <EntryList
        entries={entries}
        canRemove={day.editable}
        onRemove={(id) => void removeEntry(day.date, id)}
        render={(e) => {
          const s = setSeconds(e)
          return (
            <>
              <span className="num text-frost">{distance(e.amount, units)}</span>
              {s && (
                <span className="num ml-2 text-sm text-haze">
                  {clock(s)}, {pacePerKm(s / (e.amount / 1000), units)}
                </span>
              )}
              {e.walked && (
                <Badge variant="outline" className="ml-2 border-frame text-haze">
                  run/walk
                </Badge>
              )}
            </>
          )
        }}
      />
    </QuestSheet>
  )
}
