import { useRouter, type ErrorComponentProps } from "@tanstack/react-router"
import { RotateCw } from "lucide-react"
import { errorMessage, NetworkError } from "@/api/client"
import { Button } from "@/components/ui/button"
import { SysTitle, SysWindow } from "./hud"

export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  const offline = error instanceof NetworkError
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 pt-safe pb-safe">
      <SysWindow className="p-5">
        <SysTitle>{offline ? "No signal" : "Error"}</SysTitle>
        <p className="mt-3 text-lg text-frost">
          {offline ? "Can't reach the server." : "This screen failed to load."}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {offline
            ? "Connect to the internet and retry. Logs you make offline are kept on this device."
            : errorMessage(error)}
        </p>
        <Button
          className="mt-5 w-full"
          onClick={() => {
            reset()
            void router.invalidate()
          }}
        >
          <RotateCw />
          Retry
        </Button>
      </SysWindow>
    </main>
  )
}
