# Daily Quest — Product & Technical Spec

> Status: **DRAFT v0.1 — awaiting approval** · 2026-12-01
> Working name "Daily Quest" (see §15, open questions).

A mobile-first, installable PWA that turns the "Solo Leveling" daily quest —
**100 push-ups, 100 sit-ups, 100 squats, 10 km run, every day** — into a
progressive training program you can actually reach. It starts at your level,
splits work into sets that add up over the day, and grows the sets with you
until you're doing the full quest. Sign-in is **passkeys only**.

The UI borrows the *feel* of a game "System" window (status screens,
notifications, ranks, penalties), but all copy, art and names are our own.
No assets, character names or logos from the manhwa or anime ship in the app.

---

## 1. Goals & non-goals

### Goals
1. **Reach the full daily quest safely.** Start where the user is now and ramp
   toward 100/100/100/10 km with an algorithm that reacts to how they're doing.
2. **Sets add up over the day.** Logging is about the daily *total*. The
   prescribed sets are guidance, and any rep logged counts.
3. **Fast to log on a phone.** Logging a set takes one tap. The app works
   offline and syncs later.
4. **Habit loop.** Daily reminders, a streak, XP/levels, a rank, and optional
   daily challenges.
5. **Visible progress.** Charts for volume, set size, **speed (timed sets)**,
   run pace, PRs and a calendar heatmap.
6. **Passkey-only accounts.** Fingerprint or face sign-in. No passwords, no email.

### Non-goals (v1)
- Native apps, Apple Health / Google Fit / Strava import (PWAs can't reach
  Health APIs; Strava is a possible v2 integration).
- GPS run tracking inside the app (background geolocation in a PWA is
  unreliable, and iOS kills it when the screen locks). v1 uses manual entry.
- Social features (friends, leaderboards, parties).
- Automatic rep counting with the camera or motion sensors (possible v2, §14).
- Hosting / IaC on A-Line.cloud (comes after the app works; §13 notes the
  constraints we design for now).

---

## 2. Users & platforms

- One persona: someone who wants to do the daily quest, at any starting
  fitness level, mostly from their phone.
- **Primary:** Android Chrome and iOS Safari (16.4+), installed to the home
  screen. **Secondary:** desktop browsers (work fine, laid out as a centered
  mobile column).
- iOS only allows Web Push for **installed** PWAs, so onboarding pushes
  installation on iOS (§9.4).

---

## 3. Core concepts (glossary)

| Term | Meaning |
|---|---|
| **Quest day** | The user's training day. It starts at their **reset hour** (default 04:00 local), so late-night sets still count for "today". |
| **Daily Quest** | The 4 mandatory objectives for a quest day, each with a *prescription*. |
| **Objective** | One line of the quest: `pushups`, `situps`, `squats`, `run`. |
| **Prescription** | Today's target for an objective: total + set plan (e.g. 100 = 5 × 20). Frozen when the day starts. |
| **Tier** | Position on an objective's progression ladder (drives the prescription). Each objective has its own tier. |
| **Log entry** | One recorded effort: a set of reps, a run segment, or a timed hold. Append-only and summed. |
| **Challenge** | Optional bonus task for the day (e.g. plank 10 min total). |
| **Penalty Quest** | What appears the day after a missed quest (configurable, §6.4). |
| **Player level / XP** | Measures consistency. Goes up from completing things. |
| **Rank (E→S)** | Measures real capability. Based on tiers reached and sustained. |

---

## 4. Progression system

This is the heart of the app. All of it lives in a **pure Rust `domain` crate**
(no I/O) so it can be unit- and property-tested on its own.

### 4.1 Rep objectives (push-ups, sit-ups, squats)

Each rep objective is driven by a single number, its **set size `s`**:

```
daily_total = min(100, s × 10)          # at most 10 sets/day
sets        = ceil(daily_total / s)     # reps spread evenly across sets
```

So the ramp and the "10×10 → 5×20" idea are the same mechanism:

| Set size `s` | Prescription | Phase |
|---|---|---|
| 3 | 30 = 10 × 3 | Building volume |
| 5 | 50 = 10 × 5 | |
| 8 | 80 = 10 × 8 | |
| **10** | **100 = 10 × 10** | Full quest reached |
| 12 | 100 = 9 sets (1×12, 8×11) | Consolidating |
| 15 | 100 = 7 sets (2×15, 5×14) | |
| **20** | **100 = 5 × 20** | |
| 25 | 100 = 4 × 25 | |
| 34 | 100 = 3 sets (34/33/33) | |
| 50 | 100 = 2 × 50 | |
| 100 | 100 = 1 × 100 | Mastery (optional) |

**Set-size ladder** (configurable): `2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 34, 50, 100`.
Each step on the ladder is a **tier**.

**Starting tier (from the onboarding test):** the user does one max set of each
exercise. Starting `s` = the ladder step closest to **50 % of max**, rounded
down. Examples: max 6 → s = 3 (30/day); max 20 → s = 10 (10 × 10, exactly the
example); max 40 → s = 20 (5 × 20).

**Promotion** (move up one tier) happens at the end of a quest day when **all**
of these hold:
- the objective was completed on the last **3** quest days at this tier, and
- the median logged set size on those days was ≥ 90 % of prescribed `s` (the
  user really did the sets, not lots of tiny ones), and
- the user didn't rate any of those days **Hard** (optional per-day feedback:
  Easy / Good / Hard), and
- at least 3 days have passed since the last promotion.

When the user rates a day **Easy** and meets the set-size check, one completed
day is enough for a promotion (fast track for people who started too low).

**Hold / deload:**
- If the objective failed on 2 of the last 3 days, or the user rated 2 days in
  a row **Hard**, the app *suggests* dropping one tier. The user accepts or
  declines; the app never forces a drop.
- **Return from a break:** after ≥ 7 days without logging, the app suggests
  dropping 1 tier, and after ≥ 21 days, 2 tiers ("Re-awakening").

**Manual control:** in Settings → Progression the user can move any tier up
or down. Changes apply from the **next** quest day; today's prescription
stays as it was.

**Re-test:** every 4 weeks the app offers an optional max-set test. It shows
the suggested tier based on the result, and the user can accept it.

### 4.2 Run objective

Prescription = **distance `d` (km)**, which can be covered in any number of
segments that add up (e.g. 2 × 5 km). Walking is allowed in the early tiers
(run/walk). It is logged the same way and shows a small "run/walk" badge.

**Distance ladder:** `1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10` km.
That's roughly +10–20 % per step, the usual guidance for adding running
volume safely.

- **Start:** the comfortable distance the user enters at onboarding, rounded
  down to a ladder step.
- **Promotion:** completed on **5 of the last 7** quest days at this tier, and
  at least 7 days since the last promotion. Running every day carries more
  injury risk than bodyweight work, so it ramps more slowly on purpose.
- Deload, return-from-break and manual rules are the same as for reps.
- Units: km or miles (display only; stored as metres).

### 4.3 "Not everything at once": the Awakening week

New accounts start with a **7-day Awakening** (can be skipped at onboarding):

| Quest day | Objectives active | Also unlocks |
|---|---|---|
| 1–2 | Push-ups, Squats | Quest screen, reminders |
| 3–4 | + Sit-ups | Daily feedback (Easy/Good/Hard) |
| 5–7 | + Run | Status screen (level, stats) |
| 8+ | All four | **Penalty system** turns on, **daily challenges** unlock |

Later features unlock with player level (§7): challenge rerolls (level 5),
the timed-set "time trial" challenge type (level 8), Mastery tiers (rank B).
These unlocks show as System notifications.

### 4.4 Day lifecycle

1. **Day start** (first request or scheduler tick after the reset hour): the
   app creates the `quest_day` row and freezes the prescriptions from the
   current tiers (plus a penalty quest, if any, and the day's challenge).
2. **During the day:** log entries are added. A quest is complete when every
   active objective reaches its total.
3. **Day end** (reset hour): an idempotent `finalize_day(user, date)` runs.
   It sets the status (completed / failed / rest / paused), awards XP, updates
   the streak, evaluates promotions and deloads, and generates a penalty
   quest. It runs from the scheduler and also lazily on the user's first
   request, so a missed tick never matters.
4. **Backfill:** entries can be added to **yesterday** until 12:00 local on
   the following day (forgot to log). Backfilled entries are flagged. After
   that the day is locked.

Timezones: each user stores an IANA timezone, updated automatically from the
device. A timezone change applies from the next quest day so a day can never
be skipped or counted twice. DST is handled with `jiff`.

---

## 5. Logging & timing

### 5.1 Rep logging (one tap)
- Each rep objective shows its sets as **pips** (●●●○○). Tapping the next pip
  logs a set of the prescribed size.
- **Long-press / "Custom"** opens a number pad to log a different count
  (partial sets, extra reps). Quick buttons: `+5`, `+10`, `+s`.
- Every entry shows in today's list with **undo** (soft delete). There's a
  5-second undo toast after every log.
- Logging past the total is allowed and counts as **overflow** (more XP and
  stats). The objective is still just "complete".

### 5.2 Timed sets (push-ups, sit-ups, squats)
Optional per set. This is where speed tracking comes from.

- **Start set** → full-screen set view with a big timer, rep target and a
  large **Done** button (screen wake lock on; vibration where supported,
  since iOS doesn't vibrate).
- Optional **tap-to-count**: tapping anywhere on the screen counts a rep, so
  you get per-rep timestamps (easy for squats; for push-ups you can tap with
  your nose or chin, or just enter the count at the end).
- **Done** → confirm the rep count (defaults to the target or the tapped
  count). The app saves `started_at`, `ended_at` and the reps.
- A **rest timer** starts automatically after a timed set (default 90 s,
  configurable) with a sound and vibration when it's over.

**Metrics derived from timed sets:**
| Metric | Definition |
|---|---|
| Set duration | `ended_at − started_at` |
| Pace | reps / minute for a set |
| Daily active time | Sum of the durations of today's timed sets for an objective |
| Daily span | First set start → last set end (how spread out the day was) |
| Fastest 100 | Shortest time to log 100 reps of one exercise **within one continuous session** (sets with ≤ 3 min rest between them) |
| Fastest set of N | Best time for a set of the current set size |
| Rep cadence | With tap-to-count: time between reps within a set, to spot fatigue (later reps get slower) |

These show up as charts (§8) and personal records (PRs). An optional
**Time Trial** challenge (§6) asks for "100 push-ups as fast as possible" and
records a PR.

### 5.3 Run logging
- Distance (number pad, km/mi) plus optional duration, which gives the
  **pace** (min/km). The "run/walk" toggle only shows in the early tiers.
- Optional built-in **stopwatch** for a run (just a timer; no GPS in v1).
- Multiple segments per day add up.

### 5.4 Timed holds (challenges like plank or wall sit)
- Hold timer with Start/Stop. Each hold is a log entry with its seconds, and
  the holds add up to the daily target ("10 min plank in total").
- Countdown beeps, screen wake lock, the elapsed total stays visible.
- Manual entry is available too (e.g. "2:30").

### 5.5 Offline & sync
- Every log entry gets a **client-generated UUIDv7** and is written to
  IndexedDB first, then sent with `PUT /api/logs/{id}`, which is idempotent.
  Retries and duplicates are harmless.
- Deletes are tombstones (`deleted_at`), sent the same way.
- The queue is flushed when the app opens, when `online` fires, and when the
  page becomes visible (iOS has no Background Sync).
- The server decides the quest date from `occurred_at` and the user's
  timezone. It clamps client timestamps that are in the future (> 5 min) and
  rejects entries for days that are already locked.
- Merging is trivial: entries are append-only, so totals are always sums.

---

## 6. Daily challenges & penalties

### 6.1 Challenges
One optional challenge a day (after the Awakening), shown under the quest.
Completing it gives bonus XP and stat points. Skipping it has no penalty.

**Picking:** deterministic per `(user, date)`, so every device shows the same
one. It's drawn from the unlocked pool, filtered by the user's **equipment**
setting, and none of the last 3 challenges repeat. Level 5+: 1 reroll a day.

**Each challenge has its own ladder.** Every time it's completed, the next
appearance gets harder until it reaches its cap.

| Challenge | Type | Start → cap | Equipment | Unlock |
|---|---|---|---|---|
| Plank | hold (total) | 2 min → **10 min** | — | day 8 |
| Wall sit | hold | 1 min → 5 min | wall | day 8 |
| Hollow hold | hold | 1 min → 3 min | — | lvl 3 |
| Burpees | reps | 20 → 100 | — | lvl 3 |
| Lunges | reps | 40 → 200 | — | day 8 |
| Glute bridges | reps | 50 → 150 | — | day 8 |
| Jumping jacks | reps | 100 → 500 | — | day 8 |
| Mobility / stretch | timer | 5 → 15 min | — | day 8 |
| Pull-ups | reps | 10 → 50 | pull-up bar | lvl 5 |
| Dead hang | hold | 1 min → 5 min | pull-up bar | lvl 5 |
| **Time trial** | timed reps | "100 push-ups / sit-ups / squats as fast as possible" | — | lvl 8 |

The catalog is data (a seeded table), not code, so new challenges don't need a
release.

### 6.2 Rest days & pause
- **Rest tokens:** you earn 1 for every full 7-day streak (max 2 banked).
  Spending one before the day ends marks the day as **rest**: the streak is
  kept, no XP, no penalty.
- **Pause mode** (sick, injured, travelling): pick a date range. Those days
  don't count, the streak is frozen, and coming back follows the deload
  suggestion rules.
- **Per-objective injury toggle:** turn off one objective for a while (e.g.
  knee → squats off). The quest counts as complete without it, the streak is
  kept, and that objective's XP is lost for those days.

### 6.3 Streak
Consecutive quest days with status **completed** or **rest**. Paused days are
skipped (they neither break nor extend the streak). Current and best streak
are both shown.

### 6.4 Penalty Quest
A missed day (status **failed**) has consequences. There are three levels,
chosen in Settings:

| Mode | On a missed day |
|---|---|
| **Gentle** | The streak resets. That's all. |
| **Standard** (default) | The streak resets, and the next day shows a **Penalty Quest**: one extra task (a hard variant from the challenge pool, scaled at 1.5× its current step). It's mandatory for "completed" that day. |
| **Hardcore** | Like Standard, plus you lose XP equal to the missed day's quest XP (you can't drop below your current level's floor). |

Penalties only start after the Awakening week. Never more than one Penalty
Quest at a time (penalties don't stack).

---

## 7. Gamification

- **XP:** per completed objective (`25`), full quest bonus (`+50`), challenge
  (`+30`), penalty quest (`+20`), overflow (`+1` per extra 10 reps or extra
  km, capped), streak multiplier (`+2 %` per 7-day block, max `+20 %`).
  All values are config.
- **Level curve:** `xp_to_next(L) = round(100 × L^1.4)`. Level-ups show a
  System-style full-screen notification.
- **Stats** (cosmetic, derived from lifetime totals, so nothing extra is
  stored): **STR** (push-ups, squats), **VIT** (sit-ups, holds),
  **AGI** (run distance, pace), **END** (streak, time-trial PRs),
  **SEN** (consistency: share of days logged before the evening reminder).
- **Rank** (capability, re-checked each day, never goes down; it records the
  best ever):
  | Rank | Requirement (sustained for 7 quest days) |
  |---|---|
  | E | Starting rank |
  | D | All rep objectives ≥ 50/day, run ≥ 3 km |
  | C | Full 100/100/100, run ≥ 5 km |
  | B | **Full quest** (100/100/100 + 10 km) |
  | A | Full quest with every rep objective at ≤ 5 sets (s ≥ 20) |
  | S | Full quest completed on 100 quest days (lifetime) |
- **Achievements / titles** (v1: a small set): first full quest, 30-day
  streak, 10,000 lifetime push-ups, sub-5-minute 100 push-ups, etc. The
  chosen title shows on the Status screen.

---

## 8. Screens (mobile-first)

Dark "System window" look: deep navy/black, cold blue accents, panel frames,
monospaced numbers. Built with shadcn/ui components and themed (§10.2).
One-handed: main actions sit in the bottom half of the screen.

1. **Welcome:** *Create account* / *Sign in with passkey*. Nothing else.
2. **Onboarding** (stepper): display name → timezone (auto-detected) →
   health disclaimer → **assessment** (max push-ups, sit-ups, squats;
   comfortable run distance; or "I don't know yet" → lowest tier) →
   equipment → Awakening on/off → reminder times + **push permission** →
   **install prompt** (Android: native prompt; iOS: instructions).
3. **Quest (home):** "DAILY QUEST" panel with each objective: progress bar,
   `63 / 100`, set pips, tap to log. Countdown to reset. Challenge card.
   Penalty card (if any). Quick feedback (Easy/Good/Hard) after completing.
   A completion animation when all are done.
4. **Objective sheet** (bottom sheet): set pips, custom log, *Start timed
   set*, today's entries with undo, today's metrics (active time, pace).
5. **Timed set / hold / run stopwatch:** full-screen timers (§5).
6. **Progress:**
   - Calendar heatmap (quest completion, colored by status).
   - Per objective: daily total (bar), set size / tier over time (step line),
     **pace & fastest-set trend (line)**, **fastest 100 (line)**,
     daily active time (bar).
   - Run: distance (bar), pace (line).
   - Holds: total hold time per challenge.
   - PR list and lifetime totals ("12,340 push-ups").
   - Range selector: 7 d / 30 d / 90 d / all.
7. **Status (Player):** level and XP bar, rank badge, stats, title,
   achievements, streak and rest tokens.
8. **Settings:** reminders, reset hour, units, penalty mode, equipment,
   progression (view/move tiers, re-test), injury toggles, pause mode,
   **passkeys** (list / rename / add / remove), **signed-in devices**
   (list / revoke), *link a new device*, export data (JSON), delete account,
   sign out.

Navigation: bottom tab bar: **Quest · Progress · Status · Settings**.

---

## 9. Accounts, passkeys & sessions

### 9.1 Registration
1. The user enters a **display name** (not unique, not a login identifier).
2. The server makes a random **user handle** (UUID). The registration
   ceremony requires a **resident/discoverable key** and **user
   verification** (fingerprint, face or device PIN).
3. The credential is stored, the session starts, and onboarding begins.
4. There are no usernames or emails. A passkey *is* the account.

### 9.2 Sign-in
- **Usernameless** (discoverable credentials): one "Sign in with passkey"
  button. The OS shows the account picker and the biometric prompt.
- **Conditional UI** (passkey autofill) where supported.
- Cross-device sign-in (QR code, phone as authenticator) comes free from the
  browser/OS.

### 9.3 Multiple devices & recovery
- **Synced passkeys** (iCloud Keychain, Google Password Manager, 1Password,
  …) cover most device changes with no work on our side.
- **Add passkey** while signed in (e.g. a hardware key as backup).
- **Link a new device:** a signed-in device creates a one-time code/QR
  (valid 10 min). The new device opens the link and registers its own
  passkey on the same account.
- **Remove passkey:** needs step-up; the last passkey can't be removed.
- **Recovery:** strict. If every passkey is lost, the account is lost.
  Onboarding and Settings strongly nudge adding a second passkey or using a
  synced passkey provider.

### 9.4 Sessions
- **session-guard** (Postgres store): opaque rotating tokens in an
  `HttpOnly; Secure; SameSite=Lax` cookie, reuse detection, and risk
  scoring with **step-up = passkey assertion**.
- Long-lived sessions (sliding **90 days**) because this is a "phone app"
  that should never ask you to sign in.
- Step-up (fresh user verification within 5 min) is required for: removing a
  passkey, creating a device link, revoking other sessions, exporting data,
  deleting the account.
- The SPA is served by the backend (**same origin**): no CORS, and the
  WebAuthn RP ID equals the app domain (`localhost` in dev).
- All mutating requests use JSON plus `SameSite` plus an `Origin` header
  check (CSRF).

---

## 10. Architecture

### 10.1 Monorepo layout

```
/
├─ Cargo.toml                 # Rust workspace
├─ package.json, pnpm-workspace.yaml
├─ justfile                   # dev, test, lint, gen-client, db tasks
├─ compose.yaml               # local Postgres 18
├─ crates/
│  ├─ domain/                 # pure logic: progression, prescriptions, XP,
│  │                          #   rank, streak, challenge picking, metrics
│  └─ server/                 # axum + rovo binary (API, auth, scheduler,
│     ├─ migrations/          #   push, static SPA serving)
│     └─ src/
├─ apps/
│  └─ web/                    # React PWA
├─ packages/
│  └─ api-client/             # TS client generated from rovo's OpenAPI spec
└─ docs/
   └─ SPEC.md
```

### 10.2 Frontend
| Concern | Choice |
|---|---|
| Framework | **React 19 + Vite + TypeScript** |
| UI kit | **shadcn/ui** (Radix + Tailwind CSS v4), themed to the System look |
| Charts | **shadcn/ui Charts** (built on Recharts), so they match the theme |
| Routing | TanStack Router (file-based, type-safe) |
| Server state | TanStack Query + `openapi-fetch` with types from `openapi-typescript` |
| Offline store / queue | IndexedDB via Dexie |
| PWA | `vite-plugin-pwa` in **injectManifest** mode (custom service worker for push + notification clicks; Workbox precaching of the app shell) |
| Animations | Motion (level-up and completion effects), with `prefers-reduced-motion` respected |
| Device APIs | WebAuthn, Push API + Notifications, Badging API (remaining objectives on the app icon), Screen Wake Lock, Vibration |
| Testing | Vitest (units), **Playwright with a CDP virtual authenticator** (end-to-end passkey flows) |

### 10.3 Backend
| Concern | Choice |
|---|---|
| HTTP | **axum 0.8 + rovo** (doc-comment OpenAPI; Scalar UI at `/api/docs` in dev) |
| DB | **PostgreSQL 18** + `sqlx` (compile-time checked queries, embedded migrations) |
| Passkeys | `webauthn-rs` (passkey + discoverable/conditional-UI support) |
| Sessions | `session-guard` (`axum`, `aide`, `postgres` features) |
| Web Push | `web-push` crate (VAPID), payload encryption per RFC 8291 |
| Time | `jiff` (timezones, DST) |
| Scheduler | In-process tokio task, ticking every 60 s; jobs claimed with `FOR UPDATE SKIP LOCKED` so it stays correct with more than one replica |
| Static files | The built SPA embedded in the binary (`rust-embed`), SPA fallback to `index.html`, immutable caching for hashed assets |
| Observability | `tracing` + JSON logs, `/healthz` and `/readyz`, Sentry-compatible error reporting (works with Rustrak) |
| Config | Env vars (`DATABASE_URL`, `RP_ID`, `RP_ORIGIN`, `VAPID_*`, `SESSION_*`) |
| Testing | Domain unit tests + `proptest`; API integration tests with `#[sqlx::test]`; WebAuthn tests with a software authenticator |

One binary serves `/api/*` and the PWA. One container plus Postgres: a good
fit for A-Line.

### 10.4 Data model (Postgres)

```
users            id uuid pk, user_handle bytea unique, display_name, timezone,
                 reset_hour smallint, units, penalty_mode, awakening_started_on,
                 equipment text[], created_at, deleted_at
passkeys         id uuid pk, user_id fk, credential_id bytea unique,
                 passkey jsonb (webauthn-rs Passkey), name, created_at, last_used_at
webauthn_states  id uuid pk, kind, state jsonb, user_id?, expires_at   # ceremony state, 5 min TTL
device_links     code_hash bytea pk, user_id, expires_at, used_at
(session-guard tables via its migrations)

objective_tiers  user_id, objective, tier smallint, changed_at, reason   # history = audit trail
                 (current tier = latest row per objective)
assessments      id, user_id, objective, max_value, taken_at
quest_days       user_id, date, status (open|completed|failed|rest|paused),
                 prescription jsonb (frozen), challenge_id?, challenge_target?,
                 penalty jsonb?, feedback (easy|good|hard)?, xp_awarded,
                 finalized_at, pk(user_id, date)
log_entries      id uuid pk (client UUIDv7), user_id, quest_date, kind
                 (objective|challenge|penalty), ref (pushups|…|challenge_id),
                 amount int (reps | metres | seconds), started_at?, ended_at?,
                 occurred_at, rep_offsets_ms int[]? (tap-to-count),
                 backfilled bool, created_at, deleted_at
challenges       id, slug, name, type (reps|hold|timer|time_trial), unit,
                 ladder int[], equipment?, unlock jsonb
challenge_progress user_id, challenge_id, step
player           user_id pk, xp bigint, level, rank, best_rank, streak_current,
                 streak_best, rest_tokens, title?
achievements     user_id, slug, earned_at
push_subscriptions id, user_id, endpoint unique, p256dh, auth, user_agent,
                 created_at, last_success_at, failures
reminders        user_id, kind (morning|evening|reset_summary), local_time,
                 enabled, next_fire_at timestamptz   # indexed; scheduler scans this
pauses           user_id, from_date, to_date, reason
objective_toggles user_id, objective, disabled_from, disabled_to?
```

Derived numbers (stats, PRs, charts) are computed with SQL over
`log_entries` + `quest_days`. A cached `records` table only if needed for
performance.

### 10.5 API (rovo, all under `/api`, JSON)

**Auth**
| Method & path | Purpose |
|---|---|
| `POST /auth/register/start` · `/finish` | Create account + first passkey |
| `POST /auth/login/start` · `/finish` | Discoverable passkey sign-in |
| `POST /auth/step-up/start` · `/finish` | Fresh user verification |
| `POST /auth/logout` | |
| `GET /me` | Current user + player summary |
| `GET /passkeys` · `PATCH /passkeys/{id}` · `DELETE /passkeys/{id}`* | Manage passkeys |
| `POST /passkeys/add/start` · `/finish` | Add another passkey |
| `POST /device-links`* · `POST /device-links/{code}/start` · `/finish` | Link a new device |
| `GET /sessions` · `DELETE /sessions/{id}`* | Signed-in devices |

**Quest & logging**
| Method & path | Purpose |
|---|---|
| `GET /quests/today` | Today's quest: prescriptions, progress, challenge, penalty, reset time |
| `GET /quests?from=&to=` | Calendar range |
| `PUT /logs/{id}` | Idempotent create/update of a log entry |
| `DELETE /logs/{id}` | Tombstone |
| `PUT /quests/{date}/feedback` | Easy / Good / Hard |
| `POST /quests/today/rest` | Spend a rest token |
| `POST /challenges/today/reroll` | |
| `GET /progression` · `PUT /progression/{objective}` | View / manually set tier |
| `POST /progression/{objective}/suggestion/{accept\|decline}` | Deload suggestions |
| `POST /assessments` | Max test → tier suggestion |
| `POST /pauses` · `DELETE /pauses/{id}` · `PUT /objectives/{o}/toggle` | Pause / injury |

**Progress & player**
| Method & path | Purpose |
|---|---|
| `GET /stats/history?objective=&range=` | Series for charts (totals, tier, pace, active time, fastest 100) |
| `GET /stats/records` | PRs |
| `GET /stats/totals` | Lifetime totals |
| `GET /player` | Level, XP, rank, stats, achievements, streak |

**Settings, push, account**
| Method & path | Purpose |
|---|---|
| `GET /settings` · `PUT /settings` | Timezone, reset hour, units, penalty mode, equipment, rest timer |
| `GET /reminders` · `PUT /reminders` | |
| `GET /push/vapid-key` · `POST /push/subscriptions` · `DELETE /push/subscriptions/{id}` | |
| `GET /account/export`* · `DELETE /account`* | |

\* needs step-up.

Errors: RFC 9457 `application/problem+json`, documented per endpoint through
rovo's `# Responses`. The OpenAPI JSON is the source for
`packages/api-client` (`just gen-client`). CI fails if the generated client
is out of date.

---

## 11. Reminders (Web Push)

| Reminder | Default | Sent when |
|---|---|---|
| **Morning quest** | 08:00 | "Daily Quest has arrived." Lists today's prescription. |
| **Evening warning** | 20:00 | Only if the quest is incomplete. Says what's left ("40 push-ups, 3.5 km remaining"). |
| **Final warning** | 1 h before reset (off by default) | Only if incomplete. |
| **Day summary** | at reset (off by default) | Completed/failed, XP, promotions. |
| **Promotion / level-up** | on event | Sent only if the app isn't open in the foreground. |

- Each reminder stores a `next_fire_at` (UTC) computed from local time, and
  it's recomputed after each send or settings change. The scheduler sends
  the due rows.
- Quiet hours follow from the reminder times; nothing is sent outside them.
- Tapping a notification opens the Quest screen (or the relevant screen).
- Subscriptions that return 404/410 are removed. After repeated failures one
  is disabled, and the app shows a "notifications are off" banner the next
  time it opens.
- The app badge (Badging API) shows how many objectives are left. It's
  updated on every sync and by the service worker on push.
- iOS: permission can only be asked from a user gesture in the **installed**
  app. Onboarding and Settings guide this.

---

## 12. Non-functional requirements

- **Performance:** first load < 150 KB JS gzipped for the Quest route
  (charts code-split into Progress); logging a set feels instant (optimistic
  UI); API p95 < 100 ms.
- **Offline:** app shell, today's quest and logging all work offline;
  Progress shows cached data with a "stale" marker.
- **Installability:** passes Chrome's install criteria; manifest with
  maskable icons, `display: standalone`, portrait, theme color, shortcuts
  ("Log push-ups", "Start run").
- **Accessibility:** WCAG 2.2 AA contrast in the dark theme, touch targets
  ≥ 44 px, screen-reader labels on pips and timers, reduced motion.
- **Privacy:** no third-party trackers or analytics; only the minimum data
  needed; full JSON export; hard delete on account deletion.
- **Safety:** health disclaimer at onboarding; sharp jumps are prevented by
  the ladders; deload suggestions; pause and injury modes.
- **Security:** passkeys only; session-guard; strict CSP (no inline
  scripts); rate limits on auth endpoints; WebAuthn origin/RP checks; all
  ceremony state is server-side with a TTL.
- **i18n:** English only in v1, with strings extracted so other languages
  (e.g. Dutch) can be added later.

---

## 13. Hosting assumptions (details later)

Designed now so deployment is easy later:
- One container image (multi-stage: pnpm build → cargo build → distroless).
- A-Line managed **PostgreSQL** with dynamic credentials via env vars;
  migrations run at startup (or as a separate migrate role, decided at
  hosting time).
- Needs: a custom domain with HTTPS (WebAuthn and push both need a secure
  origin, and the RP ID is tied to the domain, so **pick the final domain
  before real users register**). VAPID keys and the session secret go in
  secrets.
- Stateless app, so more than one replica is safe (the scheduler uses
  SKIP LOCKED).

---

## 14. Roadmap / milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Scaffolding | Workspace, Postgres compose, rovo server with `/healthz`, React+shadcn shell, generated client, CI (fmt, clippy, tests, lint) |
| M1 | Passkey accounts | Register, sign in, step-up, multiple passkeys, sessions, device linking. Playwright passkey e2e passes |
| M2 | Quest core | Domain progression crate, onboarding assessment, quest day lifecycle, one-tap logging, undo, backfill |
| M3 | PWA & offline | Manifest, service worker, offline queue, install flows (Android/iOS) |
| M4 | Timing | Timed sets, tap-to-count, rest timer, run stopwatch, hold timer, derived metrics |
| M5 | Reminders | Push subscriptions, scheduler, all reminder types, badge |
| M6 | Progress | Charts, heatmap, PRs, totals |
| M7 | Game layer | XP/levels, rank, stats, achievements, Awakening unlocks, challenges, penalties, rest tokens, pause/injury |
| M8 | Polish | Visual design pass, animations, a11y audit, perf budget |
| — | Hosting | A-Line deploy (separate spec) |

**Later / v2 ideas:** Strava import for runs; motion-sensor or camera rep
counting; GPS runs (if PWA background location improves); weekly "emergency
quests"; friends/parties; Dutch translation; Apple Watch/Wear OS shortcuts.

---

## 15. Open questions (need a decision)

| # | Question | Proposal |
|---|---|---|
| Q1 | Volume ramp | ✅ **Decided:** ramp toward 100 (§4.1) |
| Q2 | Awakening week | ✅ **Decided:** staged unlock, skippable at onboarding (§4.3) |
| Q3 | Recovery when every passkey is lost | ✅ **Decided:** strict passkeys-only, with a strong nudge to add a 2nd passkey / use a synced provider |
| Q4 | Default penalty mode | ✅ **Decided:** Standard (§6.4) |
| Q5 | **App name** (affects manifest, RP display name, domain). | TBD, avoid trademarked names from the series |
| Q6 | **Rest days:** earned rest tokens (§6.2) or a fixed weekly rest day? | Earned tokens |
| Q7 | **Run tracking:** manual distance + stopwatch in v1 is OK (no GPS)? | Yes |
