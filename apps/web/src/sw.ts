/// <reference lib="webworker" />
import { clientsClaim } from "workbox-core"
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching"
import { NavigationRoute, registerRoute } from "workbox-routing"

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: (string | { url: string; revision: string | null })[]
}

// App shell: everything Vite built, cached at install time.
precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()

// Client-side routes load the shell, offline too. The API is never cached here:
// the app keeps its own snapshot and outbox in IndexedDB.
registerRoute(new NavigationRoute(createHandlerBoundToURL("/index.html"), { denylist: [/^\/api\//] }))

// The page decides when to switch to a new version (see lib/app-update.ts).
self.addEventListener("message", (event) => {
  if ((event.data as { type?: string } | null)?.type === "SKIP_WAITING") void self.skipWaiting()
})
clientsClaim()

interface PushPayload {
  title: string
  body: string
  url?: string
  tag?: string
  badge_count?: number
}

type BadgingWorker = ServiceWorkerGlobalScope & {
  navigator: WorkerNavigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
}

self.addEventListener("push", (event) => {
  let data: PushPayload
  try {
    data = event.data?.json() as PushPayload
  } catch {
    data = { title: "Daily Quest", body: event.data?.text() ?? "" }
  }
  if (!data?.title) return

  const nav = (self as BadgingWorker).navigator
  const badge =
    typeof data.badge_count === "number"
      ? data.badge_count > 0
        ? nav.setAppBadge?.(data.badge_count)
        : nav.clearAppBadge?.()
      : undefined

  event.waitUntil(
    Promise.all([
      badge?.catch(() => {}),
      self.registration.showNotification(data.title, {
        body: data.body,
        tag: data.tag,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        data: { url: data.url ?? "/" },
      }),
    ]),
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const target = new URL((event.notification.data as { url?: string } | null)?.url ?? "/", self.location.origin)

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      const same = windows.find((c) => new URL(c.url).origin === target.origin)
      if (same) {
        await same.focus()
        if (new URL(same.url).pathname !== target.pathname) await same.navigate(target.href).catch(() => null)
        return
      }
      await self.clients.openWindow(target.href)
    })(),
  )
})
