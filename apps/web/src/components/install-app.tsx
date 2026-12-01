import { Download, Share, SquarePlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { isIOS, isStandalone, useInstallPrompt } from "@/lib/device"

/** Install help: the native prompt where there is one, instructions on iOS. */
export function InstallApp() {
  const install = useInstallPrompt()

  if (isStandalone()) return <p className="text-sm text-haze">Installed. You're using the app.</p>

  if (install.available)
    return (
      <Button className="w-full" onClick={() => void install.prompt()}>
        <Download />
        Install Daily Quest
      </Button>
    )

  if (isIOS())
    return (
      <ol className="space-y-2 text-sm text-frost">
        <li className="flex items-center gap-2">
          <Share className="size-4 text-arc" />
          Tap Share in Safari's toolbar.
        </li>
        <li className="flex items-center gap-2">
          <SquarePlus className="size-4 text-arc" />
          Choose “Add to Home Screen”, then Add.
        </li>
        <li className="text-haze">Open Daily Quest from your Home Screen from now on.</li>
      </ol>
    )

  return (
    <p className="text-sm text-haze">
      Use your browser's menu and choose “Install app” or “Add to Home screen”.
    </p>
  )
}
