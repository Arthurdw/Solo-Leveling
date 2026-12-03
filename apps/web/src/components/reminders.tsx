import { useEffect, useState } from "react"
import { BellOff, BellRing } from "lucide-react"
import { toast } from "sonner"
import { api, errorMessage } from "@/api/client"
import { useReminders } from "@/api/queries"
import { keys, queryClient } from "@/api/query-client"
import type { Reminder, ReminderKind } from "@/api/types"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { isIOS } from "@/lib/device"
import { disablePush, enablePush, pushState, type PushState } from "@/lib/push"

const REMINDER_LABEL: Record<ReminderKind, { title: string; description: string }> = {
  morning: { title: "Morning quest", description: "Today's quest has arrived." },
  evening: { title: "Evening warning", description: "Only if the quest isn't done." },
  final: { title: "Final warning", description: "Shortly before the reset, if still not done." },
  summary: { title: "Day summary", description: "Result, XP and promotions at the reset." },
}

const ORDER: ReminderKind[] = ["morning", "evening", "final", "summary"]

function usePushState() {
  const [state, setState] = useState<PushState | null>(null)
  useEffect(() => {
    void pushState().then(setState).catch(() => setState("unsupported"))
  }, [])
  return [state, setState] as const
}

/** Turn push notifications on or off. Enabling must happen inside the click. */
export function PushControl({ compact = false }: { compact?: boolean }) {
  const [state, setState] = usePushState()
  const [busy, setBusy] = useState(false)

  const toggle = async () => {
    setBusy(true)
    try {
      const next = state === "on" ? await disablePush() : await enablePush()
      setState(next)
      if (next === "denied") toast.error("Notifications are blocked. Allow them in your browser's site settings.")
    } catch (e) {
      toast.error("Couldn't turn on notifications", { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  if (state === null) return <Skeleton className="h-11 w-full" />
  if (state === "unsupported")
    return <p className="text-sm text-haze">This browser can't receive notifications.</p>
  if (state === "needs-install")
    return (
      <p className="text-sm text-haze">
        {isIOS()
          ? "On iPhone, notifications only work in the installed app. Add Daily Quest to your Home Screen, open it from there, then turn them on."
          : "Install the app to receive notifications."}
      </p>
    )
  if (state === "denied")
    return (
      <p className="text-sm text-ember">
        Notifications are blocked for this site. Allow them in your browser's settings, then come back.
      </p>
    )

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant={state === "on" ? "outline" : "default"}
        className={compact ? undefined : "w-full"}
        onClick={toggle}
        disabled={busy}
      >
        {state === "on" ? <BellOff /> : <BellRing />}
        {state === "on" ? "Turn off notifications" : "Turn on notifications"}
      </Button>
      {state === "on" && compact && (
        <Button
          variant="ghost"
          onClick={() =>
            api("/push/test", { method: "POST" })
              .then(() => toast.success("Test notification sent"))
              .catch((e: unknown) => toast.error(errorMessage(e)))
          }
        >
          Send a test
        </Button>
      )}
    </div>
  )
}

const ASKED_KEY = "dq-push-asked"
const ASK_AGAIN_MS = 7 * 24 * 60 * 60 * 1000

function askedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(ASKED_KEY))
    return at > 0 && Date.now() - at < ASK_AGAIN_MS
  } catch {
    return false
  }
}

function markAsked() {
  try {
    localStorage.setItem(ASKED_KEY, String(Date.now()))
  } catch {
    // private mode
  }
}

/**
 * After sign-up or sign-in: if this device could get notifications but
 * doesn't yet, ask once. "Not now" waits a week before asking again.
 */
export function NotifyPrompt() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (askedRecently()) return
    let cancelled = false
    // Let the page settle, and wait out any System window that's showing.
    const t = setInterval(() => {
      if (document.querySelector('[aria-modal="true"]')) return
      clearInterval(t)
      void pushState()
        .then((s) => !cancelled && s === "off" && setOpen(true))
        .catch(() => {})
    }, 1500)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [])

  const enable = async () => {
    markAsked()
    try {
      const s = await enablePush()
      if (s === "on") toast.success("Notifications on. Set the times in Settings.")
      else if (s === "denied") toast.error("Notifications are blocked. Allow them in your browser's site settings.")
    } catch (e) {
      toast.error("Couldn't turn on notifications", { description: errorMessage(e) })
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && (markAsked(), setOpen(false))}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <BellRing className="size-5 text-arc" />
            Turn on reminders?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Get a nudge when the day's quest arrives and a warning before the reset if it isn't done. You choose the
            times in Settings.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <AlertDialogAction onClick={() => void enable()}>Turn on</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Edit reminder times. Saves each change immediately. */
export function RemindersEditor() {
  const { data, isPending, error } = useReminders()

  const save = async (next: Reminder[]) => {
    const prev = queryClient.getQueryData<Reminder[]>(keys.reminders)
    queryClient.setQueryData(keys.reminders, next)
    try {
      const saved = await api<Reminder[]>("/reminders", { method: "PUT", body: next })
      queryClient.setQueryData(keys.reminders, saved)
    } catch (e) {
      queryClient.setQueryData(keys.reminders, prev)
      toast.error("Reminder not saved", { description: errorMessage(e) })
    }
  }

  if (isPending)
    return (
      <div className="space-y-2">
        {ORDER.map((k) => (
          <Skeleton key={k} className="h-14 w-full" />
        ))}
      </div>
    )
  if (error) return <p className="text-sm text-ember">{errorMessage(error)}</p>

  const sorted = ORDER.map((k) => data.find((r) => r.kind === k)).filter((r): r is Reminder => !!r)

  return (
    <ul className="divide-y divide-frame/70">
      {sorted.map((r) => {
        const update = (patch: Partial<Reminder>) =>
          void save(data.map((x) => (x.kind === r.kind ? { ...x, ...patch } : x)))
        const id = `reminder-${r.kind}`
        return (
          <li key={r.kind} className="flex min-h-16 items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <label htmlFor={id} className="block text-frost">
                {REMINDER_LABEL[r.kind].title}
              </label>
              <p className="text-sm text-haze">{REMINDER_LABEL[r.kind].description}</p>
            </div>
            <Input
              type="time"
              aria-label={`${REMINDER_LABEL[r.kind].title} time`}
              className="num w-36 shrink-0"
              value={r.local_time}
              disabled={!r.enabled}
              onChange={(e) => e.target.value && update({ local_time: e.target.value })}
            />
            <Switch id={id} checked={r.enabled} onCheckedChange={(enabled) => update({ enabled })} />
          </li>
        )
      })}
    </ul>
  )
}
