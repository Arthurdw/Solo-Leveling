import { useState, type ReactNode } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { QRCodeSVG } from "qrcode.react"
import { Check, Copy, Download, KeyRound, LogOut, Minus, Pencil, Plus, QrCode, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { ApiError, api, errorMessage } from "@/api/client"
import { useMe, usePasskeys, usePauses, useProgression, useSessions, useToday } from "@/api/queries"
import { keys } from "@/api/query-client"
import type {
  AssessmentResult,
  DeviceLink,
  Equipment,
  Me,
  Objective,
  PasskeyInfo,
  Pause,
  ProgressionItem,
  SessionInfo,
  Settings,
  Units,
} from "@/api/types"
import { Field, ModeTitle, NativeSelect, OptionCard, Row, Segmented } from "@/components/controls"
import { ExtrasSettings } from "@/components/extras-settings"
import { EmptyState, PageHeader, Panel, SectionHeading } from "@/components/hud"
import { InstallApp } from "@/components/install-app"
import { PushControl, RemindersEditor } from "@/components/reminders"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { saveSnapshot } from "@/lib/db"
import { primeAudio, setSoundOn, sfx, soundOn, useNow } from "@/lib/device"
import {
  distance,
  distanceUnit,
  formatDate,
  localDate,
  OBJECTIVE_LABEL,
  OBJECTIVES,
  relativeTime,
  toMetres,
} from "@/lib/format"
import { addPasskey, forgetUser, logout } from "@/lib/session"
import { PasskeyCancelled } from "@/lib/webauthn"
import { cn } from "@/lib/utils"
import { EQUIPMENT, PENALTY_MODES, timezones } from "@/lib/options"

export function SettingsPage() {
  const { data: me } = useMe()
  if (!me)
    return (
      <div className="space-y-4 pt-4">
        <Skeleton className="h-10 w-40" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  const units = me.settings.units
  return (
    <div className="pb-6">
      <PageHeader title="Settings" />
      {/* One column on mobile in this order; two on desktop. */}
      <div className="flex flex-col gap-8 lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-8">
        <div className="contents lg:flex lg:flex-col lg:gap-8">
          <div className="max-lg:order-1">
            <ProfileForm key={JSON.stringify(me.settings)} me={me} />
          </div>
          <div className="space-y-8 max-lg:order-3">
            <Training units={units} />
            <ExtrasSettings />
          </div>
        </div>
        <div className="contents lg:flex lg:flex-col lg:gap-8">
          <section className="max-lg:order-2">
            <SectionHeading>Reminders</SectionHeading>
            <Panel className="space-y-4">
              <PushControl compact />
              <RemindersEditor />
            </Panel>
          </section>
          <div className="space-y-8 max-lg:order-4">
            <Pauses />
            <Passkeys />
            <Sessions />
            <section>
              <SectionHeading>App</SectionHeading>
              <div className="space-y-4">
                <SoundSetting />
                <InstallApp />
              </div>
            </section>
            <Account me={me} />
          </div>
        </div>
      </div>
    </div>
  )
}

/** Sound effects are a per-device choice, saved straight away. */
function SoundSetting() {
  const [on, setOn] = useState(soundOn)
  return (
    <div className="panel flex items-center justify-between gap-4 p-4">
      <div className="min-w-0">
        <label htmlFor="s-sound" className="block text-frost">
          Sound effects
        </label>
        <p className="text-sm text-haze">Countdowns, reps, logs and level-ups. On this device.</p>
      </div>
      <Switch
        id="s-sound"
        checked={on}
        onCheckedChange={(next) => {
          setSoundOn(next)
          setOn(next)
          if (next) {
            primeAudio()
            sfx.blip()
          }
        }}
      />
    </div>
  )
}

/* ---------------- profile & quest settings ---------------- */

const REST_TIMER = [
  { value: "0", label: "Off" },
  { value: "45", label: "45 s" },
  { value: "60", label: "60 s" },
  { value: "90", label: "90 s" },
  { value: "120", label: "2 min" },
] as const

const hourLabel = (h: number) =>
  new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

function ProfileForm({ me }: { me: Me }) {
  const qc = useQueryClient()
  // A cached profile from before auto-start existed lacks the field; it defaults on.
  const current: Settings = { ...me.settings, auto_start_sets: me.settings.auto_start_sets ?? true }
  const [draft, setDraft] = useState<Settings>(current)
  const [busy, setBusy] = useState(false)
  const zones = useState(timezones)[0]

  const dirty = JSON.stringify(draft) !== JSON.stringify(current)
  const nameValid = draft.display_name.trim().length > 0 && draft.display_name.trim().length <= 40
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const toggleEquipment = (e: Equipment) =>
    set("equipment", draft.equipment.includes(e) ? draft.equipment.filter((x) => x !== e) : [...draft.equipment, e])
  const restOptions = REST_TIMER.some((o) => Number(o.value) === draft.rest_timer_seconds)
    ? REST_TIMER
    : [...REST_TIMER, { value: String(draft.rest_timer_seconds), label: `${draft.rest_timer_seconds} s` }]

  const save = async () => {
    setBusy(true)
    try {
      const settings = await api<Settings>("/settings", {
        method: "PUT",
        body: { ...draft, display_name: draft.display_name.trim() },
      })
      const next: Me = { ...me, display_name: settings.display_name, settings }
      qc.setQueryData(keys.me, next)
      void saveSnapshot("me", next)
      // Reset hour, units and penalty mode change how today is shown.
      void qc.invalidateQueries({ queryKey: keys.today })
      toast("Settings saved")
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <SectionHeading>Profile and quest</SectionHeading>
      <form
        className="panel space-y-5 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && nameValid) void save()
        }}
      >
        <Field label="Name" htmlFor="s-name">
          <Input
            id="s-name"
            autoComplete="nickname"
            maxLength={40}
            value={draft.display_name}
            onChange={(e) => set("display_name", e.target.value)}
          />
        </Field>
        <Field label="Time zone" htmlFor="s-tz" hint="Your quest day follows this time zone.">
          <NativeSelect id="s-tz" value={draft.timezone} onChange={(e) => set("timezone", e.target.value)}>
            {(zones.includes(draft.timezone) ? zones : [draft.timezone, ...zones]).map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Day resets at" htmlFor="s-reset" hint="Night owls can move the reset past midnight.">
          <NativeSelect id="s-reset" value={draft.reset_hour} onChange={(e) => set("reset_hour", Number(e.target.value))}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {hourLabel(h)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Units">
          <Segmented<Units>
            label="Units"
            value={draft.units}
            onChange={(v) => set("units", v)}
            options={[
              { value: "metric", label: "Kilometres" },
              { value: "imperial", label: "Miles" },
            ]}
          />
        </Field>
        <Field label="Rest timer between sets">
          <Segmented
            label="Rest timer between sets"
            size="sm"
            value={String(draft.rest_timer_seconds)}
            onChange={(v) => set("rest_timer_seconds", Number(v))}
            options={restOptions}
          />
        </Field>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <label htmlFor="s-autostart" className="block text-sm font-medium text-frost">
              Start the next set automatically
            </label>
            <p className="text-xs text-haze">
              {draft.rest_timer_seconds > 0
                ? "When the rest runs out, after a 5-second countdown. Not once an item's goal for the day is met."
                : "Needs a rest timer."}
            </p>
          </div>
          <Switch
            id="s-autostart"
            checked={draft.auto_start_sets && draft.rest_timer_seconds > 0}
            disabled={draft.rest_timer_seconds === 0}
            onCheckedChange={(on) => set("auto_start_sets", on)}
          />
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-1.5 text-sm font-medium text-frost">When a quest is missed</legend>
          <div role="radiogroup" aria-label="When a quest is missed" className="space-y-2">
            {PENALTY_MODES.map((p) => (
              <OptionCard key={p.value} checked={draft.penalty_mode === p.value} onSelect={() => set("penalty_mode", p.value)} title={<ModeTitle title={p.title} xp={p.xp} />}>
                {p.description}
              </OptionCard>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-1.5 text-sm font-medium text-frost">Equipment</legend>
          {EQUIPMENT.map((e) => (
            <OptionCard
              key={e.value}
              role="checkbox"
              checked={draft.equipment.includes(e.value)}
              onSelect={() => toggleEquipment(e.value)}
              title={e.title}
            >
              {e.description}
            </OptionCard>
          ))}
        </fieldset>
        <div className="flex gap-2">
          <Button type="submit" className="flex-1" disabled={!dirty || !nameValid || busy}>
            {busy ? "Saving" : "Save changes"}
          </Button>
          {dirty && (
            <Button type="button" variant="ghost" onClick={() => setDraft(me.settings)}>
              Discard
            </Button>
          )}
        </div>
      </form>
    </section>
  )
}

/* ---------------- training: tiers, retest, injury toggles ---------------- */

function stepText(p: { value: number; sets: number[]; target: number }, objective: Objective, units: Units) {
  if (objective === "run") return distance(p.target, units, 1)
  const uniform = p.sets.length > 0 && p.sets.every((s) => s === p.sets[0])
  return uniform ? `${p.sets.length} × ${p.sets[0]}` : `${p.target} in ${p.sets.length} sets`
}

function Training({ units }: { units: Units }) {
  const { data, isPending, error } = useProgression()
  const { data: today } = useToday()
  return (
    <section>
      <SectionHeading>Training</SectionHeading>
      <p className="mb-3 px-1 text-sm text-haze">
        Tier changes and retests apply from your next quest day. Turn an objective off while you recover from an injury.
      </p>
      {isPending ? (
        <Skeleton className="h-72 w-full" />
      ) : error || !data ? (
        <EmptyState title="Training levels are unavailable right now." />
      ) : (
        <div className="space-y-2">
          {OBJECTIVES.map((o) => {
            const item = data.find((p) => p.objective === o)
            if (!item) return null
            const state = today?.objectives.find((x) => x.objective === o)
            return <TrainingCard key={o} item={item} units={units} disabled={state?.disabled ?? false} />
          })}
        </div>
      )}
    </section>
  )
}

function TrainingCard({ item, units, disabled }: { item: ProgressionItem; units: Units; disabled: boolean }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const o = item.objective
  const label = OBJECTIVE_LABEL[o]

  const setTier = async (tier: number) => {
    setBusy(true)
    try {
      await api<ProgressionItem>(`/progression/${o}`, { method: "PUT", body: { tier } })
      await qc.invalidateQueries({ queryKey: keys.progression })
      toast(`${label} set to tier ${tier} from your next quest day`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (off: boolean) => {
    setBusy(true)
    try {
      await api(`/objectives/${o}/disabled`, { method: "PUT", body: { disabled: off } })
      await qc.invalidateQueries({ queryKey: keys.today })
      toast(off ? `${label} is off until you turn it back on` : `${label} is back in your quest`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={cn("panel p-4", disabled && "opacity-80")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-frost">{label}</p>
          <p className="text-sm text-haze">
            Tier <span className="num text-frost">{item.tier}</span> of {item.max_tier}:{" "}
            <span className="num text-frost">{stepText(item, o, units)}</span>
          </p>
          {item.next && (
            <p className="text-xs text-haze">
              Next: <span className="num">{stepText(item.next, o, units)}</span>
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={`Lower ${label} tier`}
            disabled={busy || item.tier <= 1}
            onClick={() => void setTier(item.tier - 1)}
          >
            <Minus />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label={`Raise ${label} tier`}
            disabled={busy || item.tier >= item.max_tier}
            onClick={() => void setTier(item.tier + 1)}
          >
            <Plus />
          </Button>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-frame/60 pt-3">
        <label className="flex min-h-11 items-center gap-3 text-sm text-frost">
          <Switch checked={!disabled} disabled={busy} onCheckedChange={(on) => void toggle(!on)} aria-label={`${label} in daily quest`} />
          {disabled ? "Off for now" : "In daily quest"}
        </label>
        <Retest item={item} units={units} onApply={setTier} />
      </div>
    </div>
  )
}

function Retest({ item, units, onApply }: { item: ProgressionItem; units: Units; onApply: (tier: number) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState("")
  const [result, setResult] = useState<AssessmentResult | null>(null)
  const [busy, setBusy] = useState(false)
  const o = item.objective
  const isRun = o === "run"
  const label = OBJECTIVE_LABEL[o]
  const n = Number(value)
  const valid = value.trim() !== "" && Number.isFinite(n) && n >= 0

  const submit = async () => {
    setBusy(true)
    try {
      const max_value = isRun ? toMetres(n, units) : Math.round(n)
      setResult(await api<AssessmentResult>("/assessments", { method: "POST", body: { objective: o, max_value } }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (!v) {
          setResult(null)
          setValue("")
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-11">
          Retest
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Retest {label.toLowerCase()}</DialogTitle>
          <DialogDescription>
            {isRun
              ? `How far can you run without stopping, in ${distanceUnit(units)}?`
              : `How many ${label.toLowerCase()} can you do in one go with good form?`}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="space-y-1 rounded-md border border-arc/50 bg-arc/5 p-3">
            <p className="text-frost">
              Suggested: tier <span className="num">{result.suggested_tier}</span>
            </p>
            <p className="text-sm text-haze">
              {stepText(result, o, units)}
              {result.suggested_tier === item.tier && ", the same as now"}
            </p>
          </div>
        ) : (
          <form
            id={`retest-${o}`}
            onSubmit={(e) => {
              e.preventDefault()
              if (valid) void submit()
            }}
          >
            <Input
              autoFocus
              type="number"
              inputMode={isRun ? "decimal" : "numeric"}
              step={isRun ? "0.1" : "1"}
              min={0}
              aria-label={isRun ? `Distance in ${distanceUnit(units)}` : "Reps"}
              placeholder={isRun ? distanceUnit(units) : "Reps"}
              className="num"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </form>
        )}
        <DialogFooter>
          {result ? (
            <Button
              disabled={busy || result.suggested_tier === item.tier}
              onClick={() => void onApply(result.suggested_tier).then(() => setOpen(false))}
            >
              Use tier {result.suggested_tier}
            </Button>
          ) : (
            <Button type="submit" form={`retest-${o}`} disabled={!valid || busy}>
              See suggestion
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/* ---------------- pauses ---------------- */

function Pauses() {
  const qc = useQueryClient()
  const { data, isPending } = usePauses()
  const today = localDate()
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [reason, setReason] = useState("")
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const valid = from >= today && to >= from

  const add = async () => {
    setBusy(true)
    try {
      await api<Pause>("/pauses", { method: "POST", body: { from, to, reason: reason.trim() || null } })
      await Promise.all([qc.invalidateQueries({ queryKey: keys.pauses }), qc.invalidateQueries({ queryKey: keys.today })])
      setAdding(false)
      setReason("")
      toast("Pause scheduled")
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    try {
      await api(`/pauses/${id}`, { method: "DELETE" })
      await Promise.all([qc.invalidateQueries({ queryKey: keys.pauses }), qc.invalidateQueries({ queryKey: keys.today })])
      toast("Pause removed")
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const range = (p: Pause) =>
    p.from === p.to
      ? formatDate(p.from, { day: "numeric", month: "short" })
      : `${formatDate(p.from, { day: "numeric", month: "short" })} to ${formatDate(p.to, { day: "numeric", month: "short" })}`
  const upcoming = (data ?? []).filter((p) => p.to >= today)

  return (
    <section>
      <SectionHeading
        action={
          !adding && (
            <Button variant="ghost" size="sm" className="h-11" onClick={() => setAdding(true)}>
              <Plus />
              Add pause
            </Button>
          )
        }
      >
        Pauses
      </SectionHeading>
      <p className="mb-3 px-1 text-sm text-haze">
        Ill or travelling? Paused days don't count for or against you, and your streak waits.
      </p>
      {adding && (
        <form
          className="panel mb-2 space-y-3 p-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) void add()
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            <Field label="From" htmlFor="p-from">
              <Input id="p-from" type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To" htmlFor="p-to">
              <Input id="p-to" type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          <Field label="Reason (optional)" htmlFor="p-reason">
            <Input id="p-reason" maxLength={80} placeholder="Flu, holiday" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" className="flex-1" disabled={!valid || busy}>
              Schedule pause
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {isPending ? (
        <Skeleton className="h-14 w-full" />
      ) : upcoming.length === 0 ? (
        !adding && <p className="panel px-4 py-3 text-sm text-haze">No pauses planned.</p>
      ) : (
        <ul className="panel divide-y divide-frame/60 px-4">
          {upcoming.map((p) => (
            <li key={p.id}>
              <Row title={<span className="num">{range(p)}</span>} description={p.reason ?? undefined}>
                <Button variant="ghost" size="icon" className="size-11 text-haze" aria-label={`Remove pause ${range(p)}`} onClick={() => void remove(p.id)}>
                  <Trash2 />
                </Button>
              </Row>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/* ---------------- passkeys & device links ---------------- */

function Passkeys() {
  const qc = useQueryClient()
  const { data, isPending } = usePasskeys()
  const [adding, setAdding] = useState(false)

  const add = async () => {
    setAdding(true)
    try {
      await addPasskey()
      await qc.invalidateQueries({ queryKey: keys.passkeys })
      toast("Passkey added")
    } catch (e) {
      if (!(e instanceof PasskeyCancelled)) toast.error(errorMessage(e))
    } finally {
      setAdding(false)
    }
  }

  return (
    <section>
      <SectionHeading>Passkeys</SectionHeading>
      <p className="mb-3 px-1 text-sm text-haze">
        Passkeys are the only way into your account. Keep at least two, on different devices.
      </p>
      {isPending ? (
        <Skeleton className="h-28 w-full" />
      ) : (
        <ul className="panel divide-y divide-frame/60 px-4">
          {(data ?? []).map((p) => (
            <PasskeyRow key={p.id} p={p} only={data?.length === 1} />
          ))}
        </ul>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button variant="outline" onClick={() => void add()} disabled={adding}>
          <KeyRound />
          Add on this device
        </Button>
        <DeviceLinkDialog />
      </div>
    </section>
  )
}

function PasskeyRow({ p, only }: { p: PasskeyInfo; only: boolean }) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(p.name)

  const rename = async () => {
    const trimmed = name.trim()
    if (!trimmed || trimmed === p.name) return setEditing(false)
    try {
      await api<PasskeyInfo>(`/passkeys/${p.id}`, { method: "PATCH", body: { name: trimmed } })
      await qc.invalidateQueries({ queryKey: keys.passkeys })
      setEditing(false)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const remove = async () => {
    try {
      await api(`/passkeys/${p.id}`, { method: "DELETE" })
      await qc.invalidateQueries({ queryKey: keys.passkeys })
      toast("Passkey removed")
    } catch (e) {
      if (e instanceof ApiError && e.code === "last_passkey") toast.error("You can't remove your only passkey.")
      else toast.error(errorMessage(e))
    }
  }

  if (editing)
    return (
      <li className="py-2.5">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void rename()
          }}
        >
          <Input autoFocus aria-label="Passkey name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" size="icon" className="size-11 shrink-0" aria-label="Save name">
            <Check />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 shrink-0"
            aria-label="Cancel"
            onClick={() => {
              setName(p.name)
              setEditing(false)
            }}
          >
            <X />
          </Button>
        </form>
      </li>
    )

  return (
    <li>
      <Row
        title={p.name}
        description={
          <>
            {p.last_used_at ? `Last used ${relativeTime(p.last_used_at)}` : `Added ${relativeTime(p.created_at)}`}
            {p.backed_up && ", synced"}
          </>
        }
      >
        <Button variant="ghost" size="icon" className="size-11 text-haze" aria-label={`Rename ${p.name}`} onClick={() => setEditing(true)}>
          <Pencil />
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="icon" className="size-11 text-haze" aria-label={`Remove ${p.name}`} disabled={only}>
              <Trash2 />
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove "{p.name}"?</AlertDialogTitle>
              <AlertDialogDescription>
                You won't be able to sign in with this passkey any more. Your other passkeys keep working.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => void remove()}>
                Remove passkey
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </Row>
    </li>
  )
}

function DeviceLinkDialog() {
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState<DeviceLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const now = useNow(1000, open && !!link)
  const left = link ? Math.max(0, Math.floor((new Date(link.expires_at).getTime() - now) / 1000)) : 0
  const expired = !!link && left === 0

  const create = async () => {
    setBusy(true)
    setCopied(false)
    try {
      setLink(await api<DeviceLink>("/device-links", { method: "POST" }))
    } catch (e) {
      toast.error(errorMessage(e))
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link.url)
      setCopied(true)
    } catch {
      toast.error("Couldn't copy. Select the link and copy it yourself.")
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (v) void create()
        else setLink(null)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <QrCode />
          Link a device
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a passkey on another device</DialogTitle>
          <DialogDescription>
            Scan this code with your phone's camera, or open the link on the other device. It works once and expires after 10 minutes.
          </DialogDescription>
        </DialogHeader>
        {busy || !link ? (
          <Skeleton className="mx-auto size-56" />
        ) : expired ? (
          <div className="space-y-3 py-6 text-center">
            <p className="text-frost">This link has expired.</p>
            <Button onClick={() => void create()}>Make a new link</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="mx-auto w-fit rounded-md bg-frost p-3">
              <QRCodeSVG value={link.url} size={208} bgColor="#D6ECFF" fgColor="#05070D" level="M" title="Device link QR code" />
            </div>
            <div className="flex gap-2">
              <Input readOnly value={link.url} aria-label="Device link" className="text-sm" onFocus={(e) => e.currentTarget.select()} />
              <Button variant="outline" size="icon" className="size-11 shrink-0" aria-label="Copy link" onClick={() => void copy()}>
                {copied ? <Check /> : <Copy />}
              </Button>
            </div>
            <p className="text-center text-sm text-haze">
              Expires in{" "}
              <span className="num text-frost">
                {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
              </span>
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

/* ---------------- sessions ---------------- */

function sessionName(s: SessionInfo) {
  if (s.browser && s.os) return `${s.browser} on ${s.os}`
  return s.browser ?? s.os ?? "Unknown device"
}

function Sessions() {
  const qc = useQueryClient()
  const { data, isPending } = useSessions()
  const revoke = async (s: SessionInfo) => {
    try {
      await api(`/sessions/${s.id}`, { method: "DELETE" })
      await qc.invalidateQueries({ queryKey: keys.sessions })
      toast(`Signed out ${sessionName(s)}`)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  return (
    <section>
      <SectionHeading>Signed-in devices</SectionHeading>
      {isPending ? (
        <Skeleton className="h-28 w-full" />
      ) : (
        <ul className="panel divide-y divide-frame/60 px-4">
          {[...(data ?? [])]
            .sort((a, b) => Number(b.current) - Number(a.current))
            .map((s) => (
              <li key={s.id}>
                <Row
                  title={sessionName(s)}
                  description={s.current ? "This device" : `Active ${relativeTime(s.last_seen_at)}`}
                >
                  {!s.current && (
                    <Button variant="ghost" size="sm" className="h-11 text-haze" onClick={() => void revoke(s)}>
                      Sign out
                    </Button>
                  )}
                </Row>
              </li>
            ))}
        </ul>
      )}
    </section>
  )
}

/* ---------------- account ---------------- */

function Account({ me }: { me: Me }) {
  const navigate = useNavigate()
  const [exporting, setExporting] = useState(false)
  const [confirm, setConfirm] = useState("")
  const [deleting, setDeleting] = useState(false)
  const word = "delete"

  const exportData = async () => {
    setExporting(true)
    try {
      const data = await api<unknown>("/account/export")
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `daily-quest-${localDate()}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setExporting(false)
    }
  }

  const signOut = async () => {
    await logout()
    void navigate({ to: "/welcome" })
  }

  const deleteAccount = async () => {
    setDeleting(true)
    try {
      await api("/account", { method: "DELETE" })
      await forgetUser()
      toast("Your account and all its data were deleted.")
      void navigate({ to: "/welcome" })
    } catch (e) {
      toast.error(errorMessage(e))
      setDeleting(false)
    }
  }

  return (
    <section>
      <SectionHeading>Account</SectionHeading>
      <div className="space-y-2">
        <ActionRow
          title="Export your data"
          description="Everything you've logged, as a JSON file."
          action={
            <Button variant="outline" onClick={() => void exportData()} disabled={exporting}>
              <Download />
              Export
            </Button>
          }
        />
        <ActionRow
          title="Sign out"
          description="Unsynced logs on this device are discarded."
          action={
            <Button variant="outline" onClick={() => void signOut()}>
              <LogOut />
              Sign out
            </Button>
          }
        />
        <ActionRow
          danger
          title="Delete account"
          description="Removes your account, history and passkeys for good."
          action={
            <AlertDialog onOpenChange={() => setConfirm("")}>
              <AlertDialogTrigger asChild>
                <Button variant="destructive">Delete</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete {me.display_name}'s account?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Your quests, records and passkeys are deleted right away and can't be recovered. Type "{word}" to confirm.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <Input
                  aria-label={`Type ${word} to confirm`}
                  autoCapitalize="off"
                  autoComplete="off"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep my account</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    disabled={confirm.trim().toLowerCase() !== word || deleting}
                    onClick={(e) => {
                      e.preventDefault()
                      void deleteAccount()
                    }}
                  >
                    Delete forever
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          }
        />
      </div>
    </section>
  )
}

function ActionRow({ title, description, action, danger }: { title: string; description: string; action: ReactNode; danger?: boolean }) {
  return (
    <div className={cn("panel flex items-center justify-between gap-3 px-4 py-3", danger && "border-ember/40")}>
      <div className="min-w-0">
        <p className={cn("font-medium", danger ? "text-ember" : "text-frost")}>{title}</p>
        <p className="text-sm text-haze">{description}</p>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  )
}
