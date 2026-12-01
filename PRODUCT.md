# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Anyone who wants a gamified daily workout habit, open sign-up, at any starting
fitness level. They use the app on their phone at workout time: logging a set
between reps, checking today's quest, reacting to a reminder. Desktop works but
is secondary.

## Product Purpose

Daily Quest turns the "100 push-ups, 100 sit-ups, 100 squats, 10 km run, every
day" daily quest into a progressive program people can actually reach. It
starts at the user's level, splits the day's work into sets that add up, and
grows the sets until the user does the full quest. Success is a user who keeps
showing up daily and climbs toward the full quest without getting hurt.

## Positioning

The System sets the quest and scales it with you. The user does not plan their
training: the System prescribes today's sets from their tiers, promotes them
when they're ready, suggests deloads when they struggle, and keeps them honest
with streaks, ranks and penalty quests, like the daily quest in the anime.

## Operating Context

- Mid-workout logging on a phone: one tap per set, often with tired hands.
- A quest day starts at the user's reset hour (default 04:00 local), so
  late-night sets still count for "today". Yesterday can be backfilled until
  noon.
- Daily reminders arrive as web push. iOS only delivers push to installed
  PWAs, so onboarding pushes installation there.
- New accounts go through a 7-day Awakening that unlocks objectives and
  features gradually.

## Capabilities and Constraints

- **Mobile-first, installable PWA that works offline.** Logging queues offline
  and syncs later. This is a binding constraint.
- Passkey-only accounts (no passwords, no email). Devices can be linked.
- Four objectives (push-ups, sit-ups, squats, run) with per-objective tier
  ladders, promotions, deload suggestions and manual tier control.
- Optional extras (core holds, stretches) planned by the System, with double
  downs. They add XP and never break a streak.
- Player level / XP for consistency, rank E→S for capability, streaks, penalty
  quests, daily challenges.
- Progress charts and a quest calendar; status screen; leaderboard and public
  profiles.
- Self-hosted single container: Rust (axum) server with the React web app
  embedded, Postgres.

Terminology: quest day, Daily Quest, objective, prescription, tier, log entry,
challenge, Penalty Quest, player level / XP, rank. See `docs/SPEC.md` §3.

## Evidence on Hand

- `docs/SPEC.md`: product and technical spec, including the progression rules.
- `docs/API.md`: HTTP API.
- No testimonials, user counts or benchmarks exist. Do not invent them.

## Product Principles

1. The System decides; the user executes. Prescriptions come from the user's
   own history, not from manual planning.
2. Reach the full quest safely. Ramp gradually, never force a deload, ease off
   after breaks.
3. Logging must be faster than the workout. One tap, offline, on a phone.
4. The daily total is what counts. Sets are guidance, every logged rep adds up.
