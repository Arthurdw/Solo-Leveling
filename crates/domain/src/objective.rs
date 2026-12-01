use serde::{Deserialize, Serialize};

/// One of the four mandatory daily objectives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Objective {
    Pushups,
    Situps,
    Squats,
    Run,
}

impl Objective {
    pub const ALL: [Objective; 4] = [Self::Pushups, Self::Situps, Self::Squats, Self::Run];
    pub const REPS: [Objective; 3] = [Self::Pushups, Self::Situps, Self::Squats];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pushups => "pushups",
            Self::Situps => "situps",
            Self::Squats => "squats",
            Self::Run => "run",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "pushups" => Self::Pushups,
            "situps" => Self::Situps,
            "squats" => Self::Squats,
            "run" => Self::Run,
            _ => return None,
        })
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Pushups => "Push-ups",
            Self::Situps => "Sit-ups",
            Self::Squats => "Squats",
            Self::Run => "Run",
        }
    }

    pub fn unit(self) -> Unit {
        if self == Self::Run { Unit::Metres } else { Unit::Reps }
    }

    pub fn is_reps(self) -> bool {
        self != Self::Run
    }

    /// The progression ladder: set sizes for rep objectives, metres for the run.
    pub fn ladder(self) -> &'static [u32] {
        if self.is_reps() { REP_LADDER } else { RUN_LADDER_M }
    }

    pub fn max_tier(self) -> usize {
        self.ladder().len() - 1
    }

    pub fn clamp_tier(self, tier: i64) -> usize {
        tier.clamp(0, self.max_tier() as i64) as usize
    }

    /// The prescription for a tier (clamped to the ladder).
    pub fn prescription(self, tier: usize) -> Prescription {
        let tier = tier.min(self.max_tier());
        let value = self.ladder()[tier];
        if self.is_reps() {
            let target = (value * MAX_SETS).min(REP_GOAL);
            Prescription { tier, value, target, sets: split_sets(target, value) }
        } else {
            Prescription { tier, value, target: value, sets: Vec::new() }
        }
    }

    /// Starting tier from an onboarding assessment: for reps, the ladder step closest to
    /// (and not above) 50 % of the max set; for the run, the comfortable distance rounded down.
    pub fn starting_tier(self, assessment: Option<u32>) -> usize {
        let Some(max) = assessment else { return 0 };
        let goal = if self.is_reps() { max / 2 } else { max };
        self.ladder().iter().rposition(|&v| v <= goal).unwrap_or(0)
    }
}

impl std::fmt::Display for Objective {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Unit {
    #[serde(rename = "reps")]
    Reps,
    #[serde(rename = "m")]
    Metres,
    #[serde(rename = "s")]
    Seconds,
}

impl Unit {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reps => "reps",
            Self::Metres => "m",
            Self::Seconds => "s",
        }
    }
}

pub const REP_GOAL: u32 = 100;
pub const RUN_GOAL_M: u32 = 10_000;
pub const MAX_SETS: u32 = 10;
pub const REP_LADDER: &[u32] = &[2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 34, 50, 100];
pub const RUN_LADDER_M: &[u32] =
    &[1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000, 7000, 8000, 9000, 10_000];

/// A frozen daily target for one objective.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prescription {
    pub tier: usize,
    /// Set size (reps) or distance (metres).
    pub value: u32,
    pub target: u32,
    pub sets: Vec<u32>,
}

/// An ultra quest doubles every target.
pub fn ultra_target(target: u32) -> u32 {
    target.saturating_mul(2)
}

/// The prescribed sets of an ultra quest: the normal sets, done twice.
pub fn ultra_sets(sets: &[u32]) -> Vec<u32> {
    sets.iter().chain(sets).copied().collect()
}

/// Splits `total` into `ceil(total / size)` sets as evenly as possible, larger sets first.
pub fn split_sets(total: u32, size: u32) -> Vec<u32> {
    if total == 0 || size == 0 {
        return Vec::new();
    }
    let n = total.div_ceil(size);
    let base = total / n;
    let rem = total % n;
    (0..n).map(|i| base + u32::from(i < rem)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn spec_examples() {
        let p = Objective::Pushups;
        assert_eq!(p.prescription(1).sets, vec![3; 10]); // 30 = 10 x 3
        assert_eq!(p.prescription(6).sets, vec![10; 10]); // 100 = 10 x 10
        assert_eq!(p.prescription(7).sets, [vec![12], vec![11; 8]].concat());
        assert_eq!(p.prescription(8).sets, vec![15, 15, 14, 14, 14, 14, 14]);
        assert_eq!(p.prescription(9).sets, vec![20; 5]);
        assert_eq!(p.prescription(11).sets, vec![34, 33, 33]);
        assert_eq!(p.prescription(13).sets, vec![100]);
    }

    #[test]
    fn ultra_doubles() {
        let p = Objective::Pushups.prescription(6);
        assert_eq!(ultra_target(p.target), 200);
        let sets = ultra_sets(&p.sets);
        assert_eq!(sets.len(), 20);
        assert_eq!(sets.iter().sum::<u32>(), 200);
        assert!(ultra_sets(&[]).is_empty());
        assert_eq!(ultra_target(10_000), 20_000);
        assert_eq!(ultra_target(u32::MAX), u32::MAX);
    }

    #[test]
    fn starting_tiers() {
        let p = Objective::Pushups;
        assert_eq!(p.prescription(p.starting_tier(Some(6))).value, 3);
        assert_eq!(p.prescription(p.starting_tier(Some(20))).value, 10);
        assert_eq!(p.prescription(p.starting_tier(Some(40))).value, 20);
        assert_eq!(p.starting_tier(Some(1)), 0);
        assert_eq!(p.starting_tier(None), 0);
        assert_eq!(Objective::Run.prescription(Objective::Run.starting_tier(Some(3200))).value, 3000);
        assert_eq!(Objective::Run.starting_tier(Some(500)), 0);
    }

    proptest! {
        #[test]
        fn sets_sum_and_respect_size(total in 1u32..1000, size in 1u32..200) {
            let sets = split_sets(total, size);
            prop_assert_eq!(sets.iter().sum::<u32>(), total);
            prop_assert!(sets.iter().all(|&s| s <= size));
            let (mx, mn) = (*sets.iter().max().unwrap(), *sets.iter().min().unwrap());
            prop_assert!(mx - mn <= 1);
        }

        #[test]
        fn prescriptions_never_exceed_goal(tier in 0usize..20) {
            for o in Objective::ALL {
                let p = o.prescription(tier);
                let cap = if o.is_reps() { REP_GOAL } else { RUN_GOAL_M };
                prop_assert!(p.target <= cap);
                prop_assert!(p.sets.len() as u32 <= MAX_SETS);
            }
        }
    }
}
