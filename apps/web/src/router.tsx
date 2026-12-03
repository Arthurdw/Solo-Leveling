import type { QueryClient } from "@tanstack/react-query"
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from "@tanstack/react-router"
import { ApiError } from "@/api/client"
import { meQuery } from "@/api/queries"
import { queryClient } from "@/api/query-client"
import type { Me } from "@/api/types"
import { AppShell } from "@/components/app-shell"
import { AmbientField, FxLayer } from "@/components/fx"
import { RouteError } from "@/components/route-error"
import { StepUpDialog } from "@/components/step-up-dialog"
import { Toaster } from "@/components/ui/sonner"
import { QuestPage } from "@/routes/quest"

interface RouterContext {
  queryClient: QueryClient
}

/** The signed-in user, or null when there is no session. */
async function currentUser(qc: QueryClient): Promise<Me | null> {
  try {
    return await qc.ensureQueryData(meQuery)
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null
    throw e
  }
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => (
    <>
      <AmbientField />
      <Outlet />
      <FxLayer />
      <StepUpDialog />
      {/* Sonner uses `mobileOffset` below 600px wide; both must clear the status bar. */}
      <Toaster
        position="top-center"
        offset={{ top: "calc(env(safe-area-inset-top) + 12px)" }}
        mobileOffset={{ top: "calc(env(safe-area-inset-top) + 8px)" }}
      />
    </>
  ),
  errorComponent: RouteError,
})

const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/welcome",
  beforeLoad: async ({ context }) => {
    const me = await currentUser(context.queryClient).catch(() => null)
    if (me) throw redirect({ to: me.onboarded ? "/" : "/onboarding" })
  },
  component: lazyRouteComponent(() => import("@/routes/welcome"), "WelcomePage"),
})

const linkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/link/$code",
  component: lazyRouteComponent(() => import("@/routes/link-device"), "LinkDevicePage"),
})

const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/onboarding",
  beforeLoad: async ({ context }) => {
    const me = await currentUser(context.queryClient)
    if (!me) throw redirect({ to: "/welcome" })
    if (me.onboarded) throw redirect({ to: "/" })
    return { me }
  },
  component: lazyRouteComponent(() => import("@/routes/onboarding"), "OnboardingPage"),
})

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ context }) => {
    const me = await currentUser(context.queryClient)
    if (!me) throw redirect({ to: "/welcome" })
    if (!me.onboarded) throw redirect({ to: "/onboarding" })
    return { me }
  },
  component: AppShell,
})

const questRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: QuestPage,
})

const progressRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/progress",
  component: lazyRouteComponent(() => import("@/routes/progress"), "ProgressPage"),
})

const statusRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/status",
  component: lazyRouteComponent(() => import("@/routes/status"), "StatusPage"),
})

const leaderboardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/leaderboard",
  validateSearch: (s: Record<string, unknown>): { page?: number; q?: string } => {
    const page = Number(s.page)
    const q = typeof s.q === "string" ? s.q.slice(0, 40) : typeof s.q === "number" ? String(s.q) : ""
    return {
      page: Number.isInteger(page) && page > 1 ? page : undefined,
      q: q.trim() ? q : undefined,
    }
  },
  component: lazyRouteComponent(() => import("@/routes/leaderboard"), "LeaderboardPage"),
})

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  component: lazyRouteComponent(() => import("@/routes/settings"), "SettingsPage"),
})

// Shared profiles are public: no session needed, outside the app shell.
const publicProfileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/u/$slug",
  component: lazyRouteComponent(() => import("@/routes/public-profile"), "PublicProfilePage"),
})

const routeTree = rootRoute.addChildren([
  welcomeRoute,
  linkRoute,
  publicProfileRoute,
  onboardingRoute,
  appRoute.addChildren([questRoute, progressRoute, leaderboardRoute, statusRoute, settingsRoute]),
])

export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  scrollRestoration: true,
  scrollToTopSelectors: ["#app-scroll"],
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
