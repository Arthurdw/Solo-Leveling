//! Derived metrics from timed log entries (spec §5.2).

use jiff::Timestamp;

#[derive(Debug, Clone, Copy)]
pub struct TimedSet {
    pub started_at: Timestamp,
    pub ended_at: Timestamp,
    pub reps: u32,
}

impl TimedSet {
    pub fn seconds(&self) -> f64 {
        (self.ended_at.as_millisecond() - self.started_at.as_millisecond()).max(0) as f64 / 1000.0
    }
    /// Reps per minute.
    pub fn pace(&self) -> Option<f64> {
        let s = self.seconds();
        (s > 0.0).then(|| f64::from(self.reps) * 60.0 / s)
    }
}

/// Max rest between sets that still counts as one continuous session.
pub const SESSION_GAP_SECONDS: i64 = 180;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SetMetrics {
    pub timed_sets: u32,
    pub active_seconds: Option<f64>,
    pub span_seconds: Option<f64>,
    pub best_pace: Option<f64>,
    pub fastest_set_seconds: Option<f64>,
    pub fastest_100_seconds: Option<f64>,
}

/// Metrics over one day's timed sets for one objective. `set_size` is the prescribed set size;
/// the fastest set counts only sets of at least that size.
pub fn set_metrics(sets: &[TimedSet], set_size: u32) -> SetMetrics {
    let mut sets: Vec<TimedSet> = sets.iter().copied().filter(|s| s.ended_at > s.started_at).collect();
    if sets.is_empty() {
        return SetMetrics::default();
    }
    sets.sort_by_key(|s| s.started_at);
    let active: f64 = sets.iter().map(TimedSet::seconds).sum();
    let first = sets.first().unwrap().started_at;
    let last = sets.iter().map(|s| s.ended_at).max().unwrap();
    let span = (last.as_millisecond() - first.as_millisecond()) as f64 / 1000.0;
    let best_pace =
        sets.iter().filter_map(TimedSet::pace).fold(None, |a: Option<f64>, p| Some(a.map_or(p, |a| a.max(p))));
    let fastest_set = sets
        .iter()
        .filter(|s| s.reps >= set_size.max(1))
        .map(TimedSet::seconds)
        .fold(None, |a: Option<f64>, s| Some(a.map_or(s, |a| a.min(s))));
    SetMetrics {
        timed_sets: sets.len() as u32,
        active_seconds: Some(active),
        span_seconds: Some(span),
        best_pace,
        fastest_set_seconds: fastest_set,
        fastest_100_seconds: fastest_n(&sets, 100),
    }
}

/// Shortest wall-clock time to accumulate `n` reps within one continuous session
/// (sets separated by at most [`SESSION_GAP_SECONDS`] of rest). `sets` must be sorted.
pub fn fastest_n(sets: &[TimedSet], n: u32) -> Option<f64> {
    let mut best: Option<f64> = None;
    for i in 0..sets.len() {
        let mut reps = 0;
        for j in i..sets.len() {
            if j > i {
                let gap = sets[j].started_at.as_second() - sets[j - 1].ended_at.as_second();
                if gap > SESSION_GAP_SECONDS {
                    break;
                }
            }
            reps += sets[j].reps;
            if reps >= n {
                let t = (sets[j].ended_at.as_millisecond() - sets[i].started_at.as_millisecond()) as f64 / 1000.0;
                best = Some(best.map_or(t, |b| b.min(t)));
                break;
            }
        }
    }
    best
}

/// Seconds per km.
pub fn run_pace(metres: u32, seconds: f64) -> Option<f64> {
    (metres > 0 && seconds > 0.0).then(|| seconds / (f64::from(metres) / 1000.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ts(s: i64) -> Timestamp {
        Timestamp::from_second(1_700_000_000 + s).unwrap()
    }

    #[test]
    fn fastest_100_respects_gaps() {
        let sets = vec![
            TimedSet { started_at: ts(0), ended_at: ts(30), reps: 50 },
            TimedSet { started_at: ts(90), ended_at: ts(130), reps: 50 },
            TimedSet { started_at: ts(1000), ended_at: ts(1020), reps: 50 },
        ];
        let m = set_metrics(&sets, 20);
        assert_eq!(m.fastest_100_seconds, Some(130.0));
        assert_eq!(m.timed_sets, 3);
        assert_eq!(m.active_seconds, Some(90.0));
        assert_eq!(m.fastest_set_seconds, Some(20.0));
        assert_eq!(m.best_pace, Some(150.0));
    }

    #[test]
    fn no_session_reaches_100() {
        let sets = vec![
            TimedSet { started_at: ts(0), ended_at: ts(30), reps: 50 },
            TimedSet { started_at: ts(500), ended_at: ts(530), reps: 50 },
        ];
        assert_eq!(fastest_n(&sets, 100), None);
    }
}
