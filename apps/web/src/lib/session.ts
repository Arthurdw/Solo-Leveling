import { api } from "@/api/client"
import { keys, queryClient } from "@/api/query-client"
import type { Ceremony, Me, PasskeyInfo } from "@/api/types"
import { clearLocalData, db, saveSnapshot } from "./db"
import { createPasskey, defaultPasskeyName, getPasskey } from "./webauthn"

function signedIn(me: Me) {
  queryClient.setQueryData(keys.me, me)
  void saveSnapshot("me", me)
  return me
}

export async function register(displayName: string): Promise<Me> {
  const start = await api<Ceremony>("/auth/register/start", {
    method: "POST",
    body: { display_name: displayName },
  })
  const credential = await createPasskey(start)
  const me = await api<Me>("/auth/register/finish", {
    method: "POST",
    body: { challenge_id: start.challenge_id, credential, passkey_name: defaultPasskeyName() },
  })
  return signedIn(me)
}

export async function login(opts: { conditional?: boolean; signal?: AbortSignal } = {}): Promise<Me> {
  const start = await api<Ceremony>("/auth/login/start", {
    method: "POST",
    query: opts.conditional ? { conditional: true } : undefined,
    signal: opts.signal,
  })
  const credential = await getPasskey(start, opts)
  const me = await api<Me>("/auth/login/finish", {
    method: "POST",
    body: { challenge_id: start.challenge_id, credential },
  })
  return signedIn(me)
}

export async function addPasskey(): Promise<PasskeyInfo> {
  const start = await api<Ceremony>("/passkeys/add/start", { method: "POST" })
  const credential = await createPasskey(start)
  return api<PasskeyInfo>("/passkeys/add/finish", {
    method: "POST",
    body: { challenge_id: start.challenge_id, credential, passkey_name: defaultPasskeyName() },
  })
}

export async function redeemDeviceLink(code: string): Promise<Me> {
  const start = await api<Ceremony>(`/device-links/${code}/start`, { method: "POST" })
  const credential = await createPasskey(start)
  const me = await api<Me>(`/device-links/${code}/finish`, {
    method: "POST",
    body: { challenge_id: start.challenge_id, credential, passkey_name: defaultPasskeyName() },
  })
  return signedIn(me)
}

/** Forget everything cached for the signed-in user. */
export async function forgetUser({ keepOutbox = false } = {}) {
  queryClient.clear()
  if (keepOutbox) {
    await db.snapshots.clear().catch(() => {})
  } else {
    await clearLocalData()
  }
  const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> }
  nav.clearAppBadge?.().catch(() => {})
}

export async function logout() {
  await api("/auth/logout", { method: "POST" }).catch(() => {})
  await forgetUser()
}
