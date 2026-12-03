import { useEffect, useRef, useState } from "react"

/** Re-render every `ms` while `active`. Returns Date.now(). */
export function useNow(ms = 1000, active = true): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    // Catch up straight away when a timer resumes; the clock is the external system here.
    // oxlint-disable-next-line react/set-state-in-effect
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms, active])
  return now
}

/** Keep the screen on while `active` (re-acquired when the page is shown again). */
export function useWakeLock(active: boolean) {
  const lock = useRef<WakeLockSentinel | null>(null)
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return
    let cancelled = false
    const acquire = async () => {
      try {
        const sentinel = await navigator.wakeLock.request("screen")
        if (cancelled) void sentinel.release()
        else lock.current = sentinel
      } catch {
        // Denied (battery saver, not visible). The timer still works.
      }
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") void acquire()
    }
    void acquire()
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      cancelled = true
      document.removeEventListener("visibilitychange", onVisible)
      void lock.current?.release().catch(() => {})
      lock.current = null
    }
  }, [active])
}

export function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    // unsupported
  }
}

let audio: AudioContext | null = null

const MUTE_KEY = "dq-sound-off"

export function soundOn(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) !== "1"
  } catch {
    return true
  }
}

export function setSoundOn(on: boolean) {
  try {
    if (on) localStorage.removeItem(MUTE_KEY)
    else localStorage.setItem(MUTE_KEY, "1")
  } catch {
    // private mode
  }
}

function ctx(): AudioContext | null {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return null
  audio ??= new Ctx()
  if (audio.state === "suspended") void audio.resume()
  return audio
}

/** Short sine beep. Needs a prior user gesture on iOS. */
export function beep(freq = 880, ms = 140, gain = 0.15) {
  if (!soundOn()) return
  try {
    const audio = ctx()
    if (!audio) return
    const osc = audio.createOscillator()
    const g = audio.createGain()
    osc.frequency.value = freq
    g.gain.value = gain
    osc.connect(g).connect(audio.destination)
    const t = audio.currentTime
    g.gain.setValueAtTime(gain, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000)
    osc.start(t)
    osc.stop(t + ms / 1000 + 0.02)
  } catch {
    // no audio
  }
}

/**
 * A struck bell: inharmonic partials with a fast attack and a long ring-out,
 * so the end of a hold is heard across the room.
 */
export function bell(freq = 880, gain = 0.3) {
  if (!soundOn()) return
  try {
    const audio = ctx()
    if (!audio) return
    const t = audio.currentTime
    const out = audio.createGain()
    out.gain.value = gain
    out.connect(audio.destination)
    // Partial ratios and decay times of a small handbell.
    const partials: [number, number, number][] = [
      [1, 1, 2.6],
      [2.01, 0.6, 1.8],
      [2.76, 0.45, 1.4],
      [4.07, 0.3, 0.9],
      [5.43, 0.18, 0.6],
      [0.5, 0.25, 2.2],
    ]
    for (const [ratio, level, decay] of partials) {
      const osc = audio.createOscillator()
      const g = audio.createGain()
      osc.frequency.value = freq * ratio
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(level, t + 0.006)
      g.gain.exponentialRampToValueAtTime(0.0001, t + decay)
      osc.connect(g).connect(out)
      osc.start(t)
      osc.stop(t + decay + 0.05)
    }
  } catch {
    // no audio
  }
}

/** Unlock audio inside a user gesture so later beeps work on iOS. */
export function primeAudio() {
  try {
    const audio = ctx()
    if (!audio) return
    const osc = audio.createOscillator()
    const g = audio.createGain()
    g.gain.value = 0.0001
    osc.connect(g).connect(audio.destination)
    osc.start()
    osc.stop(audio.currentTime + 0.01)
  } catch {
    // no audio
  }
}

export function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

/**
 * Gives the iPhone home-screen app the true screen height as `--app-h` (see
 * `.tabbar` in index.css). iOS reports `screen` in portrait whatever the
 * orientation, so swap the sides in landscape.
 */
export function fixIOSAppViewport() {
  if (!/iPhone|iPod/.test(navigator.userAgent) || !isStandalone()) return
  const root = document.documentElement
  const set = () => {
    const landscape = window.matchMedia("(orientation: landscape)").matches
    const h = landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height)
    root.style.setProperty("--app-h", `${h}px`)
  }
  set()
  root.dataset.iosApp = ""
  window.addEventListener("resize", set)
  window.addEventListener("orientationchange", set)
}

export function isIOS(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
}

/** Captures Chrome's install prompt so onboarding/settings can offer it. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>
}

let deferredInstall: BeforeInstallPromptEvent | null = null
const installListeners = new Set<() => void>()

export function captureInstallPrompt() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault()
    deferredInstall = e as BeforeInstallPromptEvent
    installListeners.forEach((l) => l())
  })
  window.addEventListener("appinstalled", () => {
    deferredInstall = null
    installListeners.forEach((l) => l())
  })
}

export function useInstallPrompt() {
  const [, force] = useState(0)
  useEffect(() => {
    const l = () => force((n) => n + 1)
    installListeners.add(l)
    return () => {
      installListeners.delete(l)
    }
  }, [])
  return {
    available: deferredInstall !== null,
    async prompt() {
      if (!deferredInstall) return false
      await deferredInstall.prompt()
      const { outcome } = await deferredInstall.userChoice
      deferredInstall = null
      installListeners.forEach((l) => l())
      return outcome === "accepted"
    },
  }
}
