// Mirrors docs/API.md (v1). Keep in sync with the server's OpenAPI document.

export type Objective = "pushups" | "situps" | "squats" | "run"
export type Unit = "reps" | "m" | "s"
export type QuestStatus = "open" | "completed" | "failed" | "rest" | "paused"
export type Feedback = "easy" | "good" | "hard"
export type PenaltyMode = "gentle" | "standard" | "hardcore"
export type Units = "metric" | "imperial"
export type Equipment = "pullup_bar" | "wall" | "free_weights" | "bench"
export type LogKind = "objective" | "challenge" | "penalty" | "extra"
export type ChallengeType = "reps" | "hold" | "timer" | "time_trial"
export type Rank = "E" | "D" | "C" | "B" | "A" | "S"
export type ReminderKind = "morning" | "evening" | "final" | "summary"

export interface ApiErrorBody {
  error: string
  message?: string
}

export interface Ceremony {
  challenge_id: string
  options: {
    publicKey: Record<string, unknown>
    mediation?: CredentialMediationRequirement
  }
}

export interface Settings {
  display_name: string
  timezone: string
  units: Units
  reset_hour: number
  penalty_mode: PenaltyMode
  equipment: Equipment[]
  rest_timer_seconds: number
  /** Start the next timed set when the rest timer runs out. */
  auto_start_sets: boolean
}

export interface PlayerSummary {
  level: number
  xp: number
  xp_into_level: number
  xp_for_next: number
  rank: Rank
  streak_current: number
  streak_best: number
  rest_tokens: number
  title: string | null
  /** From the missed-quest mode: gentle earns less, hardcore more. */
  xp_multiplier?: number
}

export interface Me {
  id: string
  display_name: string
  created_at: string
  onboarded: boolean
  settings: Settings
  player: PlayerSummary
}

export interface Onboarding {
  timezone: string
  units: Units
  awakening: boolean
  equipment: Equipment[]
  penalty_mode: PenaltyMode
  assessment: {
    pushups: number | null
    situps: number | null
    squats: number | null
    run_m: number | null
  }
}

export interface PasskeyInfo {
  id: string
  name: string
  created_at: string
  last_used_at: string | null
  backed_up: boolean
}

export interface DeviceLink {
  code: string
  url: string
  expires_at: string
}

export interface DeviceLinkInfo {
  display_name: string
  expires_at: string
}

export interface SessionInfo {
  id: string
  current: boolean
  browser: string | null
  os: string | null
  created_at: string
  last_seen_at: string
}

export interface ObjectiveState {
  objective: Objective
  unit: Unit
  tier: number
  /** Doubled while the ultra quest is on. */
  target: number
  sets: number[]
  done: number
  complete: boolean
  /** The normal target; reaching it is what clears the day. */
  base_target: number
  base_complete: boolean
  active: boolean
  locked_until_day: number | null
  disabled: boolean
}

export interface TaskState {
  slug: string
  name: string
  description: string
  type: ChallengeType
  unit: Unit
  target: number
  done: number
  complete: boolean
}

export type ChallengeState = TaskState & { rerolls_left: number }

export interface LogEntry {
  id: string
  quest_date: string
  kind: LogKind
  target_ref: string
  amount: number
  occurred_at: string
  started_at: string | null
  ended_at: string | null
  rep_offsets_ms: number[] | null
  walked: boolean
  backfilled: boolean
}

export interface Suggestion {
  objective: Objective
  direction: "down"
  from_tier: number
  to_tier: number
  reason: string
}

export type SystemEventKind =
  | "level_up"
  | "promotion"
  | "rank_up"
  | "unlock"
  | "achievement"
  | "penalty"
  | "quest_complete"

export interface SystemEvent {
  id: string
  kind: SystemEventKind
  title: string
  body: string
  created_at: string
}

export interface QuestDay {
  date: string
  status: QuestStatus
  complete: boolean
  starts_at: string
  resets_at: string
  editable: boolean
  awakening_day: number | null
  objectives: ObjectiveState[]
  challenge: ChallengeState | null
  penalty: TaskState | null
  /** Optional holds and stretches scheduled for this day only. */
  extras: ExtraState[]
  ultra: boolean
  ultra_complete: boolean
  /** XP this day would award if it closed now. */
  xp_preview?: number
  entries: LogEntry[]
  feedback: Feedback | null
  rest_tokens: number
  suggestions: Suggestion[]
  events: SystemEvent[]
}

export interface CalendarDay {
  date: string
  status: QuestStatus
  completion: number
}

export interface LogInput {
  kind: LogKind
  target_ref: string
  amount: number
  occurred_at: string
  started_at?: string
  ended_at?: string
  rep_offsets_ms?: number[]
  walked?: boolean
  quest_date?: string
}

export interface ProgressionStep {
  value: number
  target: number
  sets: number[]
}

export interface ProgressionItem {
  objective: Objective
  unit: Unit
  tier: number
  max_tier: number
  value: number
  target: number
  sets: number[]
  next: ProgressionStep | null
  ladder: number[]
  last_changed_on: string | null
  suggestion: Suggestion | null
}

export interface AssessmentResult {
  suggested_tier: number
  value: number
  target: number
  sets: number[]
}

export interface Pause {
  id: string
  from: string
  to: string
  reason: string | null
}

export interface HistoryPoint {
  date: string
  target: number
  total: number
  value: number
  timed_sets: number
  active_seconds: number | null
  span_seconds: number | null
  best_pace: number | null
  fastest_set_seconds: number | null
  fastest_100_seconds: number | null
}

export interface PersonalRecord {
  key: string
  label: string
  value: number
  unit: "reps" | "m" | "s" | "rpm" | "s_per_km"
  achieved_on: string
}

export interface Totals {
  pushups: number
  situps: number
  squats: number
  run_m: number
  hold_seconds: number
  quests_completed: number
  days_logged: number
  challenges_completed: number
  extras_completed: number
  ultra_completed: number
}

export type AchievementCategory =
  | "quests"
  | "streak"
  | "level"
  | "rank"
  | "volume"
  | "running"
  | "speed"
  | "extras"
  | "challenges"
  | "special"

export interface Achievement {
  slug: string
  name: string
  description: string
  category: AchievementCategory
  /** A lucide icon name in kebab-case. */
  icon: string
  earned_at: string | null
  /** Share of all players who hold it, 0 to 100. */
  global_pct: number
}

export type ExtraCategory = "core" | "mobility"

export interface ExtraState {
  slug: string
  name: string
  description: string
  category: ExtraCategory
  per_side: boolean
  /** Seconds to hold today: twice `base_target` when the double down was taken. */
  target: number
  /** The day's hold before any double down. */
  base_target: number
  done: number
  /** `done >= target`. */
  complete: boolean
  /** Today's double down is on offer for this extra. */
  offer: boolean
  /** The double down was taken. */
  doubled: boolean
  /** XP for reaching `base_target`. */
  xp: number
  /** XP for a double down held all the way. */
  double_xp: number
}

export interface ExtraConfig {
  slug: string
  name: string
  description: string
  category: ExtraCategory
  per_side: boolean
  unit: "s"
  enabled: boolean
  /** One extra session a week, and first pick of busy days. */
  priority: boolean
  /** Current hold in seconds. */
  target_seconds: number
  /** XP for holding it to target. */
  xp: number
  /** Sessions a week, priority bonus included. */
  per_week: number
  /** Step on the duration ladder; `max_level` is the ten-minute hold. */
  level: number
  max_level: number
  /** Weekdays (Monday = 0) planned this week. */
  this_week: number[]
}

export interface ExtrasOverview {
  /** Some days offer one extra at double time for triple XP. */
  double_downs: boolean
  max_seconds: number
  max_per_week: number
  daily_cap: number
  extras: ExtraConfig[]
}

export interface ExtrasWeek {
  /** Monday of the week (YYYY-MM-DD). */
  week: string
  seconds: number
  planned: number
  done: number
}

export interface ShareState {
  /** A share link exists (link-only or public). */
  enabled: boolean
  /** Other players can open it from the leaderboard. */
  public: boolean
  slug: string | null
  url: string | null
}

export interface PublicProfile {
  display_name: string
  rank: Rank
  level: number
  title: string | null
  streak_current: number
  streak_best: number
  stats: { str: number; vit: number; agi: number; end: number; sen: number }
  achievements: Achievement[]
  totals: {
    quests_completed: number
    pushups: number
    situps: number
    squats: number
    run_m: number
    hold_seconds: number
  }
  member_since: string
  recent: CalendarDay[]
}

export interface Player extends PlayerSummary {
  best_rank: Rank
  stats: { str: number; vit: number; agi: number; end: number; sen: number }
  achievements: Achievement[]
}

export interface Reminder {
  kind: ReminderKind
  local_time: string
  enabled: boolean
}

export interface LeaderboardEntry {
  position: number
  display_name: string
  level: number
  rank: Rank
  title: string | null
  you: boolean
  /** Share slug when the profile is public: open it at /u/<slug>. */
  profile: string | null
}

export interface Leaderboard {
  /** One page; positions are global, also when searching. */
  entries: LeaderboardEntry[]
  you: LeaderboardEntry | null
  /** All visible players. */
  total: number
  page: number
  per_page: number
  pages: number
  /** Players matching the search; equals `total` without one. */
  matches: number
}

export interface LeaderboardVisibility {
  visible: boolean
}
