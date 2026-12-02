//! XP, levels, ranks, streaks (spec §6.3, §7).

use serde::{Deserialize, Serialize};

use crate::objective::{Objective, RUN_GOAL_M};

pub const XP_OBJECTIVE: u32 = 25;
pub const XP_FULL_QUEST: u32 = 50;
pub const XP_CHALLENGE: u32 = 30;
pub const XP_PENALTY: u32 = 20;
/// A completed ultra quest (every target doubled) multiplies the day's quest XP by this.
pub const ULTRA_XP_MULT: i64 = 3;
pub const XP_OVERFLOW_CAP: u32 = 20;

/// XP needed to go from `level` to `level + 1`.
pub fn xp_to_next(level: u32) -> u64 {
    (100.0 * f64::from(level).powf(1.4)).round() as u64
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct LevelInfo {
    pub level: u32,
    pub into_level: u64,
    pub for_next: u64,
    /// Total XP at which the current level started.
    pub floor: u64,
}

pub fn level_for(xp: u64) -> LevelInfo {
    let mut level = 1;
    let mut floor = 0;
    loop {
        let need = xp_to_next(level);
        if xp < floor + need {
            return LevelInfo { level, into_level: xp - floor, for_next: need, floor };
        }
        floor += need;
        level += 1;
    }
}

/// Streak multiplier: +2 % per full 7-day block, max +20 %.
pub fn streak_multiplier(streak: u32) -> f64 {
    1.0 + (f64::from(streak / 7) * 0.02).min(0.20)
}

/// The user's penalty mode (`users.penalty_mode`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PenaltyMode {
    Gentle,
    Standard,
    Hardcore,
}

impl PenaltyMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gentle => "gentle",
            Self::Standard => "standard",
            Self::Hardcore => "hardcore",
        }
    }
    /// Unknown values fall back to `Standard`.
    pub fn parse(s: &str) -> Self {
        match s {
            "gentle" => Self::Gentle,
            "hardcore" => Self::Hardcore,
            _ => Self::Standard,
        }
    }
}

pub const XP_MULT_GENTLE: f64 = 0.8;
pub const XP_MULT_STANDARD: f64 = 1.0;
pub const XP_MULT_HARDCORE: f64 = 1.5;

/// XP multiplier for a penalty mode: lower stakes earn less, higher stakes earn more.
/// Applied to a finalized day's whole positive total (quest XP and extras).
pub fn mode_multiplier(mode: PenaltyMode) -> f64 {
    match mode {
        PenaltyMode::Gentle => XP_MULT_GENTLE,
        PenaltyMode::Standard => XP_MULT_STANDARD,
        PenaltyMode::Hardcore => XP_MULT_HARDCORE,
    }
}

/// `xp` scaled by the mode multiplier, rounded.
pub fn apply_mode(xp: i64, mode: PenaltyMode) -> i64 {
    (xp as f64 * mode_multiplier(mode)).round() as i64
}

pub struct DayXpInput {
    pub objectives_completed: u32,
    pub full_quest: bool,
    pub challenge: bool,
    pub penalty: bool,
    /// Reps over target summed over rep objectives, and metres over target for the run.
    pub overflow_reps: u32,
    pub overflow_m: u32,
    pub streak_before: u32,
}

pub fn day_xp(i: &DayXpInput) -> u32 {
    let mut xp = i.objectives_completed * XP_OBJECTIVE;
    if i.full_quest {
        xp += XP_FULL_QUEST;
    }
    if i.challenge {
        xp += XP_CHALLENGE;
    }
    if i.penalty {
        xp += XP_PENALTY;
    }
    xp += (i.overflow_reps / 10 + i.overflow_m / 1000).min(XP_OVERFLOW_CAP);
    (f64::from(xp) * streak_multiplier(i.streak_before)).round() as u32
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Hash)]
pub enum Rank {
    E,
    D,
    C,
    B,
    A,
    S,
}

impl Rank {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::E => "E",
            Self::D => "D",
            Self::C => "C",
            Self::B => "B",
            Self::A => "A",
            Self::S => "S",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "D" => Self::D,
            "C" => Self::C,
            "B" => Self::B,
            "A" => Self::A,
            "S" => Self::S,
            _ => Self::E,
        }
    }
}

/// A completed day's frozen targets, used for rank checks.
#[derive(Debug, Clone)]
pub struct CompletedDay {
    /// (objective, target, number of sets)
    pub targets: Vec<(Objective, u32, usize)>,
}

impl CompletedDay {
    fn target(&self, o: Objective) -> u32 {
        self.targets.iter().find(|t| t.0 == o).map_or(0, |t| t.1)
    }
    fn max_sets(&self) -> usize {
        self.targets.iter().filter(|t| t.0.is_reps()).map(|t| t.2).max().unwrap_or(usize::MAX)
    }
    pub fn is_full_quest(&self) -> bool {
        Objective::REPS.iter().all(|&o| self.target(o) >= 100) && self.target(Objective::Run) >= RUN_GOAL_M
    }
    fn meets(&self, rank: Rank) -> bool {
        let reps_min = Objective::REPS.iter().map(|&o| self.target(o)).min().unwrap_or(0);
        let run = self.target(Objective::Run);
        match rank {
            Rank::E => true,
            Rank::D => reps_min >= 50 && run >= 3000,
            Rank::C => reps_min >= 100 && run >= 5000,
            Rank::B => self.is_full_quest(),
            Rank::A => self.is_full_quest() && self.max_sets() <= 5,
            Rank::S => false,
        }
    }
}

/// Rank earned from the last 7 counted days (all must be completed and meet the bar) plus
/// the lifetime number of full-quest days (100 for S).
pub fn rank_for(last7: &[Option<CompletedDay>], full_quest_days: u32) -> Rank {
    if full_quest_days >= 100 {
        return Rank::S;
    }
    if last7.len() < 7 || last7.iter().any(Option::is_none) {
        return Rank::E;
    }
    let days: Vec<&CompletedDay> = last7.iter().flatten().collect();
    [Rank::A, Rank::B, Rank::C, Rank::D].into_iter().find(|&r| days.iter().all(|d| d.meets(r))).unwrap_or(Rank::E)
}

pub const STREAK_TOKEN_EVERY: u32 = 7;
pub const MAX_REST_TOKENS: u32 = 2;

/// Level tiers: cosmetic milestones on top of ranks. Mirrored by the web app's
/// `lib/tiers.ts`, which owns the look; the server only announces crossings.
pub const TIERS: [(u32, &str); 9] = [
    (1, "Initiate"),
    (5, "Awakened"),
    (10, "Hunter"),
    (15, "Veteran"),
    (20, "Elite"),
    (25, "Vanguard"),
    (30, "Sovereign"),
    (40, "Ascendant"),
    (50, "Transcendent"),
];

/// The tier a level belongs to.
pub fn tier_for(level: u32) -> &'static str {
    TIERS.iter().rev().find(|(min, _)| level >= *min).map_or(TIERS[0].1, |(_, n)| n)
}

#[cfg(test)]
mod tests {
    #[test]
    fn tiers_by_level() {
        assert_eq!(tier_for(0), "Initiate");
        assert_eq!(tier_for(4), "Initiate");
        assert_eq!(tier_for(5), "Awakened");
        assert_eq!(tier_for(25), "Vanguard");
        assert_eq!(tier_for(49), "Ascendant");
        assert_eq!(tier_for(500), "Transcendent");
    }

    use super::*;

    #[test]
    fn mode_multipliers() {
        assert_eq!(mode_multiplier(PenaltyMode::Gentle), 0.8);
        assert_eq!(mode_multiplier(PenaltyMode::Standard), 1.0);
        assert_eq!(mode_multiplier(PenaltyMode::Hardcore), 1.5);
        assert_eq!(apply_mode(100, PenaltyMode::Gentle), 80);
        assert_eq!(apply_mode(101, PenaltyMode::Hardcore), 152);
        assert_eq!(apply_mode(37, PenaltyMode::Standard), 37);
        for m in [PenaltyMode::Gentle, PenaltyMode::Standard, PenaltyMode::Hardcore] {
            assert_eq!(PenaltyMode::parse(m.as_str()), m);
        }
        assert_eq!(PenaltyMode::parse("bogus"), PenaltyMode::Standard);
    }

    #[test]
    fn levels() {
        assert_eq!(level_for(0).level, 1);
        assert_eq!(level_for(99).level, 1);
        assert_eq!(level_for(100).level, 2);
        let l = level_for(100 + xp_to_next(2));
        assert_eq!(l.level, 3);
        assert_eq!(l.into_level, 0);
    }

    #[test]
    fn xp_example() {
        let xp = day_xp(&DayXpInput {
            objectives_completed: 4,
            full_quest: true,
            challenge: true,
            penalty: false,
            overflow_reps: 25,
            overflow_m: 0,
            streak_before: 14,
        });
        assert_eq!(xp, ((100 + 50 + 30 + 2) as f64 * 1.04).round() as u32);
    }

    #[test]
    fn ranks() {
        let day = |r: u32, run: u32, sets: usize| {
            Some(CompletedDay {
                targets: vec![
                    (Objective::Pushups, r, sets),
                    (Objective::Situps, r, sets),
                    (Objective::Squats, r, sets),
                    (Objective::Run, run, 0),
                ],
            })
        };
        assert_eq!(rank_for(&vec![day(50, 3000, 10); 7], 0), Rank::D);
        assert_eq!(rank_for(&vec![day(100, 10_000, 5); 7], 0), Rank::A);
        assert_eq!(rank_for(&vec![day(100, 10_000, 10); 7], 0), Rank::B);
        let mut v = vec![day(100, 10_000, 5); 7];
        v[3] = None;
        assert_eq!(rank_for(&v, 0), Rank::E);
        assert_eq!(rank_for(&[], 100), Rank::S);
    }
}
