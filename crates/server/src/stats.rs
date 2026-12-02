//! History charts, personal records, lifetime totals and the player sheet.

use std::collections::BTreeMap;

use domain::{
    challenge::{self, ChallengeType},
    metrics::{self, TimedSet},
    objective::Objective,
    player::Rank,
};
use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use session_guard::AuthSession;
use sqlx::PgPool;
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::{
    account::{self, PlayerSummary},
    engine::{self, ACHIEVEMENTS, DayObjective},
    error::{ApiError, ApiResult},
    state::AppState,
    util::{fmt_date, fmt_ts, jts, now},
};

#[derive(Serialize, JsonSchema)]
pub struct HistoryPoint {
    pub date: String,
    pub target: u32,
    pub total: u32,
    /// Set size (reps) or distance tier (m).
    pub value: u32,
    pub timed_sets: u32,
    pub active_seconds: Option<f64>,
    pub span_seconds: Option<f64>,
    /// Reps per minute (runs: seconds per km).
    pub best_pace: Option<f64>,
    pub fastest_set_seconds: Option<f64>,
    pub fastest_100_seconds: Option<f64>,
}

#[derive(Deserialize, JsonSchema)]
pub struct HistoryQuery {
    pub objective: String,
    /// 7 to 365, default 30.
    pub days: Option<u32>,
}

#[derive(Serialize, JsonSchema)]
pub struct PersonalRecord {
    pub key: String,
    pub label: String,
    pub value: f64,
    /// `reps` | `m` | `s` | `rpm` | `s_per_km`
    pub unit: String,
    pub achieved_on: String,
}

#[derive(Serialize, JsonSchema)]
pub struct Totals {
    pub pushups: i64,
    pub situps: i64,
    pub squats: i64,
    pub run_m: i64,
    pub hold_seconds: i64,
    pub quests_completed: i64,
    pub days_logged: i64,
    pub challenges_completed: i64,
    /// Extras whose daily target was reached.
    pub extras_completed: i64,
    /// Days the ultra quest was completed.
    pub ultra_completed: i64,
}

#[derive(Serialize, JsonSchema)]
pub struct Stats {
    pub str: u32,
    pub vit: u32,
    pub agi: u32,
    pub end: u32,
    pub sen: u32,
}

#[derive(Serialize, JsonSchema)]
pub struct AchievementItem {
    pub slug: String,
    pub name: String,
    pub description: String,
    /// `quests` | `streak` | `level` | `rank` | `volume` | `running` | `speed` | `extras` | `challenges` | `special`
    pub category: String,
    /// Lucide icon name (kebab-case).
    pub icon: String,
    pub earned_at: Option<String>,
    /// Share of onboarded players who hold it, 0 to 100.
    pub global_pct: f64,
}

/// For each achievement slug, the percentage of onboarded players who earned it.
pub async fn achievement_rarity(db: &sqlx::PgPool) -> ApiResult<Vec<(String, f64)>> {
    Ok(sqlx::query_as(
        "WITH n AS (SELECT greatest(count(*), 1)::float8 AS n FROM users WHERE onboarded_at IS NOT NULL)
         SELECT a.slug, count(DISTINCT a.user_id)::float8 * 100 / n.n
           FROM achievements a JOIN users u ON u.id = a.user_id AND u.onboarded_at IS NOT NULL, n
          GROUP BY a.slug, n.n",
    )
    .fetch_all(db)
    .await?)
}

pub fn pct_of(rarity: &[(String, f64)], slug: &str) -> f64 {
    rarity.iter().find(|r| r.0 == slug).map_or(0.0, |r| (r.1 * 10.0).round() / 10.0)
}

#[derive(Serialize, JsonSchema)]
pub struct Player {
    #[serde(flatten)]
    pub summary: PlayerSummary,
    pub best_rank: String,
    pub stats: Stats,
    pub achievements: Vec<AchievementItem>,
}

#[derive(sqlx::FromRow)]
struct Entry {
    quest_date: Date,
    kind: String,
    target_ref: String,
    amount: i32,
    started_at: Option<OffsetDateTime>,
    ended_at: Option<OffsetDateTime>,
}

impl Entry {
    fn timed(&self) -> Option<TimedSet> {
        match (self.started_at, self.ended_at) {
            (Some(s), Some(e)) if e > s => {
                Some(TimedSet { started_at: jts(s), ended_at: jts(e), reps: self.amount.max(0) as u32 })
            }
            _ => None,
        }
    }
    fn seconds(&self) -> Option<f64> {
        self.timed().map(|t| t.seconds())
    }
    fn challenge_type(&self) -> Option<ChallengeType> {
        match self.kind.as_str() {
            "objective" => None,
            "extra" => Some(ChallengeType::Hold),
            _ => challenge::by_slug(&self.target_ref).map(|c| c.kind),
        }
    }
}

async fn entries(db: &PgPool, uid: Uuid, from: Option<Date>, objective: Option<&str>) -> ApiResult<Vec<Entry>> {
    Ok(sqlx::query_as(
        "SELECT quest_date, kind, target_ref, amount, started_at, ended_at FROM log_entries
         WHERE user_id = $1 AND deleted_at IS NULL AND ($2::date IS NULL OR quest_date >= $2)
           AND ($3::text IS NULL OR (kind = 'objective' AND target_ref = $3))
         ORDER BY quest_date, coalesce(started_at, occurred_at)",
    )
    .bind(uid)
    .bind(from)
    .bind(objective)
    .fetch_all(db)
    .await?)
}

/// History for one objective.
///
/// One point per quest day where the objective was part of the quest: target, total, and the
/// metrics from timed sets (pace, active time, fastest set, fastest 100).
///
/// # Metadata
///
/// @tag stats
#[rovo]
pub async fn history(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Query(q): Query<HistoryQuery>,
) -> ApiResult<Json<Vec<HistoryPoint>>> {
    let o = Objective::parse(&q.objective)
        .ok_or_else(|| ApiError::bad_request("unknown_objective", "Unknown objective."))?;
    let days = q.days.unwrap_or(30).clamp(7, 365);
    let uid = auth.subject;
    engine::sync_user(&s.db, uid, now()).await?;
    let mut conn = s.db.acquire().await?;
    let ctx = engine::load_ctx(&mut conn, uid).await?;
    let today = ctx.today(now());
    let from = today - time::Duration::days(i64::from(days) - 1);
    let rows: Vec<(Date, serde_json::Value)> =
        sqlx::query_as("SELECT date, prescription FROM quest_days WHERE user_id = $1 AND date >= $2 ORDER BY date")
            .bind(uid)
            .bind(from)
            .fetch_all(&mut *conn)
            .await?;
    drop(conn);
    let logs = entries(&s.db, uid, Some(from), Some(o.as_str())).await?;

    let mut out = Vec::new();
    for (date, presc) in rows {
        let objs: Vec<DayObjective> = serde_json::from_value(presc).unwrap_or_default();
        let Some(obj) = objs.into_iter().find(|x| x.objective == o && x.active) else { continue };
        let day: Vec<&Entry> = logs.iter().filter(|e| e.quest_date == date).collect();
        let total: u32 = day.iter().map(|e| e.amount.max(0) as u32).sum();
        let timed: Vec<TimedSet> = day.iter().filter_map(|e| e.timed()).collect();
        let point = if o.is_reps() {
            let m = metrics::set_metrics(&timed, obj.value);
            HistoryPoint {
                date: fmt_date(date),
                target: obj.target,
                total,
                value: obj.value,
                timed_sets: m.timed_sets,
                active_seconds: m.active_seconds,
                span_seconds: m.span_seconds,
                best_pace: m.best_pace,
                fastest_set_seconds: m.fastest_set_seconds,
                fastest_100_seconds: m.fastest_100_seconds,
            }
        } else {
            let secs: f64 = timed.iter().map(TimedSet::seconds).sum();
            let metres: u32 = timed.iter().map(|t| t.reps).sum();
            HistoryPoint {
                date: fmt_date(date),
                target: obj.target,
                total,
                value: obj.value,
                timed_sets: timed.len() as u32,
                active_seconds: (!timed.is_empty()).then_some(secs),
                span_seconds: None,
                best_pace: timed
                    .iter()
                    .filter(|t| t.reps >= 1000)
                    .filter_map(|t| metrics::run_pace(t.reps, t.seconds()))
                    .reduce(f64::min)
                    .or_else(|| metrics::run_pace(metres, secs)),
                fastest_set_seconds: None,
                fastest_100_seconds: None,
            }
        };
        out.push(point);
    }
    Ok(Json(out))
}

struct Best {
    value: f64,
    on: Date,
}

fn keep(map: &mut BTreeMap<&'static str, Best>, key: &'static str, value: f64, on: Date, higher: bool) {
    let better = map.get(key).is_none_or(|b| if higher { value > b.value } else { value < b.value });
    if better && value > 0.0 {
        map.insert(key, Best { value, on });
    }
}

/// Personal records.
///
/// # Metadata
///
/// @tag stats
#[rovo]
pub async fn records(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Vec<PersonalRecord>>> {
    let logs = entries(&s.db, auth.subject, None, None).await?;
    let mut best: BTreeMap<&'static str, Best> = BTreeMap::new();
    let mut by_day: BTreeMap<(Date, &str), i64> = BTreeMap::new();

    for e in logs.iter().filter(|e| e.kind == "objective") {
        let Some(o) = Objective::parse(&e.target_ref) else { continue };
        *by_day.entry((e.quest_date, o.as_str())).or_default() += i64::from(e.amount.max(0));
        let amount = f64::from(e.amount.max(0));
        match o {
            Objective::Pushups => keep(&mut best, "max_set_pushups", amount, e.quest_date, true),
            Objective::Situps => keep(&mut best, "max_set_situps", amount, e.quest_date, true),
            Objective::Squats => keep(&mut best, "max_set_squats", amount, e.quest_date, true),
            Objective::Run => {
                keep(&mut best, "longest_run", amount, e.quest_date, true);
                if let Some(p) =
                    e.seconds().filter(|_| e.amount >= 1000).and_then(|s| metrics::run_pace(e.amount as u32, s))
                {
                    keep(&mut best, "best_run_pace", p, e.quest_date, false);
                }
            }
        }
        if o.is_reps()
            && let Some(p) = e.timed().and_then(|t| t.pace()).filter(|_| e.amount >= 10)
        {
            let key = match o {
                Objective::Pushups => "best_pace_pushups",
                Objective::Situps => "best_pace_situps",
                _ => "best_pace_squats",
            };
            keep(&mut best, key, p, e.quest_date, true);
        }
    }
    for ((date, o), total) in &by_day {
        let key = match *o {
            "pushups" => "max_day_pushups",
            "situps" => "max_day_situps",
            "squats" => "max_day_squats",
            _ => "max_day_run",
        };
        keep(&mut best, key, *total as f64, *date, true);
    }
    // Fastest 100 per objective, per day.
    for o in Objective::REPS {
        let mut dates: Vec<Date> =
            logs.iter().filter(|e| e.kind == "objective" && e.target_ref == o.as_str()).map(|e| e.quest_date).collect();
        dates.dedup();
        for d in dates {
            let mut sets: Vec<TimedSet> = logs
                .iter()
                .filter(|e| e.kind == "objective" && e.target_ref == o.as_str() && e.quest_date == d)
                .filter_map(Entry::timed)
                .collect();
            sets.sort_by_key(|t| t.started_at);
            if let Some(t) = metrics::fastest_n(&sets, 100) {
                let key = match o {
                    Objective::Pushups => "fastest_100_pushups",
                    Objective::Situps => "fastest_100_situps",
                    _ => "fastest_100_squats",
                };
                keep(&mut best, key, t, d, false);
            }
        }
    }
    for e in logs.iter().filter(|e| e.kind != "objective") {
        match e.challenge_type() {
            Some(ChallengeType::Hold) => keep(&mut best, "longest_hold", f64::from(e.amount), e.quest_date, true),
            Some(ChallengeType::TimeTrial) if e.amount >= 100 => {
                if let Some(s) = e.seconds() {
                    keep(&mut best, "time_trial", s, e.quest_date, false);
                }
            }
            _ => {}
        }
    }

    let meta = |key: &str| -> (&'static str, &'static str) {
        match key {
            "max_set_pushups" => ("Biggest push-up set", "reps"),
            "max_set_situps" => ("Biggest sit-up set", "reps"),
            "max_set_squats" => ("Biggest squat set", "reps"),
            "max_day_pushups" => ("Most push-ups in a day", "reps"),
            "max_day_situps" => ("Most sit-ups in a day", "reps"),
            "max_day_squats" => ("Most squats in a day", "reps"),
            "max_day_run" => ("Longest day of running", "m"),
            "longest_run" => ("Longest single run", "m"),
            "best_run_pace" => ("Best run pace (1 km+)", "s_per_km"),
            "best_pace_pushups" => ("Fastest push-up pace", "rpm"),
            "best_pace_situps" => ("Fastest sit-up pace", "rpm"),
            "best_pace_squats" => ("Fastest squat pace", "rpm"),
            "fastest_100_pushups" => ("Fastest 100 push-ups", "s"),
            "fastest_100_situps" => ("Fastest 100 sit-ups", "s"),
            "fastest_100_squats" => ("Fastest 100 squats", "s"),
            "longest_hold" => ("Longest hold", "s"),
            "time_trial" => ("Best time trial", "s"),
            _ => ("", ""),
        }
    };
    let out = best
        .into_iter()
        .map(|(key, b)| {
            let (label, unit) = meta(key);
            PersonalRecord {
                key: key.into(),
                label: label.into(),
                value: (b.value * 10.0).round() / 10.0,
                unit: unit.into(),
                achieved_on: fmt_date(b.on),
            }
        })
        .collect();
    Ok(Json(out))
}

pub async fn load_totals(db: &PgPool, uid: Uuid) -> ApiResult<Totals> {
    let sums: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT kind, target_ref, sum(amount)::bigint FROM log_entries WHERE user_id = $1 AND deleted_at IS NULL GROUP BY 1, 2",
    )
    .bind(uid)
    .fetch_all(db)
    .await?;
    let obj = |o: &str| sums.iter().filter(|s| s.0 == "objective" && s.1 == o).map(|s| s.2).sum::<i64>();
    let hold_seconds = sums
        .iter()
        .filter(|s| {
            s.0 == "extra"
                || (s.0 != "objective"
                    && challenge::by_slug(&s.1)
                        .is_some_and(|c| matches!(c.kind, ChallengeType::Hold | ChallengeType::Timer)))
        })
        .map(|s| s.2)
        .sum();
    let (days_logged,): (i64,) =
        sqlx::query_as("SELECT count(DISTINCT quest_date) FROM log_entries WHERE user_id = $1 AND deleted_at IS NULL")
            .bind(uid)
            .fetch_one(db)
            .await?;
    let mut conn = db.acquire().await?;
    let (quests_completed, challenges_completed, extras_completed, ultra_completed) =
        engine::lifetime_counts(&mut conn, uid).await?;
    Ok(Totals {
        pushups: obj("pushups"),
        situps: obj("situps"),
        squats: obj("squats"),
        run_m: obj("run"),
        hold_seconds,
        quests_completed,
        days_logged,
        challenges_completed,
        extras_completed,
        ultra_completed,
    })
}

/// Lifetime totals.
///
/// # Metadata
///
/// @tag stats
#[rovo]
pub async fn totals(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Totals>> {
    Ok(Json(load_totals(&s.db, auth.subject).await?))
}

/// The five stats, derived from lifetime totals and habits.
pub async fn compute_stats(db: &PgPool, uid: Uuid, p: &account::PlayerRow, t: &Totals) -> ApiResult<Stats> {
    let (run_s, run_m): (Option<f64>, Option<i64>) = sqlx::query_as(
        "SELECT sum(extract(epoch FROM ended_at - started_at))::float8, sum(amount)::bigint FROM log_entries
         WHERE user_id = $1 AND kind = 'objective' AND target_ref = 'run' AND started_at IS NOT NULL AND ended_at > started_at
           AND deleted_at IS NULL",
    )
    .bind(uid)
    .fetch_one(db)
    .await?;
    let pace = match (run_s, run_m) {
        (Some(s), Some(m)) => metrics::run_pace(m.max(0) as u32, s),
        _ => None,
    };
    let pace_bonus = pace.map_or(0.0, |p| ((480.0 - p) / 20.0).clamp(0.0, 10.0));
    let (trials,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM log_entries WHERE user_id = $1 AND kind NOT IN ('objective', 'extra') AND deleted_at IS NULL AND target_ref = ANY($2)",
    )
    .bind(uid)
    .bind(challenge::CATALOG.iter().filter(|c| c.kind == ChallengeType::TimeTrial).map(|c| c.slug.to_owned()).collect::<Vec<_>>())
    .fetch_one(db)
    .await?;
    // Share of logged days whose first entry came before the evening reminder.
    let (early, logged): (i64, i64) = sqlx::query_as(
        "WITH firsts AS (
           SELECT q.starts_at, min(l.occurred_at) AS first_at FROM quest_days q
           JOIN log_entries l ON l.user_id = q.user_id AND l.quest_date = q.date AND l.deleted_at IS NULL
           WHERE q.user_id = $1 GROUP BY q.date, q.starts_at
         )
         SELECT count(*) FILTER (WHERE first_at - starts_at <
                  make_interval(mins => ((coalesce(r.local_minute, 1200) - u.reset_hour * 60 + 1440) % 1440)::int)),
                count(*)
         FROM firsts, users u LEFT JOIN reminders r ON r.user_id = u.id AND r.kind = 'evening'
         WHERE u.id = $1",
    )
    .bind(uid)
    .fetch_one(db)
    .await?;
    let consistency = if logged == 0 { 0.0 } else { early as f64 / logged as f64 };

    Ok(Stats {
        str: stat((t.pushups + t.squats) as f64 / 1000.0),
        vit: stat(t.situps as f64 / 500.0 + t.hold_seconds as f64 / 600.0),
        agi: stat(t.run_m as f64 / 10_000.0 + pace_bonus),
        end: stat(f64::from(p.streak_best) / 7.0 + trials as f64 / 2.0 + f64::from(p.full_quest_days) / 10.0),
        sen: stat(consistency * 20.0 * (logged.min(30) as f64 / 30.0)),
    })
}

fn stat(base: f64) -> u32 {
    (10.0 + base).floor().clamp(10.0, 999.0) as u32
}

/// Player sheet.
///
/// Level, rank, streak, the five stats (derived from lifetime totals) and achievements.
///
/// # Metadata
///
/// @tag stats
#[rovo]
pub async fn get_player(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Player>> {
    let uid = auth.subject;
    engine::sync_user(&s.db, uid, now()).await?;
    let p = account::load_player(&s.db, uid).await?;
    let (penalty_mode,): (String,) =
        sqlx::query_as("SELECT penalty_mode FROM users WHERE id = $1").bind(uid).fetch_one(&s.db).await?;
    let t = load_totals(&s.db, uid).await?;

    let stats = compute_stats(&s.db, uid, &p, &t).await?;

    let earned: Vec<(String, OffsetDateTime)> =
        sqlx::query_as("SELECT slug, earned_at FROM achievements WHERE user_id = $1")
            .bind(uid)
            .fetch_all(&s.db)
            .await?;
    let rarity = achievement_rarity(&s.db).await?;
    let achievements = ACHIEVEMENTS
        .iter()
        .map(|a| AchievementItem {
            slug: a.slug.into(),
            name: a.name.into(),
            description: a.description.into(),
            category: a.category.into(),
            icon: a.icon.into(),
            earned_at: earned.iter().find(|e| e.0 == a.slug).map(|e| fmt_ts(e.1)),
            global_pct: pct_of(&rarity, a.slug),
        })
        .collect();

    Ok(Json(Player {
        summary: p.summary(&penalty_mode),
        best_rank: Rank::parse(&p.best_rank).as_str().into(),
        stats,
        achievements,
    }))
}
