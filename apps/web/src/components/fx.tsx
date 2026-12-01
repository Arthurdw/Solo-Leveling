import { useEffect, useRef, useState } from "react"

/*
 * HUD particles. Two canvases:
 *  - AmbientField: a sparse field of slow "mana" motes behind the app.
 *  - FxLayer: short-lived bursts (sparks, shards, shock rings) fired by burst().
 * Both stop when the tab is hidden and do nothing under prefers-reduced-motion.
 */

const ARC = [79, 195, 255] as const
const GLOW = [139, 233, 255] as const
const FROST = [214, 236, 255] as const
const EMBER = [255, 90, 110] as const
type Rgb = readonly [number, number, number]

const reducedQuery = typeof window !== "undefined" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null
const reduced = () => !!reducedQuery?.matches

function useReduced() {
  const [r, setR] = useState(reduced)
  useEffect(() => {
    if (!reducedQuery) return
    const on = () => setR(reducedQuery.matches)
    reducedQuery.addEventListener("change", on)
    return () => reducedQuery.removeEventListener("change", on)
  }, [])
  return r
}

function fit(canvas: HTMLCanvasElement) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = window.innerWidth
  const h = window.innerHeight
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  const ctx = canvas.getContext("2d")!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  return { ctx, w, h }
}

/** A soft round sprite, drawn once and stamped for every mote. */
function sprite(rgb: Rgb) {
  const c = document.createElement("canvas")
  c.width = c.height = 32
  const g = c.getContext("2d")!
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16)
  grad.addColorStop(0, `rgba(${rgb.join(",")},1)`)
  grad.addColorStop(0.25, `rgba(${rgb.join(",")},0.55)`)
  grad.addColorStop(1, `rgba(${rgb.join(",")},0)`)
  g.fillStyle = grad
  g.fillRect(0, 0, 32, 32)
  return c
}

/* ---------------- ambient field ---------------- */

interface Mote {
  x: number
  y: number
  r: number
  vy: number
  phase: number
  sway: number
  a: number
  glow: boolean
}

export function AmbientField() {
  const ref = useRef<HTMLCanvasElement>(null)
  const off = useReduced()

  useEffect(() => {
    const canvas = ref.current
    if (!canvas || off) return
    let { ctx, w, h } = fit(canvas)
    const arc = sprite(ARC)
    const glow = sprite(GLOW)
    const spawn = (anywhere: boolean): Mote => ({
      x: Math.random() * w,
      y: anywhere ? Math.random() * h : h + 10,
      r: 3 + Math.random() * 7,
      vy: 6 + Math.random() * 16,
      phase: Math.random() * Math.PI * 2,
      sway: 4 + Math.random() * 10,
      a: 0.12 + Math.random() * 0.3,
      glow: Math.random() < 0.25,
    })
    const count = () => Math.min(56, Math.round((w * h) / 18000))
    let motes = Array.from({ length: count() }, () => spawn(true))

    let raf = 0
    let last = performance.now()
    const frame = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000)
      last = t
      ctx.clearRect(0, 0, w, h)
      for (const m of motes) {
        m.y -= m.vy * dt
        m.phase += dt * 0.6
        if (m.y < -12) Object.assign(m, spawn(false))
        // Fade in from the bottom and out towards the top.
        const life = Math.min(1, (h - m.y) / 120) * Math.min(1, m.y / (h * 0.35))
        const flicker = 0.75 + 0.25 * Math.sin(m.phase * 3)
        ctx.globalAlpha = Math.max(0, m.a * life * flicker)
        const x = m.x + Math.sin(m.phase) * m.sway
        ctx.drawImage(m.glow ? glow : arc, x - m.r, m.y - m.r, m.r * 2, m.r * 2)
      }
      ctx.globalAlpha = 1
      raf = requestAnimationFrame(frame)
    }
    const start = () => {
      cancelAnimationFrame(raf)
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }
    const onVis = () => (document.hidden ? cancelAnimationFrame(raf) : start())
    const onResize = () => {
      ;({ ctx, w, h } = fit(canvas))
      motes = Array.from({ length: count() }, () => spawn(true))
    }
    start()
    document.addEventListener("visibilitychange", onVis)
    window.addEventListener("resize", onResize)
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener("visibilitychange", onVis)
      window.removeEventListener("resize", onResize)
    }
  }, [off])

  if (off) return null
  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 -z-10 size-full" />
}

/* ---------------- bursts ---------------- */

type Kind = "spark" | "shard" | "ring"
interface P {
  kind: Kind
  x: number
  y: number
  vx: number
  vy: number
  life: number
  max: number
  size: number
  rot: number
  vr: number
  rgb: Rgb
}

const live: P[] = []
let wake: (() => void) | null = null

export interface BurstOptions {
  /** Number of sparks and shards. */
  count?: number
  /** Initial speed in px/s. */
  power?: number
  /** Shock rings to emit. */
  rings?: number
  tone?: "arc" | "ember"
  /** Custom palette as hex colours; overrides tone. */
  colors?: string[]
}

const hexRgb = (h: string): Rgb => {
  const n = parseInt(h.replace("#", ""), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const
}

/** Fire a burst of particles at a viewport point. No-op under reduced motion. */
export function burst(
  x: number,
  y: number,
  { count = 18, power = 260, rings = 1, tone = "arc", colors }: BurstOptions = {},
) {
  if (reduced() || typeof window === "undefined") return
  const palette: Rgb[] = colors?.length
    ? [...colors.map(hexRgb), FROST]
    : tone === "ember"
      ? [EMBER, FROST]
      : [ARC, GLOW, GLOW, FROST]
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2
    const speed = power * (0.35 + Math.random() * 0.75)
    const shard = Math.random() < 0.35
    live.push({
      kind: shard ? "shard" : "spark",
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - power * 0.15,
      life: 0,
      max: 0.45 + Math.random() * 0.55,
      size: shard ? 2 + Math.random() * 3 : 1 + Math.random() * 1.2,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 12,
      rgb: palette[Math.floor(Math.random() * palette.length)],
    })
  }
  for (let i = 0; i < rings; i++) {
    live.push({
      kind: "ring",
      x,
      y,
      vx: 0,
      vy: 0,
      life: -i * 0.09,
      max: 0.6,
      size: power * 0.55,
      rot: 0,
      vr: 0,
      rgb: colors?.length ? hexRgb(colors[i % colors.length]) : i === 0 ? GLOW : ARC,
    })
  }
  wake?.()
}

/** Burst from the centre of an element. */
export function burstFrom(el: Element | null | undefined, opts?: BurstOptions) {
  if (!el) return
  const r = el.getBoundingClientRect()
  burst(r.left + r.width / 2, r.top + r.height / 2, opts)
}

/** The big one: quest complete, level up, rank up. */
export function celebrate(x = window.innerWidth / 2, y = window.innerHeight / 2) {
  burst(x, y, { count: 90, power: 520, rings: 3 })
  setTimeout(() => burst(x, y, { count: 40, power: 300, rings: 0 }), 160)
}

/** Mount once. Draws bursts on a full-screen canvas above everything. */
export function FxLayer() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    let { ctx, w, h } = fit(canvas)
    let raf = 0
    let running = false
    let last = 0

    const frame = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000)
      last = t
      ctx.clearRect(0, 0, w, h)
      ctx.globalCompositeOperation = "lighter"
      for (let i = live.length - 1; i >= 0; i--) {
        const p = live[i]
        p.life += dt
        if (p.life >= p.max) {
          live.splice(i, 1)
          continue
        }
        if (p.life < 0) continue
        const k = p.life / p.max
        const fade = 1 - k * k
        const [r, g, b] = p.rgb
        if (p.kind === "ring") {
          // Exponential ease-out radius.
          const radius = p.size * (1 - Math.pow(2, -8 * k))
          ctx.strokeStyle = `rgba(${r},${g},${b},${0.7 * fade})`
          ctx.lineWidth = 2 * fade + 0.5
          ctx.beginPath()
          ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
          ctx.stroke()
          continue
        }
        const drag = Math.pow(0.04, dt)
        p.vx *= drag
        p.vy = p.vy * drag + 220 * dt
        p.x += p.vx * dt
        p.y += p.vy * dt
        if (p.kind === "spark") {
          ctx.strokeStyle = `rgba(${r},${g},${b},${fade})`
          ctx.lineWidth = p.size
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035)
          ctx.stroke()
        } else {
          p.rot += p.vr * dt
          ctx.save()
          ctx.translate(p.x, p.y)
          ctx.rotate(p.rot)
          ctx.fillStyle = `rgba(${r},${g},${b},${fade})`
          ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size)
          ctx.restore()
        }
      }
      ctx.globalCompositeOperation = "source-over"
      if (live.length && !document.hidden) raf = requestAnimationFrame(frame)
      else {
        running = false
        ctx.clearRect(0, 0, w, h)
      }
    }
    wake = () => {
      if (running) return
      running = true
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }
    const onResize = () => ({ ctx, w, h } = fit(canvas))
    window.addEventListener("resize", onResize)
    return () => {
      wake = null
      cancelAnimationFrame(raf)
      live.length = 0
      window.removeEventListener("resize", onResize)
    }
  }, [])

  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-[60] size-full" />
}

/* ---------------- decoding text ---------------- */

const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*+=<>/"

/** System text that resolves out of random glyphs, left to right. */
export function DecodeText({ text, duration = 700, className }: { text: string; duration?: number; className?: string }) {
  const [shown, setShown] = useState(() => (reduced() ? text : scramble(text, 0)))
  useEffect(() => {
    if (reduced()) {
      setShown(text)
      return
    }
    let raf = 0
    const t0 = performance.now()
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / duration)
      setShown(scramble(text, k))
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [text, duration])
  return (
    <span className={className} aria-label={text}>
      <span aria-hidden>{shown}</span>
    </span>
  )
}

function scramble(text: string, k: number) {
  const done = Math.floor(text.length * k)
  let out = ""
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    out += i < done || c === " " ? c : GLYPHS[Math.floor(Math.random() * GLYPHS.length)]
  }
  return out
}
