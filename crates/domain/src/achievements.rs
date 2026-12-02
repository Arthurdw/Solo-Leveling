//! Achievement catalog and the pure conditions that award them.

use crate::player::Rank;

pub struct Achievement {
    pub slug: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    /// `quests` | `streak` | `level` | `rank` | `volume` | `running` | `speed` | `extras` | `challenges` | `special`
    pub category: &'static str,
    /// A lucide icon name, kebab-case.
    pub icon: &'static str,
}

const fn a(
    slug: &'static str,
    name: &'static str,
    description: &'static str,
    category: &'static str,
    icon: &'static str,
) -> Achievement {
    Achievement { slug, name, description, category, icon }
}

/// Listed roughly easiest to hardest: the newest earned title is the one the player shows.
pub const ACHIEVEMENTS: &[Achievement] = &[
    a("first_quest", "Player", "Complete your first daily quest.", "quests", "flag"),
    a("quests_10", "Regular", "Complete 10 daily quests.", "quests", "calendar-check"),
    a("quests_50", "Veteran", "Complete 50 daily quests.", "quests", "medal"),
    a("quests_100", "Centurion", "Complete 100 daily quests.", "quests", "trophy"),
    a("quests_365", "Year of the Hunter", "Complete 365 daily quests.", "quests", "crown"),
    a("streak_7", "Persistent", "Keep a 7-day streak.", "streak", "flame"),
    a("streak_30", "Relentless", "Keep a 30-day streak.", "streak", "infinity"),
    a("streak_100", "Unbroken", "Keep a 100-day streak.", "streak", "shield"),
    a("streak_365", "Eternal Flame", "Keep a 365-day streak.", "streak", "gem"),
    a("level_10", "Awakened", "Reach level 10.", "level", "sparkles"),
    a("level_25", "Ascendant", "Reach level 25.", "level", "zap"),
    a("level_50", "Monarch", "Reach level 50.", "level", "rocket"),
    a("rank_d", "D-Rank Hunter", "Reach rank D.", "rank", "award"),
    a("rank_c", "C-Rank Hunter", "Reach rank C.", "rank", "medal"),
    a("rank_b", "B-Rank Hunter", "Reach rank B.", "rank", "sword"),
    a("rank_a", "A-Rank Hunter", "Reach rank A.", "rank", "swords"),
    a("rank_s", "S-Rank Hunter", "Reach rank S.", "rank", "crown"),
    a("pushups_1k", "Warm Hands", "Log 1,000 push-ups.", "volume", "dumbbell"),
    a("pushups_10k", "Iron Arms", "Log 10,000 push-ups.", "volume", "dumbbell"),
    a("pushups_100k", "Titan Arms", "Log 100,000 push-ups.", "volume", "mountain"),
    a("situps_1k", "Core Awakened", "Log 1,000 sit-ups.", "volume", "activity"),
    a("situps_10k", "Steel Core", "Log 10,000 sit-ups.", "volume", "activity"),
    a("squats_1k", "Strong Legs", "Log 1,000 squats.", "volume", "repeat"),
    a("squats_10k", "Pillars", "Log 10,000 squats.", "volume", "repeat"),
    a("run_10k", "First Steps", "Run 10 km in total.", "running", "footprints"),
    a("run_100k", "Long Road", "Run 100 km in total.", "running", "route"),
    a("run_1000k", "Endless Road", "Run 1,000 km in total.", "running", "mountain"),
    a("sub5_100_pushups", "Quick Hands", "100 timed push-ups in under 5 minutes.", "speed", "zap"),
    a("run_5k_sub25", "Swift", "Run 5 km in under 25 minutes.", "speed", "timer"),
    a("run_10k_sub50", "Windwalker", "Run 10 km in under 50 minutes.", "speed", "hourglass"),
    a("plank_5min", "Unmoving", "Hold a plank for 5 minutes in one go.", "extras", "stretch-horizontal"),
    a("extra_first", "Going Further", "Complete your first extra.", "extras", "heart-pulse"),
    a("extras_30", "Supple", "Complete 30 extras.", "extras", "stretch-horizontal"),
    a("ultra_first", "Beyond Limits", "Complete an ultra quest.", "special", "flame"),
    a("ultra_10", "Overdrive", "Complete 10 ultra quests.", "special", "skull"),
    a("challenges_10", "Challenger", "Complete 10 daily challenges.", "challenges", "target"),
    a("penalty_survived", "Redemption", "Complete a quest that carried a penalty.", "special", "bed-double"),
    a("early_bird", "Early Bird", "Complete a quest before 08:00.", "special", "sunrise"),
    a("night_owl", "Night Owl", "Complete a quest after 23:00.", "special", "moon"),
    a("comeback", "Comeback", "Complete a quest the day after a failed one.", "special", "trending-up"),
    a("first_full_quest", "Hunter", "Complete the full quest: 100/100/100 and 10 km.", "quests", "swords"),
];

pub fn by_slug(slug: &str) -> Option<&'static Achievement> {
    ACHIEVEMENTS.iter().find(|x| x.slug == slug)
}

/// Everything the conditions look at.
#[derive(Debug, Clone, Copy)]
pub struct Facts {
    pub quests_completed: i64,
    pub streak_best: i64,
    pub level: u32,
    pub best_rank: Rank,
    pub full_quest_days: i64,
    pub pushups: i64,
    pub situps: i64,
    pub squats: i64,
    pub run_m: i64,
    pub fast100_pushups: bool,
    pub run_5k_sub25: bool,
    pub run_10k_sub50: bool,
    pub plank_300: bool,
    pub extras_completed: i64,
    pub ultra_completed: i64,
    pub challenges_completed: i64,
    pub penalty_survived: bool,
    pub early_bird: bool,
    pub night_owl: bool,
    pub comeback: bool,
}

pub fn is_met(slug: &str, f: &Facts) -> bool {
    match slug {
        "first_quest" => f.quests_completed >= 1,
        "quests_10" => f.quests_completed >= 10,
        "quests_50" => f.quests_completed >= 50,
        "quests_100" => f.quests_completed >= 100,
        "quests_365" => f.quests_completed >= 365,
        "streak_7" => f.streak_best >= 7,
        "streak_30" => f.streak_best >= 30,
        "streak_100" => f.streak_best >= 100,
        "streak_365" => f.streak_best >= 365,
        "level_10" => f.level >= 10,
        "level_25" => f.level >= 25,
        "level_50" => f.level >= 50,
        "rank_d" => f.best_rank >= Rank::D,
        "rank_c" => f.best_rank >= Rank::C,
        "rank_b" => f.best_rank >= Rank::B,
        "rank_a" => f.best_rank >= Rank::A,
        "rank_s" => f.best_rank >= Rank::S,
        "pushups_1k" => f.pushups >= 1_000,
        "pushups_10k" => f.pushups >= 10_000,
        "pushups_100k" => f.pushups >= 100_000,
        "situps_1k" => f.situps >= 1_000,
        "situps_10k" => f.situps >= 10_000,
        "squats_1k" => f.squats >= 1_000,
        "squats_10k" => f.squats >= 10_000,
        "run_10k" => f.run_m >= 10_000,
        "run_100k" => f.run_m >= 100_000,
        "run_1000k" => f.run_m >= 1_000_000,
        "sub5_100_pushups" => f.fast100_pushups,
        "run_5k_sub25" => f.run_5k_sub25,
        "run_10k_sub50" => f.run_10k_sub50,
        "plank_5min" => f.plank_300,
        "extra_first" => f.extras_completed >= 1,
        "extras_30" => f.extras_completed >= 30,
        "ultra_first" => f.ultra_completed >= 1,
        "ultra_10" => f.ultra_completed >= 10,
        "challenges_10" => f.challenges_completed >= 10,
        "penalty_survived" => f.penalty_survived,
        "early_bird" => f.early_bird,
        "night_owl" => f.night_owl,
        "comeback" => f.comeback,
        "first_full_quest" => f.full_quest_days >= 1,
        _ => false,
    }
}

/// Slugs whose conditions hold, in catalog order.
pub fn earned(f: &Facts) -> Vec<&'static str> {
    ACHIEVEMENTS.iter().filter(|a| is_met(a.slug, f)).map(|a| a.slug).collect()
}

/// Completed before 08:00 local (and after the day's reset).
pub fn is_early_bird(local_hour: i8, reset_hour: i8) -> bool {
    local_hour >= reset_hour && local_hour < 8
}

/// Completed from 23:00 local until the day's reset.
pub fn is_night_owl(local_hour: i8, reset_hour: i8) -> bool {
    local_hour >= 23 || local_hour < reset_hour
}

/// When a day's requirements were all met: the latest moment any requirement reached its
/// target. `reqs` are (key, target); `entries` are (key, amount, unix seconds) sorted by time.
pub fn completion_instant(reqs: &[(String, u32)], entries: &[(String, u32, i64)]) -> Option<i64> {
    if reqs.is_empty() {
        return None;
    }
    let mut latest = i64::MIN;
    for (key, target) in reqs {
        let mut sum = 0u64;
        let at = entries.iter().filter(|e| &e.0 == key).find_map(|e| {
            sum += u64::from(e.1);
            (sum >= u64::from(*target)).then_some(e.2)
        })?;
        latest = latest.max(at);
    }
    Some(latest)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NONE: Facts = Facts {
        quests_completed: 0,
        streak_best: 0,
        level: 1,
        best_rank: Rank::E,
        full_quest_days: 0,
        pushups: 0,
        situps: 0,
        squats: 0,
        run_m: 0,
        fast100_pushups: false,
        run_5k_sub25: false,
        run_10k_sub50: false,
        plank_300: false,
        extras_completed: 0,
        ultra_completed: 0,
        challenges_completed: 0,
        penalty_survived: false,
        early_bird: false,
        night_owl: false,
        comeback: false,
    };

    #[test]
    fn catalog_integrity() {
        for (i, a) in ACHIEVEMENTS.iter().enumerate() {
            assert!(ACHIEVEMENTS[i + 1..].iter().all(|o| o.slug != a.slug), "duplicate {}", a.slug);
            assert!(!a.icon.is_empty() && a.icon == a.icon.to_lowercase() && !a.icon.contains('_'), "icon {}", a.slug);
        }
        for old in [
            "first_quest",
            "streak_7",
            "streak_30",
            "level_10",
            "pushups_10k",
            "run_100k",
            "sub5_100_pushups",
            "first_full_quest",
        ] {
            assert!(by_slug(old).is_some(), "{old} must stay");
        }
        assert!(ACHIEVEMENTS.len() >= 30);
    }

    #[test]
    fn every_achievement_has_a_condition() {
        let max = Facts {
            quests_completed: i64::MAX,
            streak_best: i64::MAX,
            level: 99,
            best_rank: Rank::S,
            full_quest_days: 1,
            pushups: i64::MAX,
            situps: i64::MAX,
            squats: i64::MAX,
            run_m: i64::MAX,
            fast100_pushups: true,
            run_5k_sub25: true,
            run_10k_sub50: true,
            plank_300: true,
            extras_completed: i64::MAX,
            ultra_completed: i64::MAX,
            challenges_completed: i64::MAX,
            penalty_survived: true,
            early_bird: true,
            night_owl: true,
            comeback: true,
        };
        assert_eq!(earned(&max).len(), ACHIEVEMENTS.len());
        assert!(earned(&NONE).is_empty());
    }

    #[test]
    fn thresholds() {
        let f =
            Facts { quests_completed: 10, streak_best: 29, best_rank: Rank::C, pushups: 999, run_m: 100_000, ..NONE };
        let e = earned(&f);
        assert!(e.contains(&"quests_10") && !e.contains(&"quests_50"));
        assert!(e.contains(&"streak_7") && !e.contains(&"streak_30"));
        assert!(e.contains(&"rank_d") && e.contains(&"rank_c") && !e.contains(&"rank_b"));
        assert!(!e.contains(&"pushups_1k"));
        assert!(e.contains(&"run_100k") && !e.contains(&"run_1000k"));
    }

    #[test]
    fn time_of_day() {
        assert!(is_early_bird(7, 4) && !is_early_bird(8, 4) && !is_early_bird(3, 4));
        assert!(is_night_owl(23, 4) && is_night_owl(2, 4) && !is_night_owl(22, 4) && !is_night_owl(4, 4));
    }

    #[test]
    fn completion_time() {
        let reqs = vec![("o:pushups".to_owned(), 30), ("o:run".to_owned(), 1000)];
        let entries =
            vec![("o:pushups".to_owned(), 20, 100), ("o:run".to_owned(), 1000, 150), ("o:pushups".to_owned(), 10, 200)];
        assert_eq!(completion_instant(&reqs, &entries), Some(200));
        assert_eq!(completion_instant(&reqs, &entries[..2]), None);
        assert_eq!(completion_instant(&[], &entries), None);
    }
}
