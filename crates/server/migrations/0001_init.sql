-- Daily Quest schema (spec §10.4). session-guard keeps its own tables and migrations.

CREATE TABLE users (
    id                  uuid PRIMARY KEY,
    display_name        text NOT NULL,
    timezone            text NOT NULL DEFAULT 'UTC',
    reset_hour          smallint NOT NULL DEFAULT 4 CHECK (reset_hour BETWEEN 0 AND 23),
    units               text NOT NULL DEFAULT 'metric',
    penalty_mode        text NOT NULL DEFAULT 'standard',
    equipment           text[] NOT NULL DEFAULT '{}',
    rest_timer_seconds  integer NOT NULL DEFAULT 90,
    awakening_start     date,
    -- Last time a long break triggered deload suggestions.
    break_checked_at    timestamptz,
    onboarded_at        timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE passkeys (
    id             uuid PRIMARY KEY,
    user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    credential_id  bytea NOT NULL UNIQUE,
    passkey        jsonb NOT NULL,
    name           text NOT NULL,
    backed_up      boolean NOT NULL DEFAULT false,
    created_at     timestamptz NOT NULL DEFAULT now(),
    last_used_at   timestamptz
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- Server-side WebAuthn ceremony state, 5 minute TTL.
CREATE TABLE webauthn_states (
    id          uuid PRIMARY KEY,
    kind        text NOT NULL,
    state       jsonb NOT NULL,
    user_id     uuid,
    data        jsonb NOT NULL DEFAULT '{}',
    expires_at  timestamptz NOT NULL
);
CREATE INDEX webauthn_states_expiry ON webauthn_states (expires_at);

CREATE TABLE device_links (
    code_hash   bytea PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    used_at     timestamptz
);

-- Tier history; the current tier is the latest row per objective.
CREATE TABLE objective_tiers (
    id          bigserial PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    objective   text NOT NULL,
    tier        smallint NOT NULL,
    changed_on  date NOT NULL,
    changed_at  timestamptz NOT NULL DEFAULT now(),
    reason      text NOT NULL
);
CREATE INDEX objective_tiers_user ON objective_tiers (user_id, objective, id DESC);

-- Pending deload suggestions (one per objective).
CREATE TABLE tier_suggestions (
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    objective   text NOT NULL,
    from_tier   smallint NOT NULL,
    to_tier     smallint NOT NULL,
    reason      text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, objective)
);

CREATE TABLE assessments (
    id          uuid PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    objective   text NOT NULL,
    max_value   integer NOT NULL,
    taken_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE quest_days (
    user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    date              date NOT NULL,
    status            text NOT NULL DEFAULT 'open',
    starts_at         timestamptz NOT NULL,
    ends_at           timestamptz NOT NULL,
    -- Incomplete days are finalized once the backfill window closes.
    finalize_after    timestamptz NOT NULL,
    awakening_day     smallint,
    prescription      jsonb NOT NULL,
    challenge_slug    text,
    challenge_target  integer,
    rerolls_used      integer NOT NULL DEFAULT 0,
    penalty_slug      text,
    penalty_target    integer,
    feedback          text,
    xp_awarded        integer NOT NULL DEFAULT 0,
    finalized_at      timestamptz,
    PRIMARY KEY (user_id, date)
);
CREATE INDEX quest_days_due ON quest_days (ends_at) WHERE finalized_at IS NULL;

CREATE TABLE log_entries (
    id              uuid PRIMARY KEY,
    user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    quest_date      date NOT NULL,
    kind            text NOT NULL,
    target_ref      text NOT NULL,
    amount          integer NOT NULL CHECK (amount >= 0),
    occurred_at     timestamptz NOT NULL,
    started_at      timestamptz,
    ended_at        timestamptz,
    rep_offsets_ms  integer[],
    walked          boolean NOT NULL DEFAULT false,
    backfilled      boolean NOT NULL DEFAULT false,
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz
);
CREATE INDEX log_entries_day ON log_entries (user_id, quest_date) WHERE deleted_at IS NULL;
CREATE INDEX log_entries_last ON log_entries (user_id, occurred_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE challenge_progress (
    user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    slug     text NOT NULL,
    step     integer NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, slug)
);

CREATE TABLE player (
    user_id          uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    xp               bigint NOT NULL DEFAULT 0,
    rank             text NOT NULL DEFAULT 'E',
    best_rank        text NOT NULL DEFAULT 'E',
    streak_current   integer NOT NULL DEFAULT 0,
    streak_best      integer NOT NULL DEFAULT 0,
    rest_tokens      integer NOT NULL DEFAULT 0,
    full_quest_days  integer NOT NULL DEFAULT 0,
    title            text
);

CREATE TABLE achievements (
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    slug       text NOT NULL,
    earned_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, slug)
);

CREATE TABLE system_events (
    id          uuid PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind        text NOT NULL,
    title       text NOT NULL,
    body        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    seen_at     timestamptz
);
CREATE INDEX system_events_unseen ON system_events (user_id) WHERE seen_at IS NULL;

CREATE TABLE push_subscriptions (
    id               uuid PRIMARY KEY,
    user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    endpoint         text NOT NULL UNIQUE,
    p256dh           text NOT NULL,
    auth             text NOT NULL,
    user_agent       text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    last_success_at  timestamptz,
    failures         integer NOT NULL DEFAULT 0
);

CREATE TABLE reminders (
    user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind          text NOT NULL,
    local_minute  integer NOT NULL CHECK (local_minute BETWEEN 0 AND 1439),
    enabled       boolean NOT NULL,
    next_fire_at  timestamptz,
    PRIMARY KEY (user_id, kind)
);
CREATE INDEX reminders_due ON reminders (next_fire_at) WHERE enabled;

CREATE TABLE pauses (
    id          uuid PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    from_date   date NOT NULL,
    to_date     date NOT NULL,
    reason      text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (to_date >= from_date)
);

CREATE TABLE objective_toggles (
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    objective  text NOT NULL,
    disabled   boolean NOT NULL,
    PRIMARY KEY (user_id, objective)
);

CREATE TABLE app_secrets (
    key    text PRIMARY KEY,
    value  text NOT NULL
);
