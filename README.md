# Daily Quest

**100 push-ups, 100 sit-ups, 100 squats and a 10 km run, every day.** Daily Quest turns that daily quest
into a program you can actually reach. It starts where you are, splits each day into sets and grows them
with you until you do the full quest.

It's a mobile-first PWA: install it, log a set with one tap between reps, and it keeps working offline.
Accounts are passkeys only, with no email and no password.

<p align="center">
  <img src="docs/screenshots/quest.png" width="250" alt="Today's quest: push-ups, sit-ups and squats split into sets, with the run below and a reset countdown">
  &nbsp;
  <img src="docs/screenshots/progress.png" width="250" alt="Progress page with a month calendar of cleared quest days">
  &nbsp;
  <img src="docs/screenshots/status.png" width="250" alt="Status screen: player level, rank, title, streak and rest tokens">
</p>

The look borrows from a game "System" window: dark panels, cyan glow, corner brackets. All copy, art and
names are original.

## How it works

- **The System sets the quest.** A short test during onboarding puts each objective on its own ladder.
  Push-ups, sit-ups and squats climb by set size (`2, 3, 4 … 20, 25, 34, 50, 100`), up to 100 reps a day
  in at most 10 sets. The run climbs from 1 km to 10 km.
- **It moves you up when you're ready.** Three clean days at a tier earns a promotion (seven days for the
  run, which ramps more slowly on purpose). A hard stretch or a long break brings a *suggested* deload,
  never a forced one.
- **Ease in.** New accounts get a 7-day Awakening that adds one objective at a time. You can skip it.
- **Every rep counts.** Sets are guidance; the daily total is what completes an objective. A quest day
  resets at 04:00 your time, so late-night sets still count for today.
- **Stakes.** XP and levels for showing up, rank E to S for what you can do, streaks, rest tokens and an
  optional daily challenge. Miss a day and a Penalty Quest waits tomorrow. Gentle and Hardcore modes are in
  Settings.
- **Extras.** Optional core holds and stretches, planned by the System. They add XP and never break a
  streak.

## Screens

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/welcome.png" width="200" alt="Welcome screen listing the four daily tasks"><br><sub>Sign up with a passkey</sub></td>
    <td align="center"><img src="docs/screenshots/onboarding.png" width="200" alt="Onboarding asks for a max set of each exercise and a comfortable run distance"><br><sub>A short test sets your start</sub></td>
    <td align="center"><img src="docs/screenshots/log.png" width="200" alt="Logging sheet for push-ups with one-tap set buttons and today's entries"><br><sub>One tap per set</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/charts.png" width="200" alt="Daily totals and set size over time for push-ups"><br><sub>Totals and set size over time</sub></td>
    <td align="center"><img src="docs/screenshots/achievements.png" width="200" alt="Achievements list with earned dates and how many hunters have each"><br><sub>Achievements and titles</sub></td>
    <td align="center"><img src="docs/screenshots/leaderboard.png" width="200" alt="Leaderboard with a top-three podium and ranked list"><br><sub>Opt-in leaderboard</sub></td>
  </tr>
</table>

## Features

- Installable PWA that works offline: logs queue on the phone and sync when you're back online.
- Passkey sign-in (WebAuthn), with extra devices linked by QR code.
- Timed sets, run logging with pace, hold timers for challenges and extras.
- Progress: quest calendar, per-objective charts, personal records and lifetime totals.
- Status: level, rank, stats (STR, VIT, AGI, END, SEN), streaks and achievements.
- Web push reminders when the quest arrives and when time runs short.
- Leaderboard and public profiles, both opt-in.
- Self-hosted as a single container next to Postgres.

## Stack

- **Server:** Rust (axum + rovo), Postgres via sqlx, WebAuthn, web push. One binary serves `/api/*` and the
  built web app; migrations are embedded and run on start.
- **Web:** React 19, TanStack Router and Query, Tailwind v4, shadcn/ui, recharts.
- **Domain:** the progression, XP, rank and streak rules live in a pure crate (`crates/domain`) with unit
  and property tests.

```
crates/domain   progression, prescriptions, XP, rank, streaks (no I/O)
crates/server   axum + rovo binary: API, auth, scheduler, push, static files
apps/web        React PWA
deploy          A-Line IaC
docs            spec and API notes
```

## Development

Needs Rust (1.85+, edition 2024) with [cargo-watch](https://github.com/watchexec/cargo-watch), Node with pnpm,
Docker and [just](https://github.com/casey/just).

```sh
pnpm install
cp .env.example .env   # optional, the defaults work locally
just dev               # Postgres + API on :3000 + Vite on :5173
```

Open http://localhost:5173. Passkeys work on `localhost` without HTTPS.

| Recipe | What it does |
| --- | --- |
| `just dev` | Postgres, the API (restarts on Rust changes) and Vite with hot reload |
| `just preview` | Builds the web app once and serves app and API on :3000, like production |
| `just check` | The CI checks: rustfmt, clippy, tests, oxlint and the TypeScript type check |
| `just db-reset` | Drops all local data |

`just --list` shows the rest.

## Running it

The [Dockerfile](Dockerfile) builds one image with the web app and migrations inside. It listens on 8080
and needs a Postgres database.

```sh
docker build -t daily-quest .
docker run -p 8080:8080 \
  -e DATABASE_URL=postgres://user:pass@db:5432/daily_quest \
  -e RP_ORIGIN=https://quest.example.com \
  -e TRUST_PROXY=true \
  daily-quest
```

All settings are environment variables, documented in [.env.example](.env.example). Passkeys and push
need HTTPS everywhere except `localhost`, and passkeys are bound to the host in `RP_ORIGIN`, so pick the
final domain before people sign up.

[deploy/](deploy) holds the A-Line IaC for the hosted instance.

## Docs

- [docs/SPEC.md](docs/SPEC.md): product and technical spec, including the full progression rules
- [docs/API.md](docs/API.md): HTTP API

## License

[MIT](LICENSE)
