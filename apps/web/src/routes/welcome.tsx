import { useEffect, useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { Fingerprint, KeyRound } from "lucide-react"
import { errorMessage } from "@/api/client"
import type { Me } from "@/api/types"
import { SysTitle, SysWindow } from "@/components/hud"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { login, register } from "@/lib/session"
import { conditionalMediationAvailable, PasskeyCancelled, webauthnSupported } from "@/lib/webauthn"

const QUEST = [
  ["Push-ups", "100"],
  ["Sit-ups", "100"],
  ["Squats", "100"],
  ["Run", "10 km"],
] as const

export function WelcomePage() {
  const navigate = useNavigate()
  const [mode, setMode] = useState<"choose" | "create">("choose")
  const [name, setName] = useState("")
  const [busy, setBusy] = useState<null | "create" | "login">(null)
  const [error, setError] = useState<string | null>(null)
  const conditional = useRef<AbortController | null>(null)
  const supported = webauthnSupported()

  const done = (me: Me) => void navigate({ to: me.onboarded ? "/" : "/onboarding" })

  // Passkey autofill: offer saved passkeys when the name field is focused.
  useEffect(() => {
    if (!supported) return
    let alive = true
    void conditionalMediationAvailable().then((ok) => {
      if (!ok || !alive) return
      const ctrl = new AbortController()
      conditional.current = ctrl
      login({ conditional: true, signal: ctrl.signal })
        .then((me) => alive && done(me))
        .catch(() => {})
    })
    return () => {
      alive = false
      conditional.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported])

  const run = async (kind: "create" | "login") => {
    conditional.current?.abort()
    setBusy(kind)
    setError(null)
    try {
      done(kind === "create" ? await register(name.trim()) : await login())
    } catch (e) {
      if (e instanceof PasskeyCancelled) {
        setError(kind === "create" ? "Passkey not created. Try again when you're ready." : "Sign-in cancelled.")
      } else {
        setError(errorMessage(e))
      }
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-5 pt-[calc(var(--safe-top)+2rem)] pb-[calc(var(--safe-bottom)+1.5rem)]">
      <div className="flex flex-1 flex-col justify-center">
        <SysWindow className="sys-open px-5 pt-5 pb-6">
          <SysTitle as="h1">Daily quest</SysTitle>
          <p className="mt-4 font-heading text-[1.65rem] leading-tight font-semibold text-frost">
            Four tasks. Every day. No exceptions.
          </p>
          <ul className="mt-5 divide-y divide-frame/70 border-y border-frame/70">
            {QUEST.map(([label, value]) => (
              <li key={label} className="flex items-baseline justify-between py-2.5">
                <span className="text-frost">{label}</span>
                <span className="num text-lg text-arc">{value}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-haze">
            You start where you are and the app builds you up to the full quest, one set at a time.
          </p>
        </SysWindow>
      </div>

      <div className="mt-8 space-y-3">
        {!supported && (
          <p className="text-sm text-ember">
            This browser doesn't support passkeys. Open the app in a recent Chrome, Safari, Edge or Firefox.
          </p>
        )}
        {mode === "create" ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) void run("create")
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="display-name">What should the app call you?</Label>
              <Input
                id="display-name"
                autoFocus
                autoComplete="username webauthn"
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Display name"
              />
              <p className="text-xs text-haze">
                Only you see this. Your passkey is your account: no email, no password.
              </p>
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={!name.trim() || !!busy || !supported}>
              <KeyRound />
              {busy === "create" ? "Waiting for passkey…" : "Create passkey"}
            </Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => setMode("choose")}>
              Back
            </Button>
          </form>
        ) : (
          <>
            <Button size="lg" className="w-full" onClick={() => setMode("create")} disabled={!supported}>
              Create account
            </Button>
            <Button
              size="lg"
              variant="outline"
              className="w-full"
              onClick={() => void run("login")}
              disabled={!!busy || !supported}
            >
              <Fingerprint />
              {busy === "login" ? "Waiting for passkey…" : "Sign in with passkey"}
            </Button>
          </>
        )}
        {error && (
          <p role="alert" className="text-center text-sm text-ember">
            {error}
          </p>
        )}
      </div>
    </main>
  )
}
