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

function play(score: (audio: AudioContext, t: number) => void) {
  if (!soundOn()) return
  try {
    const audio = ctx()
    if (audio) score(audio, audio.currentTime)
  } catch {
    // no audio
  }
}

/** One enveloped note starting at `t`. */
function note(audio: AudioContext, t: number, freq: number, ms: number, gain: number, type: OscillatorType = "sine") {
  const osc = audio.createOscillator()
  const g = audio.createGain()
  osc.type = type
  osc.frequency.value = freq
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + 0.006)
  g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000)
  osc.connect(g).connect(audio.destination)
  osc.start(t)
  osc.stop(t + ms / 1000 + 0.03)
}

/** The app's sound palette. All of it respects the mute switch. */
export const sfx = {
  /** A counted rep. */
  tick: () => play((a, t) => note(a, t, 1760, 50, 0.07, "triangle")),
  /** One second of a countdown; the last three are louder and higher. */
  count: (n: number) => play((a, t) => note(a, t, n <= 3 ? 660 : 520, 150, n <= 3 ? 0.24 : 0.16)),
  /** Zero: the set starts. */
  go: () =>
    play((a, t) => {
      note(a, t, 990, 420, 0.28)
      note(a, t, 1485, 300, 0.1)
    }),
  /** The set's planned reps are reached. */
  target: () =>
    play((a, t) => {
      note(a, t, 1175, 110, 0.14, "triangle")
      note(a, t + 0.07, 1568, 180, 0.14, "triangle")
    }),
  /** Set stopped. */
  stop: () =>
    play((a, t) => {
      note(a, t, 880, 90, 0.15)
      note(a, t + 0.08, 660, 160, 0.13)
    }),
  /** Something logged. */
  saved: () =>
    play((a, t) => {
      note(a, t, 784, 110, 0.13, "triangle")
      note(a, t + 0.08, 1175, 220, 0.13, "triangle")
    }),
  /** A log undone or removed. */
  undo: () =>
    play((a, t) => {
      note(a, t, 660, 90, 0.1, "triangle")
      note(a, t + 0.07, 440, 160, 0.1, "triangle")
    }),
  /** A daily goal met: a rising arpeggio that lands on a bell. */
  goal: () => {
    play((a, t) => {
      ;[523.25, 659.25, 783.99].forEach((f, i) => note(a, t + i * 0.09, f, 240, 0.17, "triangle"))
    })
    setTimeout(() => bell(1046.5, 0.28), 270)
  },
  /** A System window: level up, rank up, streaks. */
  system: () =>
    play((a, t) => {
      ;[392, 587.33, 783.99, 1174.66, 1567.98].forEach((f, i) => note(a, t + i * 0.06, f, 500 - i * 50, 0.1, "sine"))
      note(a, t, 196, 900, 0.12, "triangle")
    }),
  /** Small UI confirmation (sound turned on). */
  blip: () => play((a, t) => note(a, t, 880, 80, 0.15)),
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
 * Marks the iPhone home-screen app and gives it the true screen height as
 * `--app-h`. On a cold launch iOS 26 lays such an app out one status bar
 * short until the first scroll, and clips fixed content at that short edge,
 * so there the shell is a screen-tall frame that scrolls inside (index.css).
 * iOS reports `screen` in portrait whatever the orientation.
 */
export function markIOSApp() {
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
