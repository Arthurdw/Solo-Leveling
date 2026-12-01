# syntax=docker/dockerfile:1

# 1. The web app (apps/web/dist), embedded into the server binary at compile time.
FROM node:24-bookworm-slim AS web
RUN npm install -g pnpm@12.15.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY apps/web apps/web
RUN pnpm --filter web build

# 2. The server. Migrations are embedded too, so the image needs nothing else.
FROM rust:1-bookworm AS server
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY --from=web /src/apps/web/dist apps/web/dist
RUN cargo build --release --locked -p server \
  && cp target/release/daily-quest /daily-quest

# 3. Runtime: glibc, CA roots, non-root.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=server /daily-quest /daily-quest
ENV HOST=0.0.0.0 \
    PORT=8080 \
    RUST_LOG=info,sqlx=warn
EXPOSE 8080
ENTRYPOINT ["/daily-quest"]
