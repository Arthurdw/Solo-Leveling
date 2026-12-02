# Deploying to A-Line

This folder is the A-Line IaC for Daily Quest: one project, `daily-quest`, on
the `germany` cluster, with two apps.

| App | What |
| --- | --- |
| `postgres` | Postgres 18, one instance, database `daily_quest`, nightly backup kept 14 days. |
| `web` | The [Dockerfile](../Dockerfile) build: the Rust server with the web app and migrations embedded. Rebuilt and rolled out on every push to `main`. |

## First setup

1. In the A-Line console, link this repository as a project: repository
   `Arthurdw/Solo-Leveling`, branch `main`, path `deploy`.
2. Confirm the held change that makes the `app` role owner of the
   `daily_quest` database. The server runs its migrations at startup and
   needs to own the schema.
3. Verify `arthurdw.com` (or just `quest.arthurdw.com`) on the console's
   Domains page, then add the CNAME the `web` app's domain list shows for
   `quest.arthurdw.com`. Keep it DNS only (not proxied) in Cloudflare so the
   certificate can be issued over HTTP.
4. The first push builds `web` and serves it on `https://quest.arthurdw.com`.

## Configuration

`web` reads everything from its environment (see
[`.env.example`](../.env.example)):

- `DATABASE_URL` is a leased credential of the `app` role. It connects
  directly, not through the pooler, because sqlx holds a session advisory
  lock while it migrates.
- `RP_ORIGIN` is `https://quest.arthurdw.com`. Passkeys are bound to that
  host: moving to another domain later invalidates every registered passkey.
- The VAPID key for push notifications is generated on first start and kept
  in the database. Set `VAPID_PRIVATE_KEY` (as an external value) only to
  pin a key of your own.

