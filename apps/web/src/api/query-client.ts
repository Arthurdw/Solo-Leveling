import { QueryClient } from "@tanstack/react-query"
import { ApiError, NetworkError } from "./client"
import type { Objective } from "./types"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 24 * 60 * 60_000,
      networkMode: "always",
      retry: (count, error) => {
        if (error instanceof ApiError) return false
        if (error instanceof NetworkError) return count < 1
        return count < 2
      },
      refetchOnWindowFocus: true,
    },
    mutations: { networkMode: "always", retry: false },
  },
})

export const keys = {
  me: ["me"] as const,
  today: ["quest", "today"] as const,
  quest: (date: string) => ["quest", date] as const,
  calendar: (from: string, to: string) => ["calendar", from, to] as const,
  progression: ["progression"] as const,
  player: ["player"] as const,
  history: (objective: Objective, days: number) => ["history", objective, days] as const,
  records: ["records"] as const,
  totals: ["totals"] as const,
  settings: ["settings"] as const,
  reminders: ["reminders"] as const,
  passkeys: ["passkeys"] as const,
  sessions: ["sessions"] as const,
  pauses: ["pauses"] as const,
  deviceLink: (code: string) => ["device-link", code] as const,
  extras: ["extras"] as const,
  extrasHistory: ["extras", "history"] as const,
  share: ["share"] as const,
  leaderboard: ["leaderboard"] as const,
  leaderboardVisibility: ["leaderboard", "visibility"] as const,
  publicProfile: (slug: string) => ["public-profile", slug] as const,
}
