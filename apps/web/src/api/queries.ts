import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query"
import { loadSnapshot, saveSnapshot } from "@/lib/db"
import { updateBadge, withPending } from "@/lib/outbox"
import { api, NetworkError } from "./client"
import { keys } from "./query-client"
import type {
  CalendarDay,
  DeviceLinkInfo,
  ExtrasOverview,
  ExtrasWeek,
  Leaderboard,
  LeaderboardVisibility,
  HistoryPoint,
  Me,
  Objective,
  PasskeyInfo,
  Pause,
  PersonalRecord,
  Player,
  ProgressionItem,
  PublicProfile,
  QuestDay,
  Reminder,
  SessionInfo,
  ShareState,
  Totals,
} from "./types"

/** Fetch, snapshot on success, fall back to the snapshot when offline. */
async function cached<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  try {
    const value = await fetcher()
    void saveSnapshot(key, value)
    return value
  } catch (e) {
    if (e instanceof NetworkError) {
      const snap = await loadSnapshot<T>(key)
      if (snap !== undefined) return snap
    }
    throw e
  }
}

export const meQuery = queryOptions({
  queryKey: keys.me,
  queryFn: () => cached("me", () => api<Me>("/me", { quiet401: true })),
  staleTime: 60_000,
})

export const todayQuery = queryOptions({
  queryKey: keys.today,
  queryFn: async () => {
    const day = await cached("quest:today", () => api<QuestDay>("/quests/today"))
    const merged = await withPending(day)
    updateBadge(merged)
    return merged
  },
  refetchInterval: 5 * 60_000,
})

export const questQuery = (date: string) =>
  queryOptions({
    queryKey: keys.quest(date),
    queryFn: async () => withPending(await api<QuestDay>(`/quests/${date}`)),
  })

export const useMe = () => useQuery(meQuery)
export const useToday = () => useQuery(todayQuery)
export const useQuest = (date: string | null) =>
  useQuery({ ...questQuery(date ?? ""), enabled: !!date })

export const useCalendar = (from: string, to: string) =>
  useQuery({
    queryKey: keys.calendar(from, to),
    queryFn: () => api<CalendarDay[]>("/quests", { query: { from, to } }),
  })

export const useProgression = () =>
  useQuery({
    queryKey: keys.progression,
    queryFn: () => api<ProgressionItem[]>("/progression"),
  })

export const usePlayer = () =>
  useQuery({
    queryKey: keys.player,
    queryFn: () => cached("player", () => api<Player>("/player")),
  })

export const useHistory = (objective: Objective, days: number) =>
  useQuery({
    queryKey: keys.history(objective, days),
    queryFn: () => api<HistoryPoint[]>("/stats/history", { query: { objective, days } }),
  })

export const useRecords = () =>
  useQuery({ queryKey: keys.records, queryFn: () => api<PersonalRecord[]>("/stats/records") })

export const useTotals = () =>
  useQuery({ queryKey: keys.totals, queryFn: () => api<Totals>("/stats/totals") })

export const useReminders = () =>
  useQuery({ queryKey: keys.reminders, queryFn: () => api<Reminder[]>("/reminders") })

export const usePasskeys = () =>
  useQuery({ queryKey: keys.passkeys, queryFn: () => api<PasskeyInfo[]>("/passkeys") })

export const useSessions = () =>
  useQuery({ queryKey: keys.sessions, queryFn: () => api<SessionInfo[]>("/sessions") })

export const usePauses = () =>
  useQuery({ queryKey: keys.pauses, queryFn: () => api<Pause[]>("/pauses") })

export const useDeviceLinkInfo = (code: string) =>
  useQuery({
    queryKey: keys.deviceLink(code),
    queryFn: () => api<DeviceLinkInfo>(`/device-links/${code}`),
    retry: false,
    staleTime: Infinity,
  })

export const useExtras = () =>
  useQuery({ queryKey: keys.extras, queryFn: () => api<ExtrasOverview>("/extras") })

export const useExtrasHistory = () =>
  useQuery({ queryKey: keys.extrasHistory, queryFn: () => api<ExtrasWeek[]>("/extras/history") })

export const useShare = () =>
  useQuery({ queryKey: keys.share, queryFn: () => api<ShareState>("/profile/share") })

export const usePublicProfile = (slug: string) =>
  useQuery({
    queryKey: keys.publicProfile(slug),
    queryFn: () => api<PublicProfile>(`/public/profiles/${encodeURIComponent(slug)}`, { quiet401: true }),
    retry: false,
  })

export const useLeaderboard = ({ page, q }: { page?: number; q?: string } = {}) =>
  useQuery({
    queryKey: [...keys.leaderboard, { page, q }],
    queryFn: () => {
      const params = new URLSearchParams()
      if (page && page > 1) params.set("page", String(page))
      if (q) params.set("q", q)
      const qs = params.toString()
      return api<Leaderboard>(qs ? `/leaderboard?${qs}` : "/leaderboard")
    },
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  })

export const useLeaderboardVisibility = () =>
  useQuery({ queryKey: keys.leaderboardVisibility, queryFn: () => api<LeaderboardVisibility>("/profile/leaderboard") })
