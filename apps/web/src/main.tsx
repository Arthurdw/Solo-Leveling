import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "@tanstack/react-router"
import { toast } from "sonner"
import { setAuthHooks } from "@/api/client"
import { queryClient } from "@/api/query-client"
import { startAppUpdates } from "@/lib/app-update"
import { captureInstallPrompt, fixIOSAppViewport } from "@/lib/device"
import { startOutbox } from "@/lib/outbox"
import { forgetUser } from "@/lib/session"
import { requestStepUp } from "@/lib/stepup"
import { router } from "@/router"
import "./index.css"

setAuthHooks({
  onSignedOut: (code) => {
    // Keep unsent logs: they belong to this user and sync after signing in again.
    void forgetUser({ keepOutbox: true }).then(() => {
      if (code === "session_revoked") toast.message("This device was signed out.")
      else if (code === "session_expired") toast.message("Your session expired. Sign in again.")
      void router.navigate({ to: "/welcome" })
    })
  },
  stepUp: requestStepUp,
})

captureInstallPrompt()
fixIOSAppViewport()
startOutbox()

const updates = startAppUpdates()
router.subscribe("onResolved", ({ pathChanged }) => {
  if (pathChanged) updates.onNavigate()
})

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
