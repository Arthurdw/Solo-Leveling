import { useState, useSyncExternalStore } from "react"
import { Fingerprint } from "lucide-react"
import { errorMessage } from "@/api/client"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cancelStepUp, confirmStepUp, stepUpStore } from "@/lib/stepup"
import { PasskeyCancelled } from "@/lib/webauthn"

export function StepUpDialog() {
  const open = useSyncExternalStore(stepUpStore.subscribe, stepUpStore.isOpen)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await confirmStepUp()
    } catch (e) {
      setError(e instanceof PasskeyCancelled ? "The passkey prompt was closed. Try again." : errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setError(null)
          cancelStepUp()
        }
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Confirm it's you</DialogTitle>
          <DialogDescription>
            This change needs a fresh passkey check. Use your fingerprint, face or device PIN.
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-ember">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={() => cancelStepUp()} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={confirm} disabled={busy}>
            <Fingerprint />
            {busy ? "Waiting for passkey…" : "Confirm with passkey"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
