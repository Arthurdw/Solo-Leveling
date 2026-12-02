//! Tier promotion and deload rules (spec §4.1, §4.2).

use jiff::civil::Date;
use serde::{Deserialize, Serialize};

use crate::objective::Objective;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Feedback {
    Easy,
    Good,
    Hard,
}

impl Feedback {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "easy" => Self::Easy,
            "good" => Self::Good,
            "hard" => Self::Hard,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Easy => "easy",
            Self::Good => "good",
            Self::Hard => "hard",
        }
    }
}

/// One finalized, counted quest day (rest and paused days are left out) for one objective.
#[derive(Debug, Clone)]
pub struct DayRecord {
    pub date: Date,
    pub tier: usize,
    pub value: u32,
    pub completed: bool,
    /// Median logged set size (rep objectives only).
    pub median_set: Option<f64>,
    pub feedback: Option<Feedback>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Promote,
    SuggestDown { to_tier: usize, reason: String },
    Hold,
}

/// Evaluates an objective after a day is finalized. `history` is oldest first and ends with
/// the day just finalized. `last_change` is the date the tier last changed.
pub fn evaluate(
    objective: Objective,
    current_tier: usize,
    history: &[DayRecord],
    last_change: Option<Date>,
) -> Decision {
    let Some(latest) = history.last() else { return Decision::Hold };
    let at_tier: Vec<&DayRecord> = history.iter().rev().take_while(|d| d.tier == current_tier).collect(); // newest first
    let since_change = last_change.map(|c| (latest.date - c).get_days()).unwrap_or(i32::MAX);
    let sets_ok = |d: &DayRecord| match (objective.is_reps(), d.median_set) {
        (false, _) => true,
        (true, Some(m)) => m >= 0.9 * f64::from(d.value),
        (true, None) => false,
    };
    let good = |d: &&DayRecord| d.completed && sets_ok(d) && d.feedback != Some(Feedback::Hard);

    // Deload suggestions first.
    if current_tier > 0 {
        let last3: Vec<_> = at_tier.iter().take(3).collect();
        let failed = last3.iter().filter(|d| !d.completed).count();
        let hard_streak = history.iter().rev().take(2).filter(|d| d.feedback == Some(Feedback::Hard)).count();
        if last3.len() >= 2 && failed >= 2 {
            return Decision::SuggestDown {
                to_tier: current_tier - 1,
                reason: format!("{} missed on {failed} of the last {} days", objective.label(), last3.len()),
            };
        }
        if hard_streak == 2 && history.len() >= 2 {
            return Decision::SuggestDown { to_tier: current_tier - 1, reason: "Rated hard two days in a row".into() };
        }
    }

    if current_tier >= objective.max_tier() {
        return Decision::Hold;
    }

    if objective.is_reps() {
        // Fast track: an easy, clean day.
        if latest.feedback == Some(Feedback::Easy) && good(&latest) && since_change >= 1 {
            return Decision::Promote;
        }
        if at_tier.len() >= 3 && at_tier.iter().take(3).all(good) && since_change >= 3 {
            return Decision::Promote;
        }
    } else {
        let last7: Vec<_> = at_tier.iter().take(7).collect();
        let completed = last7.iter().filter(|d| d.completed).count();
        let fast = latest.feedback == Some(Feedback::Easy)
            && at_tier.len() >= 3
            && at_tier.iter().take(3).all(good)
            && since_change >= 3;
        if fast || (completed >= 5 && since_change >= 7) {
            return Decision::Promote;
        }
    }
    Decision::Hold
}

/// Tiers to drop after a break of `gap_days` without logging (spec §4.1 "Re-awakening").
pub fn break_deload(gap_days: i64) -> usize {
    match gap_days {
        d if d >= 21 => 2,
        d if d >= 7 => 1,
        _ => 0,
    }
}

pub fn median(values: &mut [u32]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable();
    let n = values.len();
    Some(if n % 2 == 1 {
        f64::from(values[n / 2])
    } else {
        (f64::from(values[n / 2 - 1]) + f64::from(values[n / 2])) / 2.0
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::date;

    fn rec(day: i8, tier: usize, completed: bool, median: f64, fb: Option<Feedback>) -> DayRecord {
        let value = Objective::Pushups.ladder()[tier];
        DayRecord { date: date(2026, 12, day), tier, value, completed, median_set: Some(median), feedback: fb }
    }

    #[test]
    fn promotes_after_three_good_days() {
        let h =
            vec![rec(1, 6, true, 10.0, None), rec(2, 6, true, 10.0, Some(Feedback::Good)), rec(3, 6, true, 10.0, None)];
        assert_eq!(evaluate(Objective::Pushups, 6, &h, Some(date(2026, 11, 30))), Decision::Promote);
        assert_eq!(evaluate(Objective::Pushups, 6, &h[..2], Some(date(2026, 11, 30))), Decision::Hold);
    }

    #[test]
    fn tiny_sets_block_promotion() {
        let h = vec![rec(1, 6, true, 5.0, None), rec(2, 6, true, 5.0, None), rec(3, 6, true, 5.0, None)];
        assert_eq!(evaluate(Objective::Pushups, 6, &h, None), Decision::Hold);
    }

    #[test]
    fn easy_fast_track() {
        let h = vec![rec(3, 2, true, 4.0, Some(Feedback::Easy))];
        assert_eq!(evaluate(Objective::Pushups, 2, &h, Some(date(2026, 12, 2))), Decision::Promote);
    }

    #[test]
    fn failures_suggest_deload() {
        let h = vec![rec(1, 6, false, 8.0, None), rec(2, 6, true, 10.0, None), rec(3, 6, false, 6.0, None)];
        assert!(matches!(evaluate(Objective::Pushups, 6, &h, None), Decision::SuggestDown { to_tier: 5, .. }));
    }

    #[test]
    fn run_needs_five_of_seven() {
        let mk = |d: i8, c: bool| DayRecord {
            date: date(2026, 12, d),
            tier: 3,
            value: 2500,
            completed: c,
            median_set: None,
            feedback: None,
        };
        let h: Vec<_> = (1..=7).map(|d| mk(d, d != 2 && d != 5)).collect();
        assert_eq!(evaluate(Objective::Run, 3, &h, Some(date(2026, 11, 30))), Decision::Promote);
        assert_eq!(evaluate(Objective::Run, 3, &h, Some(date(2026, 12, 3))), Decision::Hold);
    }
}
