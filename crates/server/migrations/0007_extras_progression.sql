-- Extras are scheduled by the System instead of on chosen weekdays: each one builds up from one
-- short session a week to more sessions and longer holds as the player keeps it up.
ALTER TABLE user_extras
    DROP COLUMN weekdays,
    DROP COLUMN target_seconds,
    -- Planned one extra session a week and placed first when days fill up.
    ADD COLUMN priority   boolean  NOT NULL DEFAULT false,
    -- Step on the extra's duration ladder (0 = its starting hold).
    ADD COLUMN level      smallint NOT NULL DEFAULT 0 CHECK (level BETWEEN 0 AND 100),
    -- Sessions per week before the priority bonus.
    ADD COLUMN per_week   smallint NOT NULL DEFAULT 1 CHECK (per_week BETWEEN 1 AND 7),
    -- Consecutive fully done and mostly missed weeks.
    ADD COLUMN good_weeks smallint NOT NULL DEFAULT 0 CHECK (good_weeks >= 0),
    ADD COLUMN bad_weeks  smallint NOT NULL DEFAULT 0 CHECK (bad_weeks >= 0),
    -- Weekday (Monday = 0) the sessions are spaced from: the day it was switched on.
    ADD COLUMN anchor     smallint NOT NULL DEFAULT 0 CHECK (anchor BETWEEN 0 AND 6),
    -- Monday of the week the plan above is for; null until its first week starts.
    ADD COLUMN week_of    date;

-- Spread existing extras over the week rather than piling them all on Monday.
UPDATE user_extras SET anchor = mod(abs(hashtext(user_id::text || slug)), 7);

-- Some days offer one extra at double time for triple XP. Players can turn the offers off.
ALTER TABLE users ADD COLUMN extras_double_downs boolean NOT NULL DEFAULT true;
