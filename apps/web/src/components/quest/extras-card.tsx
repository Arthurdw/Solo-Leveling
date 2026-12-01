import { useEffect, useRef, useState } from "react"
import { Check, Hourglass, Plus, Zap } from "lucide-react"
import { toast } from "sonner"
import { api, errorMessage } from "@/api/client"
import type { ExtraState, QuestDay } from "@/api/types"
import { burstFrom } from "@/components/fx"
import { Meter, SectionHeading } from "@/components/hud"
import { Button } from "@/components/ui/button"
import { clock } from "@/lib/format"
import { logEntry } from "@/lib/log"
import { receiveDay } from "@/lib/outbox"
import { cn } from "@/lib/utils"
import type { HoldSpec } from "./hold-timer"

/**
 * The holds and stretches the System planned for today. Optional: each one
 * held to target adds XP when the day closes, and none affect the streak.
 */
export function ExtrasCard({ day, onHold }: { day: QuestDay; onHold: (spec: HoldSpec) => void }) {
  const extras = day.extras ?? []
  if (extras.length === 0) return null
  const done = extras.filter((x) => x.done >= x.base_target).length
  return (
    <section aria-label="Extras today">
      <SectionHeading
        action={
          <span className="num text-sm text-haze">
            {done} / {extras.length}
          </span>
        }
      >
        Extras today
      </SectionHeading>
      <ul className="panel divide-y divide-frame/60">
        {extras.map((x) => (
          <ExtraRow key={x.slug} day={day} x={x} onHold={onHold} />
        ))}
      </ul>
      <p className="mt-2 px-1 text-xs text-haze">Optional. XP is added when the day closes.</p>
    </section>
  )
}

function ExtraRow({ day, x, onHold }: { day: QuestDay; x: ExtraState; onHold: (spec: HoldSpec) => void }) {
  const row = useRef<HTMLLIElement>(null)
  const base = x.done >= x.base_target
  const was = useRef({ base, complete: x.complete })
  const [flash, setFlash] = useState(false)
  useEffect(() => {
    const prev = was.current
    was.current = { base, complete: x.complete }
    const crossed = (x.complete && !prev.complete) || (base && !prev.base)
    if (!crossed) return
    const full = x.complete && x.doubled
    burstFrom(row.current, { count: full ? 40 : 24, power: full ? 320 : 260, rings: full ? 2 : undefined })
    setFlash(true)
    const t = setTimeout(() => setFlash(false), 900)
    return () => clearTimeout(t)
  }, [base, x.complete, x.doubled])

  const hold = () =>
    onHold({ date: day.date, kind: "extra", ref: x.slug, label: x.name, target: x.target, done: x.done })

  return (
    <li ref={row} className={cn("px-3 py-3", flash && "objective-clear")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={cn("flex flex-wrap items-center gap-1.5 font-medium", base ? "text-glow" : "text-frost")}>
            {base && <Check className="size-4" />}
            {x.name}
            <span className="rounded-[2px] border border-frame px-1 text-[0.625rem] font-normal tracking-wider text-haze uppercase">
              {x.category === "core" ? "Core" : "Mobility"}
            </span>
          </p>
          <p className="mt-0.5 line-clamp-2 text-xs text-haze">{x.description}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="num text-sm text-frost">
            {clock(x.done)} <span className="text-haze">/ {clock(x.target)}</span>
          </p>
          <p className={cn("num text-xs", x.doubled ? "text-glow" : "text-haze")}>
            +{x.doubled ? x.double_xp : x.xp} XP
          </p>
        </div>
      </div>
      <div className="relative mt-2">
        <Meter value={x.done} max={x.target} />
        {x.doubled && (
          <span
            aria-hidden
            className="absolute inset-y-[-2px] left-1/2 w-px bg-frost/70"
            title={`Normal hold ${clock(x.base_target)}`}
          />
        )}
      </div>
      {x.doubled && base && !x.complete && (
        <p className="mt-1.5 text-xs text-haze">
          Normal hold reached, +{x.xp} XP banked. Keep going to {clock(x.target)} for +{x.double_xp}.
        </p>
      )}
      {(x.offer || x.doubled) && day.editable && <DoubleDown day={day} x={x} />}
      {day.editable && (
        <div className="mt-2.5 flex gap-2">
          <Button variant="outline" size="sm" className="flex-1" onClick={hold}>
            <Hourglass className="size-3.5" />
            {x.complete ? "Hold more" : "Start hold"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="num"
            aria-label={`Log 30 seconds of ${x.name.toLowerCase()}`}
            onClick={(e) => {
              burstFrom(e.currentTarget, { count: 8, power: 180 })
              void logEntry(
                day.date,
                { kind: "extra", target_ref: x.slug, amount: 30 },
                `0:30 ${x.name.toLowerCase()} logged`,
              )
            }}
          >
            <Plus className="size-3.5" />
            0:30
          </Button>
        </div>
      )}
    </li>
  )
}

/** Today's double down: twice the hold for three times the XP. */
function DoubleDown({ day, x }: { day: QuestDay; x: ExtraState }) {
  const [busy, setBusy] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const set = async (on: boolean) => {
    setBusy(true)
    try {
      const next = await api<QuestDay>(`/quests/today/extras/${x.slug}/double`, { method: "PUT", body: { on } })
      await receiveDay(next)
      if (on) {
        burstFrom(btn.current, { count: 28, power: 300, rings: 2 })
        toast(`Double down accepted. Hold ${clock(x.base_target * 2)} for +${x.double_xp} XP.`)
      } else toast("Back to the normal hold.")
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  if (day.status === "paused") return null

  if (x.doubled) {
    return (
      <div className="mt-2.5 flex items-center justify-between gap-3 rounded-[2px] border border-glow/60 bg-arc/10 px-2.5 py-1.5 shadow-[0_0_14px_rgb(79_195_255/0.25)]">
        <p className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.12em] text-glow uppercase">
          <Zap className="size-3.5 fill-current" />
          Doubled
        </p>
        {!x.complete && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void set(false)}>
            Undo
          </Button>
        )}
      </div>
    )
  }

  return (
    <div className="mt-2.5 flex items-center justify-between gap-3 rounded-[2px] border border-arc/40 px-2.5 py-2">
      <p className="text-xs text-frost">
        <span className="font-semibold tracking-[0.12em] text-glow uppercase">Double down</span>
        <span className="mt-0.5 block text-haze">
          Hold {clock(x.base_target * 2)} for <span className="num text-glow">+{x.double_xp} XP</span> instead of +
          {x.xp}.
        </span>
      </p>
      <Button ref={btn} variant="outline" size="sm" disabled={busy} onClick={() => void set(true)}>
        <Zap className="size-3.5" />
        Accept
      </Button>
    </div>
  )
}
