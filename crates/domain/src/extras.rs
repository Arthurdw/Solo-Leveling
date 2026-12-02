//! Optional hold-type extras (planks, stretches). Never part of the daily quest's completion,
//! failure or streak.
//!
//! The System schedules them: each extra starts at one short session a week and builds up,
//! one step per fully done week, alternating between more sessions and a longer hold, up to
//! [`MAX_PER_WEEK`] sessions of [`MAX_TARGET_S`]. Missed weeks step it back down.

use serde::Serialize;

use crate::challenge::stable_hash;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtraCategory {
    Core,
    Mobility,
}

impl ExtraCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Core => "core",
            Self::Mobility => "mobility",
        }
    }
}

#[derive(Debug)]
pub struct Extra {
    pub slug: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub category: ExtraCategory,
    /// Held once per side: the time adds up across both sides.
    pub per_side: bool,
    /// First hold in seconds, at level 0.
    pub start_target: u32,
}

/// Shortest starting hold.
pub const MIN_TARGET_S: u32 = 10;
/// Longest hold any extra builds up to: ten minutes.
pub const MAX_TARGET_S: u32 = 600;
/// Sessions a week an extra builds up to, before the priority bonus.
pub const MAX_PER_WEEK: u8 = 4;
/// Extra sessions a week for a priority extra.
pub const PRIORITY_BONUS: u8 = 1;
/// Most extras planned on one day.
pub const DAILY_CAP: usize = 3;
/// About one day in this many offers a double down.
pub const DOUBLE_DOWN_ODDS: u64 = 4;
/// A double down takes twice the hold and pays this many times the XP.
pub const DOUBLE_DOWN_XP_MULT: u32 = 3;

use ExtraCategory::{Core, Mobility};

pub const CATALOG: &[Extra] = &[
    Extra {
        slug: "plank",
        name: "Plank",
        description: "Forearms down, body in one straight line. Holds add up to the total.",
        category: Core,
        per_side: false,
        start_target: 30,
    },
    Extra {
        slug: "side_plank",
        name: "Side plank",
        description: "Stack your feet and lift your hips. Switch sides halfway; time adds up.",
        category: Core,
        per_side: true,
        start_target: 40,
    },
    Extra {
        slug: "hollow_hold",
        name: "Hollow hold",
        description: "Lower back pressed down, legs and shoulders lifted. Holds add up.",
        category: Core,
        per_side: false,
        start_target: 20,
    },
    Extra {
        slug: "front_split",
        name: "Front split",
        description: "Slide one leg forward and the other back, hips square. Switch sides halfway; time adds up.",
        category: Mobility,
        per_side: true,
        start_target: 60,
    },
    Extra {
        slug: "middle_split",
        name: "Middle split",
        description: "Legs wide to the sides, hips back, toes up. Also called the side split.",
        category: Mobility,
        per_side: false,
        start_target: 45,
    },
    Extra {
        slug: "bridge",
        name: "Bridge",
        description: "Hands and feet down, push your hips and chest up. Holds add up.",
        category: Mobility,
        per_side: false,
        start_target: 20,
    },
    Extra {
        slug: "frog_pose",
        name: "Frog pose",
        description: "Knees wide, hips back, forearms down. Ease into the stretch.",
        category: Mobility,
        per_side: false,
        start_target: 45,
    },
    Extra {
        slug: "pigeon_pose",
        name: "Pigeon pose",
        description: "Front shin across the mat, back leg long. Switch sides halfway; time adds up.",
        category: Mobility,
        per_side: true,
        start_target: 60,
    },
    Extra {
        slug: "deep_squat_hold",
        name: "Deep squat hold",
        description: "Sit low with heels down and chest up. Holds add up.",
        category: Mobility,
        per_side: false,
        start_target: 45,
    },
];

pub fn by_slug(slug: &str) -> Option<&'static Extra> {
    CATALOG.iter().find(|e| e.slug == slug)
}

// ---- Duration ladder -------------------------------------------------------------------------

/// How much the hold grows from `t` seconds: small steps while short, a minute at the top.
pub fn step_after(t: u32) -> u32 {
    match t {
        0..30 => 5,
        30..90 => 10,
        90..180 => 15,
        180..300 => 30,
        _ => 60,
    }
}

/// The hold at `level` steps up from `start`, capped at [`MAX_TARGET_S`].
pub fn target_at(start: u32, level: u16) -> u32 {
    let mut t = start.min(MAX_TARGET_S);
    for _ in 0..level {
        if t >= MAX_TARGET_S {
            break;
        }
        t = (t + step_after(t)).min(MAX_TARGET_S);
    }
    t
}

/// The level at which the hold reaches [`MAX_TARGET_S`].
pub fn max_level(start: u32) -> u16 {
    let mut t = start.min(MAX_TARGET_S);
    let mut level = 0;
    while t < MAX_TARGET_S {
        t = (t + step_after(t)).min(MAX_TARGET_S);
        level += 1;
    }
    level
}

// ---- Weekly review ---------------------------------------------------------------------------

/// Where an extra stands on its build-up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progress {
    /// Step on the duration ladder.
    pub level: u16,
    /// Sessions a week, before the priority bonus.
    pub per_week: u8,
    /// Fully done weeks in a row.
    pub good_weeks: u16,
    /// Mostly missed weeks in a row.
    pub bad_weeks: u16,
}

impl Progress {
    pub const START: Self = Self { level: 0, per_week: 1, good_weeks: 0, bad_weeks: 0 };

    /// The next week's plan after a week with `planned` sessions of which `done` were held to target.
    ///
    /// - Nothing planned: unchanged.
    /// - All done: one step up, alternating between a session more (odd good weeks) and a longer
    ///   hold (even ones); when one is maxed the other grows.
    /// - At least half done: hold steady.
    /// - Less than half: the hold steps back; a second such week in a row also drops a session.
    pub fn review(self, planned: u32, done: u32, max_level: u16) -> Self {
        let mut p = self;
        if planned == 0 {
            return p;
        }
        if done >= planned {
            p.good_weeks = p.good_weeks.saturating_add(1);
            p.bad_weeks = 0;
            let more_sessions = p.per_week < MAX_PER_WEEK;
            let longer = p.level < max_level;
            if (p.good_weeks % 2 == 1 && more_sessions) || (more_sessions && !longer) {
                p.per_week += 1;
            } else if longer {
                p.level += 1;
            }
        } else if done * 2 >= planned {
            p.bad_weeks = 0;
        } else {
            p.good_weeks = 0;
            p.level = p.level.saturating_sub(1);
            p.bad_weeks = p.bad_weeks.saturating_add(1);
            if p.bad_weeks >= 2 {
                p.per_week = p.per_week.saturating_sub(1).max(1);
                p.bad_weeks = 0;
            }
        }
        p
    }
}

// ---- Weekly plan -----------------------------------------------------------------------------

/// Sessions planned in a week, with the priority bonus.
pub fn sessions(per_week: u8, priority: bool) -> u8 {
    (per_week.max(1) + if priority { PRIORITY_BONUS } else { 0 }).min(7)
}

/// `n` weekdays (Monday = 0) spread evenly over the week, starting at `anchor`.
pub fn ideal_days(anchor: u8, n: u8) -> Vec<u8> {
    let n = n.clamp(1, 7);
    (0..n).map(|i| ((u32::from(anchor % 7) + u32::from(i) * 7 / u32::from(n)) % 7) as u8).collect()
}

/// The weekday from `from` on (wrapping) that the fewest `anchors` already use, so extras
/// switched on together start on different days.
pub fn spread_anchor(from: u8, anchors: &[u8]) -> u8 {
    let from = from % 7;
    (0..7u8).map(|o| (from + o) % 7).min_by_key(|d| anchors.iter().filter(|a| *a == d).count()).unwrap_or(from)
}

#[derive(Debug, Clone, Copy)]
pub struct PlanItem {
    /// Weekday the sessions are spaced from.
    pub anchor: u8,
    pub per_week: u8,
    pub priority: bool,
}

/// Weekdays each item is planned on this week (ascending), in the order given.
///
/// Sessions are spread evenly from each anchor. A day holds at most [`DAILY_CAP`] extras:
/// a session that lands on a full day moves to the next free one, and is dropped when the
/// week is full. Priority items are placed first.
pub fn plan_week(items: &[PlanItem]) -> Vec<Vec<u8>> {
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by_key(|&i| !items[i].priority);
    let mut load = [0usize; 7];
    let mut out = vec![Vec::new(); items.len()];
    for i in order {
        let it = items[i];
        let days = &mut out[i];
        for ideal in ideal_days(it.anchor, sessions(it.per_week, it.priority)) {
            let free =
                (0..7u8).map(|o| (ideal + o) % 7).find(|d| load[usize::from(*d)] < DAILY_CAP && !days.contains(d));
            if let Some(d) = free {
                load[usize::from(d)] += 1;
                days.push(d);
            }
        }
        days.sort_unstable();
    }
    out
}

// ---- Double downs and XP ---------------------------------------------------------------------

/// Which of the day's `due` extras is offered as a double down, if any. Deterministic per
/// player (`seed`) and date, so reloading never rerolls it.
pub fn double_down_pick(seed: &[u8], date: &str, due: usize) -> Option<usize> {
    if due == 0 {
        return None;
    }
    let h = stable_hash(&[seed, date.as_bytes(), b"double_down"]);
    h.is_multiple_of(DOUBLE_DOWN_ODDS).then(|| ((h / DOUBLE_DOWN_ODDS) % due as u64) as usize)
}

/// XP for holding an extra to its target: grows with the hold, 11 at 30 s, 30 at ten minutes.
pub fn xp_for(target: u32) -> u32 {
    10 + target.min(MAX_TARGET_S) / 30
}

/// XP for a double down (twice the hold) held all the way.
pub fn double_xp_for(target: u32) -> u32 {
    xp_for(target) * DOUBLE_DOWN_XP_MULT
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_sane() {
        for (i, e) in CATALOG.iter().enumerate() {
            assert!((MIN_TARGET_S..=MAX_TARGET_S).contains(&e.start_target), "{}", e.slug);
            assert!(CATALOG[i + 1..].iter().all(|o| o.slug != e.slug), "duplicate {}", e.slug);
            assert_eq!(e.per_side, e.description.contains("Switch sides halfway; time adds up"), "{}", e.slug);
        }
        assert_eq!(CATALOG.len(), 9);
        assert!(by_slug("pigeon_pose").is_some_and(|e| e.per_side));
        assert!(by_slug("nope").is_none());
    }

    #[test]
    fn ladder_climbs_to_ten_minutes() {
        assert_eq!(target_at(30, 0), 30);
        assert_eq!(target_at(30, 1), 40);
        assert_eq!(target_at(20, 2), 30);
        let ladder: Vec<u32> = (0..=max_level(30)).map(|l| target_at(30, l)).collect();
        assert!(ladder.windows(2).all(|w| w[0] < w[1]), "{ladder:?}");
        assert_eq!(*ladder.last().unwrap(), MAX_TARGET_S);
        assert_eq!(target_at(30, 500), MAX_TARGET_S);
        for e in CATALOG {
            let m = max_level(e.start_target);
            assert!((15..=30).contains(&m), "{} {m}", e.slug);
            assert_eq!(target_at(e.start_target, m), MAX_TARGET_S);
            assert!(target_at(e.start_target, m - 1) < MAX_TARGET_S);
        }
        assert_eq!(max_level(MAX_TARGET_S), 0);
    }

    #[test]
    fn good_weeks_alternate_sessions_and_duration() {
        let max = max_level(30);
        let mut p = Progress::START;
        let mut seen = vec![];
        for _ in 0..6 {
            p = p.review(u32::from(p.per_week), u32::from(p.per_week), max);
            seen.push((p.per_week, p.level));
        }
        assert_eq!(seen, vec![(2, 0), (2, 1), (3, 1), (3, 2), (4, 2), (4, 3)]);
        // Sessions maxed: every good week lengthens the hold, until both are maxed.
        for _ in 0..100 {
            p = p.review(4, 4, max);
        }
        assert_eq!((p.per_week, p.level), (MAX_PER_WEEK, max));
    }

    #[test]
    fn partial_holds_and_misses_deload() {
        let max = 20;
        let p = Progress { level: 5, per_week: 3, good_weeks: 3, bad_weeks: 1 };
        assert_eq!(p.review(0, 0, max), p);
        let held = p.review(4, 2, max);
        assert_eq!((held.level, held.per_week, held.good_weeks, held.bad_weeks), (5, 3, 3, 0));
        let miss = held.review(4, 1, max);
        assert_eq!((miss.level, miss.per_week, miss.good_weeks, miss.bad_weeks), (4, 3, 0, 1));
        let miss2 = miss.review(3, 0, max);
        assert_eq!((miss2.level, miss2.per_week, miss2.bad_weeks), (3, 2, 0));
        let floor = Progress::START.review(1, 0, max).review(1, 0, max);
        assert_eq!((floor.level, floor.per_week), (0, 1));
    }

    #[test]
    fn days_are_spread_from_the_anchor() {
        assert_eq!(ideal_days(3, 1), vec![3]);
        assert_eq!(ideal_days(0, 2), vec![0, 3]);
        assert_eq!(ideal_days(5, 2), vec![5, 1]);
        assert_eq!(ideal_days(0, 3), vec![0, 2, 4]);
        assert_eq!(ideal_days(0, 7), vec![0, 1, 2, 3, 4, 5, 6]);
        assert_eq!(sessions(4, true), 5);
        assert_eq!(sessions(7, true), 7);
        assert_eq!(sessions(0, false), 1);
    }

    #[test]
    fn anchors_spread_from_today() {
        assert_eq!(spread_anchor(3, &[]), 3);
        assert_eq!(spread_anchor(3, &[3]), 4);
        assert_eq!(spread_anchor(6, &[6]), 0);
        assert_eq!(spread_anchor(0, &[0, 1, 2, 3, 4, 5, 6]), 0);
        let mut taken = vec![];
        for _ in 0..9 {
            let a = spread_anchor(2, &taken);
            taken.push(a);
        }
        assert_eq!(taken, vec![2, 3, 4, 5, 6, 0, 1, 2, 3]);
    }

    #[test]
    fn plan_respects_daily_cap_and_priority() {
        let same = PlanItem { anchor: 2, per_week: 1, priority: false };
        let pri = PlanItem { anchor: 2, per_week: 1, priority: true };
        let plan = plan_week(&[same, same, same, pri]);
        // The priority item keeps Wednesday (+1 session); the third normal one moves on.
        assert_eq!(plan[3], vec![2, 5]);
        assert_eq!(plan[0], vec![2]);
        assert_eq!(plan[1], vec![2]);
        assert_eq!(plan[2], vec![3]);
        // A full week drops what doesn't fit.
        let busy = PlanItem { anchor: 0, per_week: 7, priority: false };
        let plan = plan_week(&[busy, busy, busy, busy]);
        assert_eq!(plan[3], Vec::<u8>::new());
        let mut load = [0; 7];
        for d in plan.iter().flatten() {
            load[usize::from(*d)] += 1;
        }
        assert!(load.iter().all(|&l| l <= DAILY_CAP));
    }

    #[test]
    fn double_down_is_stable_and_occasional() {
        let seed = [7u8; 16];
        assert_eq!(double_down_pick(&seed, "2026-03-02", 0), None);
        assert_eq!(double_down_pick(&seed, "2026-03-02", 3), double_down_pick(&seed, "2026-03-02", 3));
        let hits = (1..=28).filter_map(|d| double_down_pick(&seed, &format!("2026-02-{d:02}"), 2)).collect::<Vec<_>>();
        assert!(!hits.is_empty() && hits.len() < 20, "{}", hits.len());
        assert!(hits.iter().all(|&i| i < 2));
    }

    #[test]
    fn xp_grows_with_the_hold() {
        assert_eq!(xp_for(30), 11);
        assert_eq!(xp_for(60), 12);
        assert_eq!(xp_for(MAX_TARGET_S), 30);
        assert_eq!(xp_for(10_000), 30);
        assert_eq!(double_xp_for(60), 36);
    }
}
