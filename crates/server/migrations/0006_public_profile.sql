-- A shared profile can also be public: other players open it from the leaderboard.
-- Without this it stays link-only (whoever has the share link).
ALTER TABLE users ADD COLUMN profile_public boolean NOT NULL DEFAULT false;
