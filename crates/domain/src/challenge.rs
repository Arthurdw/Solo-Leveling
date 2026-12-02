//! Daily challenge catalog and picking (spec §6.1).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChallengeType {
    Reps,
    Hold,
    Timer,
    TimeTrial,
}

impl ChallengeType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reps => "reps",
            Self::Hold => "hold",
            Self::Timer => "timer",
            Self::TimeTrial => "time_trial",
        }
    }
    pub fn unit(self) -> &'static str {
        match self {
            Self::Reps | Self::TimeTrial => "reps",
            Self::Hold | Self::Timer => "s",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Equipment {
    PullupBar,
    Wall,
    /// Dumbbells or kettlebells.
    FreeWeights,
    Bench,
}

impl Equipment {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PullupBar => "pullup_bar",
            Self::Wall => "wall",
            Self::FreeWeights => "free_weights",
            Self::Bench => "bench",
        }
    }
    pub const ALL: [Equipment; 4] = [Self::PullupBar, Self::Wall, Self::FreeWeights, Self::Bench];
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|e| e.as_str() == s)
    }
}

#[derive(Debug)]
pub struct Challenge {
    pub slug: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub kind: ChallengeType,
    pub ladder: &'static [u32],
    pub equipment: Option<Equipment>,
    /// Player level needed (on top of the Awakening week being over).
    pub min_level: u32,
}

impl Challenge {
    pub fn target(&self, step: usize) -> u32 {
        self.ladder[step.min(self.ladder.len() - 1)]
    }
}

pub const CATALOG: &[Challenge] = &[
    Challenge {
        slug: "plank",
        name: "Plank",
        description: "Hold a plank. Holds add up to the total.",
        kind: ChallengeType::Hold,
        ladder: &[120, 180, 240, 300, 360, 420, 480, 540, 600],
        equipment: None,
        min_level: 1,
    },
    Challenge {
        slug: "wall_sit",
        name: "Wall sit",
        description: "Back against the wall, thighs parallel. Holds add up.",
        kind: ChallengeType::Hold,
        ladder: &[60, 90, 120, 150, 180, 240, 300],
        equipment: Some(Equipment::Wall),
        min_level: 1,
    },
    Challenge {
        slug: "lunges",
        name: "Lunges",
        description: "Alternating lunges, both legs count.",
        kind: ChallengeType::Reps,
        ladder: &[40, 60, 80, 100, 150, 200],
        equipment: None,
        min_level: 1,
    },
    Challenge {
        slug: "glute_bridges",
        name: "Glute bridges",
        description: "Squeeze at the top of every rep.",
        kind: ChallengeType::Reps,
        ladder: &[50, 75, 100, 125, 150],
        equipment: None,
        min_level: 1,
    },
    Challenge {
        slug: "jumping_jacks",
        name: "Jumping jacks",
        description: "Keep a steady rhythm.",
        kind: ChallengeType::Reps,
        ladder: &[100, 150, 200, 300, 400, 500],
        equipment: None,
        min_level: 1,
    },
    Challenge {
        slug: "mobility",
        name: "Mobility",
        description: "Stretch and move: hips, shoulders, spine.",
        kind: ChallengeType::Timer,
        ladder: &[300, 600, 900],
        equipment: None,
        min_level: 1,
    },
    Challenge {
        slug: "hollow_hold",
        name: "Hollow hold",
        description: "Lower back pressed down, legs and shoulders up.",
        kind: ChallengeType::Hold,
        ladder: &[60, 90, 120, 150, 180],
        equipment: None,
        min_level: 3,
    },
    Challenge {
        slug: "burpees",
        name: "Burpees",
        description: "Chest to floor, jump at the top.",
        kind: ChallengeType::Reps,
        ladder: &[20, 30, 40, 50, 60, 75, 100],
        equipment: None,
        min_level: 3,
    },
    Challenge {
        slug: "pullups",
        name: "Pull-ups",
        description: "Chin over the bar, full hang at the bottom.",
        kind: ChallengeType::Reps,
        ladder: &[10, 15, 20, 30, 40, 50],
        equipment: Some(Equipment::PullupBar),
        min_level: 5,
    },
    Challenge {
        slug: "dead_hang",
        name: "Dead hang",
        description: "Hang from the bar. Holds add up.",
        kind: ChallengeType::Hold,
        ladder: &[60, 90, 120, 180, 240, 300],
        equipment: Some(Equipment::PullupBar),
        min_level: 5,
    },
    Challenge {
        slug: "time_trial_pushups",
        name: "Time trial: push-ups",
        description: "100 push-ups as fast as you can. Time every set.",
        kind: ChallengeType::TimeTrial,
        ladder: &[100],
        equipment: None,
        min_level: 8,
    },
    Challenge {
        slug: "time_trial_squats",
        name: "Time trial: squats",
        description: "100 squats as fast as you can. Time every set.",
        kind: ChallengeType::TimeTrial,
        ladder: &[100],
        equipment: None,
        min_level: 8,
    },
    // Equipment challenges added later stay at the end so existing picks for unequipped users don't shift.
    Challenge {
        slug: "goblet_squats",
        name: "Goblet squats",
        description: "Hold a dumbbell or kettlebell at your chest, squat deep.",
        kind: ChallengeType::Reps,
        ladder: &[30, 45, 60, 80, 100, 120],
        equipment: Some(Equipment::FreeWeights),
        min_level: 3,
    },
    Challenge {
        slug: "dumbbell_rows",
        name: "Dumbbell rows",
        description: "One arm at a time, pull to the hip. Both arms count.",
        kind: ChallengeType::Reps,
        ladder: &[30, 40, 60, 80, 100],
        equipment: Some(Equipment::FreeWeights),
        min_level: 3,
    },
    Challenge {
        slug: "floor_press",
        name: "Floor press",
        description: "Lying on the floor (or a bench), press the weights up.",
        kind: ChallengeType::Reps,
        ladder: &[30, 40, 50, 60, 80, 100],
        equipment: Some(Equipment::FreeWeights),
        min_level: 3,
    },
    Challenge {
        slug: "farmers_hold",
        name: "Farmer's hold",
        description: "Heavy weight in each hand, stand tall. Holds add up.",
        kind: ChallengeType::Hold,
        ladder: &[60, 90, 120, 150, 180, 240],
        equipment: Some(Equipment::FreeWeights),
        min_level: 3,
    },
    Challenge {
        slug: "renegade_rows",
        name: "Renegade rows",
        description: "Plank on the weights, row one side at a time. Both arms count.",
        kind: ChallengeType::Reps,
        ladder: &[20, 30, 40, 50, 60],
        equipment: Some(Equipment::FreeWeights),
        min_level: 5,
    },
    Challenge {
        slug: "bench_dips",
        name: "Bench dips",
        description: "Hands on the bench edge, elbows to 90 degrees.",
        kind: ChallengeType::Reps,
        ladder: &[20, 30, 40, 50, 60, 80],
        equipment: Some(Equipment::Bench),
        min_level: 1,
    },
    Challenge {
        slug: "step_ups",
        name: "Step-ups",
        description: "Step up onto the bench, stand tall. Both legs count.",
        kind: ChallengeType::Reps,
        ladder: &[40, 60, 80, 100, 150],
        equipment: Some(Equipment::Bench),
        min_level: 1,
    },
];

pub fn by_slug(slug: &str) -> Option<&'static Challenge> {
    CATALOG.iter().find(|c| c.slug == slug)
}

/// FNV-1a, so picks are stable across builds and platforms.
pub fn stable_hash(parts: &[&[u8]]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for p in parts {
        for b in *p {
            h ^= u64::from(*b);
            h = h.wrapping_mul(0x100000001b3);
        }
        h ^= 0xff;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Picks the day's challenge: deterministic per (user, date, reroll), from the unlocked and
/// equipped pool, avoiding the recent ones when possible.
pub fn pick(
    user_seed: &[u8],
    date: &str,
    reroll: u32,
    level: u32,
    equipment: &[Equipment],
    recent: &[&str],
) -> Option<&'static Challenge> {
    let eligible: Vec<&Challenge> = CATALOG
        .iter()
        .filter(|c| c.min_level <= level)
        .filter(|c| c.equipment.is_none_or(|e| equipment.contains(&e)))
        .collect();
    let fresh: Vec<&Challenge> = eligible.iter().copied().filter(|c| !recent.contains(&c.slug)).collect();
    let pool = if fresh.is_empty() { eligible } else { fresh };
    if pool.is_empty() {
        return None;
    }
    let h = stable_hash(&[user_seed, date.as_bytes(), &reroll.to_le_bytes()]);
    Some(pool[(h % pool.len() as u64) as usize])
}

/// Penalty quest: a no-equipment rep/hold challenge at 1.5x its current step.
pub fn pick_penalty(user_seed: &[u8], date: &str, steps: impl Fn(&str) -> usize) -> (&'static Challenge, u32) {
    let pool: Vec<&Challenge> = CATALOG
        .iter()
        .filter(|c| {
            c.equipment.is_none() && matches!(c.kind, ChallengeType::Reps | ChallengeType::Hold) && c.min_level <= 3
        })
        .collect();
    let h = stable_hash(&[user_seed, date.as_bytes(), b"penalty"]);
    let c = pool[(h % pool.len() as u64) as usize];
    let base = c.target(steps(c.slug));
    let target = (f64::from(base) * 1.5).round() as u32;
    let target = if c.kind == ChallengeType::Reps { target.div_ceil(5) * 5 } else { target.div_ceil(15) * 15 };
    (c, target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_is_deterministic_and_filtered() {
        let a = pick(b"u1", "2026-12-01", 0, 1, &[], &[]).unwrap();
        let b = pick(b"u1", "2026-12-01", 0, 1, &[], &[]).unwrap();
        assert_eq!(a.slug, b.slug);
        assert!(a.equipment.is_none() && a.min_level <= 1);
        for d in 1..28 {
            let c = pick(b"u1", &format!("2026-12-{d:02}"), 0, 10, &[], &["plank"]).unwrap();
            assert_ne!(c.slug, "plank");
            assert!(c.equipment.is_none());
        }
    }

    #[test]
    fn penalty_scales() {
        let (c, t) = pick_penalty(b"u", "2026-12-01", |_| 0);
        assert!(t >= c.ladder[0]);
    }
}
