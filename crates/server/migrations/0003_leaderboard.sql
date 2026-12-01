-- Global leaderboard: players appear by default and can opt out.
ALTER TABLE users ADD COLUMN leaderboard_visible boolean NOT NULL DEFAULT true;
