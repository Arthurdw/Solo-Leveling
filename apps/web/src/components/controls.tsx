import type * as React from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"

/** Single-choice segmented control with radio semantics. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
  size = "md",
}: {
  value: T | null
  onChange: (v: T) => void
  options: readonly { value: T; label: React.ReactNode }[]
  label: string
  className?: string
  size?: "sm" | "md"
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("grid auto-cols-fr grid-flow-col gap-1 rounded-md border border-frame bg-abyss p-1", className)}
    >
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "rounded-[5px] px-2 text-sm font-medium text-haze transition-colors outline-none focus-visible:ring-2 focus-visible:ring-arc/60",
              size === "sm" ? "h-9" : "h-11",
              active ? "bg-arc/15 text-glow shadow-[inset_0_0_0_1px_rgb(79_195_255/0.5)]" : "hover:text-frost",
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** A larger radio option with a title and explanation. */
export function OptionCard({
  checked,
  onSelect,
  title,
  children,
  role = "radio",
}: {
  checked: boolean
  onSelect: () => void
  title: React.ReactNode
  children?: React.ReactNode
  role?: "radio" | "checkbox"
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "flex w-full items-start gap-3 rounded-md border px-3.5 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-arc/60",
        checked ? "border-arc/70 bg-arc/10" : "border-frame bg-abyss hover:border-frame/100 hover:bg-abyss/70",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "mt-0.5 grid size-4.5 shrink-0 place-items-center border",
          role === "radio" ? "rounded-full" : "rounded-[3px]",
          checked ? "border-arc" : "border-haze/60",
        )}
      >
        {checked && <span className={cn("size-2.5 bg-arc", role === "radio" ? "rounded-full" : "rounded-[1px]")} />}
      </span>
      <span className="min-w-0">
        <span className="block font-medium text-frost">{title}</span>
        {children && <span className="mt-0.5 block text-sm text-haze">{children}</span>}
      </span>
    </button>
  )
}

/** Native select: long lists (time zones) scroll better with the OS picker. */
export function NativeSelect({ className, children, ...props }: React.ComponentProps<"select">) {
  return (
    <div className={cn("relative", className)}>
      <select
        className="h-11 w-full appearance-none rounded-md border border-input bg-input/30 pr-9 pl-3 text-base text-frost outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
        {...props}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-haze" />
    </div>
  )
}

export function Field({
  label,
  htmlFor,
  hint,
  children,
  className,
}: {
  label: React.ReactNode
  htmlFor?: string
  hint?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={htmlFor} className="block text-sm font-medium text-frost">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-haze">{hint}</p>}
    </div>
  )
}

/** A row in a settings-style list: text on the left, control on the right. */
export function Row({
  title,
  description,
  children,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex min-h-14 items-center justify-between gap-3 py-2.5", className)}>
      <div className="min-w-0">
        <div className="text-frost">{title}</div>
        {description && <div className="text-sm text-haze">{description}</div>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  )
}

/** A missed-quest mode title with its XP multiplier beside it. */
export function ModeTitle({ title, xp }: { title: string; xp: string }) {
  return (
    <span className="flex items-baseline justify-between gap-2">
      {title}
      <span className="num text-xs font-normal text-arc">{xp}</span>
    </span>
  )
}
