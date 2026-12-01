import { api } from "@/api/client"
import type { Ceremony } from "@/api/types"
import { getPasskey } from "./webauthn"

// Step-up ("confirm it's you") is requested by the API client when a
// sensitive endpoint answers 401 step_up_required. Browsers want a user
// gesture before showing the passkey prompt, so a dialog asks first.

export class StepUpCancelled extends Error {
  constructor() {
    super("Confirmation cancelled.")
    this.name = "StepUpCancelled"
  }
}

interface PendingStepUp {
  resolve: () => void
  reject: (e: unknown) => void
}

let current: PendingStepUp | null = null
let waiters: Promise<void> | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export const stepUpStore = {
  subscribe(l: () => void) {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  isOpen: () => current !== null,
}

export function requestStepUp(): Promise<void> {
  if (waiters) return waiters
  waiters = new Promise<void>((resolve, reject) => {
    current = { resolve, reject }
    emit()
  }).finally(() => {
    current = null
    waiters = null
    emit()
  })
  return waiters
}

export async function confirmStepUp() {
  const start = await api<Ceremony>("/auth/step-up/start", { method: "POST" })
  const credential = await getPasskey(start)
  await api("/auth/step-up/finish", {
    method: "POST",
    body: { challenge_id: start.challenge_id, credential },
  })
  current?.resolve()
}

export function cancelStepUp() {
  current?.reject(new StepUpCancelled())
}
