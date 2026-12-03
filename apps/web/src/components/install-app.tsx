import { useState } from "react"
import { Download, Share, SquarePlus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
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

  return <InstallSteps />
}

function InstallSteps() {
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

const DISMISS_KEY = "dq-install-dismissed"
const SNOOZE_MS = 14 * 24 * 3600_000

function snoozed(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY))
    return at > 0 && Date.now() - at < SNOOZE_MS
  } catch {
    return false
  }
}

/**
 * Top-of-app nudge to install the PWA. The browser's own install bar is
 * suppressed (we keep its prompt for this button), so without this the app
 * only offers installing in onboarding and Settings. Dismissing hides it for two weeks.
 */
export function InstallBanner() {
  const install = useInstallPrompt()
  const [hidden, setHidden] = useState(() => isStandalone() || snoozed())
  const [help, setHelp] = useState(false)

  const touch = window.matchMedia?.("(pointer: coarse)").matches
  if (hidden || !(install.available || isIOS() || touch)) return null

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()))
    } catch {
      // private mode: hide for this visit only
    }
    setHidden(true)
  }

  const onInstall = async () => {
    if (!install.available) return setHelp(true)
    if (await install.prompt()) setHidden(true)
  }

  return (
    <>
      <aside
        aria-label="Install the app"
        className="mt-3 flex items-center gap-3 rounded-[3px] border border-arc/30 bg-arc/[0.06] py-2 pr-1 pl-3"
      >
        <Download className="size-4 shrink-0 text-arc drop-shadow-[0_0_6px_rgb(79_195_255/0.6)]" />
        <p className="min-w-0 flex-1 text-sm leading-snug text-frost">
          Install Daily Quest
          <span className="block text-xs text-haze">Full screen, offline, reminders.</span>
        </p>
        <Button size="sm" onClick={() => void onInstall()}>
          {install.available ? "Install" : "How"}
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Not now" onClick={dismiss} className="text-haze">
          <X />
        </Button>
      </aside>
      <Drawer open={help} onOpenChange={setHelp}>
        <DrawerContent className="pb-safe">
          <DrawerHeader>
            <DrawerTitle>Install Daily Quest</DrawerTitle>
            <DrawerDescription>Add it to your home screen to use it like an app.</DrawerDescription>
          </DrawerHeader>
          <div className="mx-auto w-full max-w-sm px-4 pb-6">
            <InstallSteps />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  )
}
