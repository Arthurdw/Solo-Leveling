//! Quest-day boundaries in a user's timezone.

use jiff::{Timestamp, ToSpan, civil::Date, tz::TimeZone};

/// The quest day an instant belongs to: the local date, shifted back by the reset hour.
pub fn quest_date(at: Timestamp, tz: &TimeZone, reset_hour: i8) -> Date {
    let local = at.to_zoned(tz.clone());
    let shifted = local.datetime() - (reset_hour as i64).hours();
    shifted.date()
}

/// The instant a quest day starts (its reset hour, local time).
pub fn day_start(date: Date, tz: &TimeZone, reset_hour: i8) -> Timestamp {
    let dt = date.at(reset_hour, 0, 0, 0);
    // `to_ambiguous_zoned(...).compatible()` moves forward over DST gaps.
    tz.to_ambiguous_zoned(dt)
        .compatible()
        .map(|z| z.timestamp())
        .unwrap_or_else(|_| dt.to_zoned(TimeZone::UTC).unwrap().timestamp())
}

/// The instant a quest day ends (= the next day's start).
pub fn day_end(date: Date, tz: &TimeZone, reset_hour: i8) -> Timestamp {
    day_start(date.tomorrow().unwrap_or(date), tz, reset_hour)
}

/// Whether entries can still be added to `date` at `now`: today always, yesterday until
/// 12:00 local on the following calendar day of the reset (i.e. the day after it ended).
pub fn is_editable(date: Date, now: Timestamp, tz: &TimeZone, reset_hour: i8) -> bool {
    let today = quest_date(now, tz, reset_hour);
    if date == today {
        return true;
    }
    if Some(date) != today.yesterday().ok() {
        return false;
    }
    now.to_zoned(tz.clone()).datetime() < today.at(12, 0, 0, 0)
}

pub fn parse_tz(name: &str) -> TimeZone {
    TimeZone::get(name).unwrap_or(TimeZone::UTC)
}

pub fn days_between(a: Date, b: Date) -> i64 {
    (b - a).get_days() as i64
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::date;

    #[test]
    fn late_night_counts_for_previous_day() {
        let tz = TimeZone::get("Europe/Brussels").unwrap();
        let at: Timestamp = "2026-12-02T02:30:00+01:00".parse().unwrap();
        assert_eq!(quest_date(at, &tz, 4), date(2026, 12, 1));
        let at: Timestamp = "2026-12-02T04:00:00+01:00".parse().unwrap();
        assert_eq!(quest_date(at, &tz, 4), date(2026, 12, 2));
    }

    #[test]
    fn boundaries_roundtrip() {
        let tz = TimeZone::get("America/New_York").unwrap();
        for d in [date(2026, 3, 8), date(2026, 11, 1), date(2026, 6, 15)] {
            let s = day_start(d, &tz, 4);
            assert_eq!(quest_date(s, &tz, 4), d);
            let e = day_end(d, &tz, 4);
            assert_eq!(quest_date(e, &tz, 4), d.tomorrow().unwrap());
        }
    }

    #[test]
    fn backfill_window() {
        let tz = TimeZone::get("Europe/Brussels").unwrap();
        let d = date(2026, 12, 1);
        let morning: Timestamp = "2026-12-02T10:00:00+01:00".parse().unwrap();
        let afternoon: Timestamp = "2026-12-02T13:00:00+01:00".parse().unwrap();
        assert!(is_editable(d, morning, &tz, 4));
        assert!(!is_editable(d, afternoon, &tz, 4));
        assert!(!is_editable(date(2026, 11, 30), morning, &tz, 4));
    }
}
