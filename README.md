# Daily Quest

A mobile-first, installable PWA that turns the "100 push-ups, 100 sit-ups, 100 squats, 10 km run, every day"
daily quest into a progressive program you can actually reach. It starts at your level, splits the work into
sets that add up over the day and grows them with you. Sign-in is passkeys only.

The UI borrows the feel of a game "System" window. All copy, art and names are original.

## Stack

- **Server:** Rust (axum + rovo), Postgres via sqlx, passkeys via WebAuthn, web push. One binary serves
  `/api/*` and the built PWA.
- **Web:** React 19, TanStack Router and Query, Tailwind v4, shadcn/ui, recharts.

## Development

Needs Rust (1.85+, edition 2024), Node with pnpm, Docker and [just](https://github.com/casey/just).

```sh
pnpm install
cp .env.example .env   # optional, the defaults work locally
just dev               # Postgres + API on :3000 + Vite on :5173
```

`just --list` shows the other recipes (`check`, `preview`, `release`, ...). Migrations run on start.

## Configuration

All settings are environment variables; see [.env.example](.env.example). In production set `DATABASE_URL`,
`RP_ORIGIN` to the public `https://` origin and `TRUST_PROXY=true` behind a reverse proxy.

## Docs

- [docs/SPEC.md](docs/SPEC.md): product and technical spec
- [docs/API.md](docs/API.md): API overview

## License

[MIT](LICENSE)
