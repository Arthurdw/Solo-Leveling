-- Reminders the user set themselves keep their time; the others follow the reset hour.
ALTER TABLE reminders ADD COLUMN customized boolean NOT NULL DEFAULT false;
-- Defaults always fall on the hour, so an off-the-hour time must have been chosen by the user.
UPDATE reminders SET customized = true WHERE local_minute % 60 <> 0;
-- Defaults were written once, often before onboarding set the real reset hour: realign them.
UPDATE reminders r SET local_minute = ((u.reset_hour + 23) % 24) * 60
    FROM users u WHERE u.id = r.user_id AND r.kind = 'final' AND NOT r.customized;
UPDATE reminders r SET local_minute = u.reset_hour * 60
    FROM users u WHERE u.id = r.user_id AND r.kind = 'summary' AND NOT r.customized;
