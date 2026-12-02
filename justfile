set dotenv-load := true

# List recipes.
default:
    @just --list

# Start Postgres (127.0.0.1:5442).
db:
    docker compose up -d db

# Dev mode on http://localhost:5173: hot-reloading app, server restarts on Rust changes.
dev: db
    #!/usr/bin/env bash
    set -uo pipefail
    trap 'trap - EXIT INT TERM; kill 0 2>/dev/null' EXIT INT TERM
    cargo watch -q -w crates -w Cargo.toml -x 'run -p server' &
    pnpm --filter web dev &
    wait -n

# Production-like local run: build the PWA once and serve app + API on :3000.
preview: db web-build
    cargo run -p server

# Run the API server only (pair with `just web` for hot reload).
server: db
    cargo run -p server

# Vite dev server on :5173, proxies /api to :3000.
web:
    pnpm --filter web dev

# Build the PWA into apps/web/dist (embedded by the server in release builds).
web-build:
    pnpm --filter web build

# Release binary with the PWA embedded.
release: web-build
    cargo build -p server --release

# The same checks CI runs: format, lint, type-check and test.
check:
    cargo fmt --all --check
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo test --workspace --locked
    pnpm --filter web lint
    pnpm --filter web exec tsc -b

# Stop Postgres. Data stays in the dq-pg volume.
db-stop:
    docker compose stop db

# Drop all local data.
db-reset:
    docker compose down -v

# Stop everything: the server, its watcher, the Vite dev server and Postgres.
kill:
    -pkill -f '[c]argo-watch.*-p server'
    -pkill -x daily-quest
    -pkill -f '{{justfile_directory()}}/.*[v]ite/bin/vite.js'
    docker compose stop db
