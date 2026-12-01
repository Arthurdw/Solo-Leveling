import { Star } from "lucide-react"
import { toast } from "sonner"
import { api, errorMessage } from "@/api/client"
import { useExtras } from "@/api/queries"
import { keys, queryClient } from "@/api/query-client"
import type { ExtraConfig, ExtrasOverview } from "@/api/types"
import { EmptyState, SectionHeading } from "@/components/hud"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { clock, planDays } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Optional holds and stretches. The player picks which ones; the System plans when and how long. */
export function ExtrasSettings() {
  const { data, isPending, error } = useExtras()

  /** Optimistic `patch`, then the server's overview (which carries the new plan). */
  const send = async (path: string, body: object, patch: (o: ExtrasOverview) => ExtrasOverview, what: string) => {
    const prev = queryClient.getQueryData<ExtrasOverview>(keys.extras)
    if (prev) queryClient.setQueryData(keys.extras, patch(prev))
    try {
      queryClient.setQueryData(keys.extras, await api<ExtrasOverview>(path, { method: "PUT", body }))
      void queryClient.invalidateQueries({ queryKey: keys.today })
    } catch (e) {
      queryClient.setQueryData(keys.extras, prev)
      toast.error(`${what} not saved`, { description: errorMessage(e) })
    }
  }
  const each = (o: ExtrasOverview, pick: (x: ExtraConfig) => boolean, change: Partial<ExtraConfig>) => ({
    ...o,
    extras: o.extras.map((x) => (pick(x) ? { ...x, ...change } : x)),
  })
  const save = (slug: string, patch: Partial<Pick<ExtraConfig, "enabled" | "priority">>) =>
    void send(`/extras/${slug}`, patch, (o) => each(o, (x) => x.slug === slug, patch), "Extra")
  const saveGroup = (category: string, enabled: boolean) =>
    void send(`/extras/groups/${category}`, { enabled }, (o) => each(o, (x) => x.category === category, { enabled }), "Extras")
  const saveDoubleDowns = (enabled: boolean) =>
    void send("/extras/double-downs", { enabled }, (o) => ({ ...o, double_downs: enabled }), "Double downs")

  const groups = [
    { key: "core", title: "Core holds" },
    { key: "mobility", title: "Stretches" },
  ] as const

  return (
    <section>
      <SectionHeading>Extras</SectionHeading>
      <p className="mb-3 px-1 text-sm text-haze">
        Optional holds and stretches. Switch on the ones you want and the System plans them: once a week to start, then
        more often and for longer as you keep them up{data ? `, up to ${clock(data.max_seconds)}` : ""}. Miss a week and
        it eases off. They add XP and never break a streak.
      </p>
      {isPending ? (
        <Skeleton className="h-72 w-full" />
      ) : error || !data ? (
        <EmptyState title="Extras are unavailable right now." />
      ) : (
        <div className="space-y-5">
          <div className="panel flex items-start gap-3 px-3 py-3">
            <div className="min-w-0 flex-1">
              <label htmlFor="extras-double-downs" className="block font-medium text-frost">
                Double downs
              </label>
              <p className="text-sm text-haze">
                Some days one extra is offered at double the time. Hold it all the way for triple XP.
              </p>
            </div>
            <Switch id="extras-double-downs" checked={data.double_downs} onCheckedChange={saveDoubleDowns} />
          </div>
          {groups.map((g) => {
            const list = data.extras.filter((x) => x.category === g.key)
            const on = list.filter((x) => x.enabled).length
            const id = `extras-all-${g.key}`
            return (
              <div key={g.key}>
                <div className="mb-1.5 flex items-center justify-between gap-3 px-1">
                  <h3 className="text-xs font-semibold tracking-[0.14em] text-haze uppercase">
                    {g.title} <span className="num ml-1 tracking-normal normal-case">{on}/{list.length}</span>
                  </h3>
                  <label htmlFor={id} className="flex items-center gap-2 text-sm text-haze">
                    All
                    <Switch
                      id={id}
                      checked={list.length > 0 && on === list.length}
                      onCheckedChange={(v) => saveGroup(g.key, v)}
                    />
                  </label>
                </div>
                <ul className="panel divide-y divide-frame/60">
                  {list.map((x) => (
                    <ExtraRow key={x.slug} x={x} onSave={(patch) => save(x.slug, patch)} />
                  ))}
                </ul>
              </div>
            )
          })}
          <p className="px-1 text-xs text-haze">
            At most {data.daily_cap} extras land on one day. Priority extras get one more session a week and are placed
            first.
          </p>
        </div>
      )}
    </section>
  )
}

function ExtraRow({
  x,
  onSave,
}: {
  x: ExtraConfig
  onSave: (patch: Partial<Pick<ExtraConfig, "enabled" | "priority">>) => void
}) {
  const id = `extra-${x.slug}`
  return (
    <li className="px-3 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="block font-medium text-frost">
            {x.name}
            {x.per_side && <span className="ml-2 text-xs font-normal text-haze">both sides</span>}
          </label>
          <p className="text-sm text-haze">{x.description}</p>
        </div>
        <Switch id={id} checked={x.enabled} onCheckedChange={(enabled) => onSave({ enabled })} />
      </div>
      {x.enabled && (
        <div className="mt-2.5 flex items-center justify-between gap-3">
          <p className="num min-w-0 text-xs text-haze">
            <span className="text-frost">{clock(x.target_seconds)}</span> · {x.per_week}×/week
            {x.this_week.length > 0 && <> · this week {planDays(x.this_week)}</>}
          </p>
          <button
            type="button"
            aria-pressed={x.priority}
            onClick={() => onSave({ priority: !x.priority })}
            title={x.priority ? "Drop priority" : "One more session a week, placed first"}
            className={cn(
              "flex min-h-8 shrink-0 items-center gap-1.5 rounded-[2px] border px-2 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-arc/60",
              x.priority ? "border-arc/70 bg-arc/15 text-glow" : "border-frame text-haze hover:text-frost",
            )}
          >
            <Star className={cn("size-3.5", x.priority && "fill-current")} />
            Priority
          </button>
        </div>
      )}
    </li>
  )
}
