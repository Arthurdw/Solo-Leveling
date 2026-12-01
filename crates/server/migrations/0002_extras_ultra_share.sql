-- Optional extras, ultra quests and the shareable public profile.

-- Per-user extras config. `weekdays` is a bitmask: bit 0 = Monday .. bit 6 = Sunday.
CREATE TABLE user_extras (
    user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    slug            text NOT NULL,
    enabled         boolean NOT NULL DEFAULT false,
    weekdays        smallint NOT NULL DEFAULT 0 CHECK (weekdays BETWEEN 0 AND 127),
    target_seconds  integer NOT NULL CHECK (target_seconds BETWEEN 10 AND 3600),
    PRIMARY KEY (user_id, slug)
);

-- `extras` snapshots the extras scheduled for the day: [{"slug": "plank", "target": 120}].
ALTER TABLE quest_days
    ADD COLUMN extras         jsonb   NOT NULL DEFAULT '[]',
    ADD COLUMN ultra          boolean NOT NULL DEFAULT false,
    ADD COLUMN ultra_complete boolean NOT NULL DEFAULT false;

-- Null = sharing off.
ALTER TABLE users ADD COLUMN share_slug text;
CREATE UNIQUE INDEX users_share_slug ON users (share_slug) WHERE share_slug IS NOT NULL;
