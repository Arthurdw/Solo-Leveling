import { api } from "@/api/client"
import { b64urlToBytes } from "./webauthn"

export type PushState = "unsupported" | "needs-install" | "denied" | "off" | "on"

export function pushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null
  const existing = await navigator.serviceWorker.getRegistration()
  if (!existing) return null
  return navigator.serviceWorker.ready
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) {
    // iOS only exposes Push inside the installed app.
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    return ios ? "needs-install" : "unsupported"
  }
  if (Notification.permission === "denied") return "denied"
  const reg = await registration()
  const sub = await reg?.pushManager.getSubscription()
  return sub && Notification.permission === "granted" ? "on" : "off"
}

/** Must be called from a user gesture (iOS requirement). */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return pushState()
  const permission = await Notification.requestPermission()
  if (permission !== "granted") return permission === "denied" ? "denied" : "off"
  const reg = await registration()
  if (!reg) throw new Error("The app isn't installed as a service worker yet. Reload and try again.")
  const { key } = await api<{ key: string }>("/push/vapid-key")
  let sub = await reg.pushManager.getSubscription()
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64urlToBytes(key),
    })
  }
  const json = sub.toJSON()
  await api("/push/subscriptions", {
    method: "POST",
    body: { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } },
  })
  return "on"
}

export async function disablePush(): Promise<PushState> {
  const reg = await registration()
  const sub = await reg?.pushManager.getSubscription()
  if (sub) {
    await api("/push/unsubscribe", { method: "POST", body: { endpoint: sub.endpoint } }).catch(() => {})
    await sub.unsubscribe().catch(() => false)
  }
  return pushState()
}
