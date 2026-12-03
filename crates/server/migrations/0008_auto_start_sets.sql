-- Start the next timed set on its own when the rest timer runs out.
ALTER TABLE users ADD COLUMN auto_start_sets boolean NOT NULL DEFAULT true;
