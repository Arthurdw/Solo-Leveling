import { useEffect, useRef, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { toast } from "sonner"
import { api } from "@/api/client"
import { useToday } from "@/api/queries"
import { keys, queryClient } from "@/api/query-client"
import type { QuestDay, SystemEvent, SystemEventKind } from "@/api/types"
import { Button } from "@/components/ui/button"
import { sfx, vibrate } from "@/lib/device"
import { celebrate, DecodeText } from "./fx"
import { SysTitle, SysWindow } from "./hud"

const FULL_SCREEN: SystemEventKind[] = ["level_up", "rank_up", "quest_complete"]

const HEADING: Record<SystemEventKind, string> = {
  level_up: "Level up",
  rank_up: "Rank up",
  quest_complete: "Quest complete",
  promotion: "Promotion",
  unlock: "Unlocked",
  achievement: "Achievement",
  penalty: "Penalty",
}

function markSeen(id: string) {
  void api(`/events/${id}/seen`, { method: "POST" }).catch(() => {})
  const drop = (d: QuestDay | undefined) => (d ? { ...d, events: d.events.filter((e) => e.id !== id) } : d)
  queryClient.setQueryData<QuestDay>(keys.today, drop)
}

/**
 * Shows the System notifications that arrive with the quest day: big moments
 * take over the screen, the rest are toasts. Each is marked seen once shown.
 */
export function SystemEvents() {
  const { data: day } = useToday()
  const handled = useRef(new Set<string>())
  const [queue, setQueue] = useState<SystemEvent[]>([])

  useEffect(() => {
    if (!day?.events.length) return
    const fresh = day.events.filter((e) => !handled.current.has(e.id))
    if (!fresh.length) return
    fresh.forEach((e) => handled.current.add(e.id))
    const big = fresh.filter((e) => FULL_SCREEN.includes(e.kind))
    for (const e of fresh) {
      if (FULL_SCREEN.includes(e.kind)) continue
      const show = e.kind === "penalty" ? toast.warning : toast
      show(e.title, { description: e.body, duration: 6000 })
      markSeen(e.id)
    }
    if (big.length) {
      setQueue((q) => [...q, ...big])
      // These change the player summary; refresh it.
      void queryClient.invalidateQueries({ queryKey: keys.me })
      void queryClient.invalidateQueries({ queryKey: keys.player })
    }
  }, [day?.events])

  const current = queue[0]
  const dismiss = () => {
    if (current) markSeen(current.id)
    setQueue((q) => q.slice(1))
  }

  return (
    <AnimatePresence>{current && <SystemMessage key={current.id} event={current} onClose={dismiss} />}</AnimatePresence>
  )
}

function SystemMessage({ event, onClose }: { event: SystemEvent; onClose: () => void }) {
  const reduce = useReducedMotion()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    vibrate([30, 60, 30, 60, 120])
    sfx.system()
    // Let the window finish opening, then light it up.
    const t = setTimeout(() => {
      const r = panel.current?.getBoundingClientRect()
      if (r) celebrate(r.left + r.width / 2, r.top + r.height * 0.4)
    }, 260)
    return () => clearTimeout(t)
  }, [])
  return (
    <motion.div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`evt-${event.id}`}
      className="fixed inset-0 z-50 grid place-items-center bg-void/85 px-6 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
    >
      <motion.div
        ref={panel}
        className="w-full max-w-sm"
        initial={reduce ? false : { scaleY: 0.02, opacity: 0 }}
        animate={{ scaleY: 1, opacity: 1 }}
        exit={reduce ? undefined : { scaleY: 0.02, opacity: 0 }}
        transition={{ duration: 0.38, ease: [0.2, 0.8, 0.2, 1] }}
        onClick={(e) => e.stopPropagation()}
      >
        <SysWindow className="px-6 py-7 text-center">
          <SysTitle className="justify-center">{HEADING[event.kind]}</SysTitle>
          <p id={`evt-${event.id}`} className="mt-5 font-heading text-3xl font-bold text-balance text-frost glow-text">
            <DecodeText text={event.title} duration={reduce ? 0 : 650} />
          </p>
          {event.body && (
            <motion.p
              className="mt-3 text-sm text-haze"
              initial={reduce ? false : { opacity: 0, filter: "blur(4px)" }}
              animate={{ opacity: 1, filter: "blur(0px)" }}
              transition={{ delay: 0.55, duration: 0.4 }}
            >
              {event.body}
            </motion.p>
          )}
          <Button className="mt-7 w-full" onClick={onClose} autoFocus>
            Continue
          </Button>
        </SysWindow>
      </motion.div>
    </motion.div>
  )
}
