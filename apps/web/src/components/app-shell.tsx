import { useEffect, useState, useSyncExternalStore } from "react"
import { Link, Outlet, useRouterState } from "@tanstack/react-router"
import { BarChart3, CloudOff, Crosshair, Settings, Trophy, UserRound } from "lucide-react"
import { pendingStore } from "@/lib/outbox"
import { cn } from "@/lib/utils"
import { InstallBanner } from "./install-app"
import { NotifyPrompt } from "./reminders"
import { SystemEvents } from "./system-events"

const TABS = [
  { to: "/", label: "Quest", icon: Crosshair },
  { to: "/progress", label: "Progress", icon: BarChart3 },
  { to: "/leaderboard", label: "Ranks", icon: Trophy },
  { to: "/status", label: "Status", icon: UserRound },
  { to: "/settings", label: "Settings", icon: Settings },
] as const

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener("online", on)
    window.addEventListener("offline", off)
    return () => {
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
    }
  }, [])
  return online
}

function SyncBanner() {
  const online = useOnline()
  const pending = useSyncExternalStore(pendingStore.subscribe, pendingStore.get)
  if (online && pending === 0) return null
  return (
    <div
      role="status"
      className="sticky top-0 z-30 flex items-center justify-center gap-2 border-b border-frame bg-abyss/95 px-4 pt-[calc(var(--safe-top)+6px)] pb-1.5 text-xs text-haze"
    >
      <CloudOff className="size-3.5" />
      {online
        ? `Syncing ${pending} ${pending === 1 ? "log" : "logs"}…`
        : pending > 0
          ? `Offline. ${pending} ${pending === 1 ? "log" : "logs"} saved on this device.`
          : "Offline. Logs are saved on this device."}
    </div>
  )
}

export function AppShell() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  return (
    <div className="app-frame min-h-dvh lg:pl-60">
      <SideRail />
      {/* The page scrolls in here, not on the document, in the iPhone app (see index.css). */}
      <div id="app-scroll" data-scroll-restoration-id="app" className="app-scroll">
        <div className="mx-auto max-w-md sm:max-w-2xl lg:max-w-5xl lg:px-6">
          <SyncBanner />
          <main key={path} className="page-in px-4 pt-safe max-lg:pb-tabbar lg:pt-6 lg:pb-16">
            <InstallBanner />
            <Outlet />
          </main>
        </div>
      </div>
      <SystemEvents />
      <NotifyPrompt />
      <nav
        aria-label="Main"
        className="tabbar fixed inset-x-0 bottom-0 z-40 border-t border-frame bg-void/95 pb-safe backdrop-blur lg:hidden"
      >
        <ul className="mx-auto grid h-(--tabbar-h) max-w-md grid-cols-5">
          {TABS.map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <Link
                to={to}
                activeOptions={{ exact: to === "/" }}
                className="group flex h-full flex-col items-center justify-center gap-1 text-[0.7rem] font-medium text-haze transition-colors outline-none focus-visible:text-frost data-[status=active]:text-arc"
              >
                {({ isActive }) => (
                  <>
                    <Icon className={cn("size-5", isActive && "drop-shadow-[0_0_6px_rgb(79_195_255/0.7)]")} />
                    {label}
                  </>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  )
}

/** Desktop navigation: a fixed rail on the left. */
function SideRail() {
  return (
    <nav
      aria-label="Main"
      className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-frame bg-void/80 px-3 py-6 backdrop-blur lg:flex"
    >
      <Link to="/" className="mb-8 px-3 outline-none">
        <span className="sys-title glow-text">
          <span className="text-arc/60">[ </span>Daily Quest<span className="text-arc/60"> ]</span>
        </span>
      </Link>
      <ul className="space-y-1">
        {TABS.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link
              to={to}
              activeOptions={{ exact: to === "/" }}
              className="group relative flex items-center gap-3 rounded-[3px] px-3 py-2.5 text-sm font-medium text-haze transition-colors outline-none hover:bg-arc/5 hover:text-frost focus-visible:ring-1 focus-visible:ring-arc data-[status=active]:bg-arc/10 data-[status=active]:text-glow"
            >
              {({ isActive }) => (
                <>
                  <span
                    aria-hidden
                    className={cn(
                      "absolute inset-y-2 left-0 w-px bg-glow shadow-[0_0_8px_rgb(139_233_255/0.9)] transition-opacity",
                      isActive ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <Icon className={cn("size-[1.125rem]", isActive && "drop-shadow-[0_0_6px_rgb(79_195_255/0.7)]")} />
                  {label}
                </>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
