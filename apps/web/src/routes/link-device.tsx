import { useState } from "react"
import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { Fingerprint } from "lucide-react"
import { ApiError, errorMessage } from "@/api/client"
import { useDeviceLinkInfo } from "@/api/queries"
import { SysTitle, SysWindow } from "@/components/hud"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { clock } from "@/lib/format"
import { useNow } from "@/lib/device"
import { redeemDeviceLink } from "@/lib/session"
import { PasskeyCancelled, webauthnSupported } from "@/lib/webauthn"

export function LinkDevicePage() {
  const { code } = useParams({ from: "/link/$code" })
  const navigate = useNavigate()
  const info = useDeviceLinkInfo(code)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = useNow(1000, !!info.data)

  const expiresIn = info.data ? (new Date(info.data.expires_at).getTime() - now) / 1000 : 0
  const expired = !!info.data && expiresIn <= 0
  const invalid =
    expired || (info.error instanceof ApiError && (info.error.status === 404 || info.error.code === "link_invalid"))

  const add = async () => {
    setBusy(true)
    setError(null)
    try {
      const me = await redeemDeviceLink(code)
      void navigate({ to: me.onboarded ? "/" : "/onboarding", replace: true })
    } catch (e) {
      if (e instanceof PasskeyCancelled) setError("Passkey not created. Try again when you're ready.")
      else if (e instanceof ApiError && e.code === "link_invalid")
        setError("This link expired or was already used. Make a new one on your other device.")
      else setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 pt-safe pb-safe">
      <SysWindow className="sys-open p-5">
        <SysTitle as="h1">Add this device</SysTitle>
        {info.isPending ? (
          <div className="mt-4 space-y-2">
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-4 w-full" />
          </div>
        ) : invalid ? (
          <>
            <p className="mt-4 text-lg text-frost">This link no longer works.</p>
            <p className="mt-1 text-sm text-haze">
              Links are valid for 10 minutes and work once. On your signed-in device, go to Settings and
              choose “Add a device” to get a new one.
            </p>
            <Link to="/welcome" className={buttonVariants({ variant: "outline", className: "mt-5 w-full" })}>
              Go to sign in
            </Link>
          </>
        ) : info.error ? (
          <p className="mt-4 text-sm text-ember">{errorMessage(info.error)}</p>
        ) : (
          <>
            <p className="mt-4 text-lg text-frost">
              Create a passkey on this device for <span className="font-semibold">{info.data.display_name}</span>.
            </p>
            <p className="mt-1 text-sm text-haze">
              You'll sign in here with this device's fingerprint, face or PIN. Your other devices stay signed in.
            </p>
            <p className="mt-4 text-sm text-haze">
              Link expires in <span className="num text-frost">{clock(expiresIn)}</span>
            </p>
            {!webauthnSupported() && (
              <p className="mt-3 text-sm text-ember">This browser doesn't support passkeys.</p>
            )}
            <Button size="lg" className="mt-5 w-full" onClick={add} disabled={busy || !webauthnSupported()}>
              <Fingerprint />
              {busy ? "Waiting for passkey…" : "Create passkey"}
            </Button>
            {error && (
              <p role="alert" className="mt-3 text-sm text-ember">
                {error}
              </p>
            )}
          </>
        )}
      </SysWindow>
    </main>
  )
}
