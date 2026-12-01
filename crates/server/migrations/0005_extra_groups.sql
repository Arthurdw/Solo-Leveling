-- "All on" per extras category. While set, extras added to that category later start enabled.
CREATE TABLE user_extra_groups (
    user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    category  text NOT NULL CHECK (category IN ('core', 'mobility')),
    all_on    boolean NOT NULL DEFAULT false,
    PRIMARY KEY (user_id, category)
);
