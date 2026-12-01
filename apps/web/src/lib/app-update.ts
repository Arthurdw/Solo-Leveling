import { useEffect } from "react"
import { toast } from "sonner"
import { registerSW } from "virtual:pwa-register"

/**
 * Keeps the installed app in step with the deployed one.
 *
 * The browser only looks for a new service worker on navigations, which an
 * installed PWA left open rarely does. So we check on foreground, on
 * reconnect and every half hour, and swap in the new version at the first
 * safe moment: right after launch, when the app goes to the background, or on
 * the next screen change. Never in the middle of a running hold or timed set.
 */
const CHECK_EVERY = 30 * 60_000
const LAUNCH_WINDOW = 10_000

let ready = false
let busy = 0
let apply: (() => void) | null = null

export function startAppUpdates(): { onNavigate: () => void } {
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      ready = true
      // Freshly opened, or not on screen: nobody is mid-task, swap now.
      if (performance.now() < LAUNCH_WINDOW || document.visibilityState === "hidden") return tryApply()
      toast("Update downloaded", {
        description: "It applies on your next screen change.",
        action: { label: "Update now", onClick: () => tryApply(true) },
      })
    },
    onRegisteredSW(_url, reg) {
      if (!reg) return
      const check = () => {
        if (!navigator.onLine || reg.installing) return
        void reg.update().catch(() => {})
      }
      setInterval(check, CHECK_EVERY)
      window.addEventListener("online", check)
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") check()
        else tryApply()
      })
    },
  })
  apply = () => void updateSW(true)
  return { onNavigate: () => tryApply() }
}

function tryApply(force = false) {
  if (!ready || !apply) return
  if (busy > 0 && !force) return
  ready = false
  apply()
}

/** Hold off app updates while a live timer is running (its state lives only in memory). */
export function useHoldUpdates(active: boolean) {
  useEffect(() => {
    if (!active) return
    busy++
    return () => {
      busy--
    }
  }, [active])
}
