//! Quest days, logging, feedback, rest days, rerolls and system events.

use domain::{challenge, day, extras, player};
use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use session_guard::AuthSession;
use sqlx::{PgConnection, PgPool};
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::{
    engine::{self, DAY_COLUMNS, DayRow, UserCtx},
    error::{ApiError, ApiResult},
    state::AppState,
    util::{fmt_date, fmt_opt_ts, fmt_ts, jdate, jts, now, parse_date, parse_ts},
};

#[derive(Serialize, JsonSchema)]
pub struct ObjectiveState {
    /// `pushups` | `situps` | `squats` | `run`
    pub objective: String,
    /// `reps` | `m`
    pub unit: String,
    pub tier: usize,
    /// Target total in force: doubled while the ultra quest is on.
    pub target: u32,
    /// The normal (non-ultra) target. Equal to `target` when ultra is off.
    pub base_target: u32,
    /// Set sizes in force (empty for the run); repeated twice while ultra is on.
    pub sets: Vec<u32>,
    pub done: u32,
    /// `done >= target` (the ultra target while ultra is on).
    pub complete: bool,
    /// `done >= base_target`. This is what completes the day.
    pub base_complete: bool,
    /// `false` = locked by the Awakening week or disabled.
    pub active: bool,
    /// Awakening day it unlocks on.
    pub locked_until_day: Option<i16>,
    pub disabled: bool,
}

#[derive(Serialize, JsonSchema)]
pub struct ExtraState {
    pub slug: String,
    pub name: String,
    /// How to do it.
    pub description: String,
    /// `core` | `mobility`
    pub category: String,
    /// Switch sides halfway; time adds up.
    pub per_side: bool,
    /// Seconds to hold today: twice `base_target` when the double down was taken.
    pub target: u32,
    /// The day's hold before any double down.
    pub base_target: u32,
    /// Seconds logged.
    pub done: u32,
    /// `done >= target`.
    pub complete: bool,
    /// Today's double down is on offer for this extra.
    pub offer: bool,
    /// The double down was taken.
    pub doubled: bool,
    /// XP for reaching `base_target`.
    pub xp: u32,
    /// XP for a double down held all the way (`2 x base_target`).
    pub double_xp: u32,
}

#[derive(Serialize, JsonSchema)]
pub struct TaskState {
    pub slug: String,
    pub name: String,
    pub description: String,
    /// `reps` | `hold` | `timer` | `time_trial`
    #[serde(rename = "type")]
    pub kind: String,
    /// `reps` | `s`
    pub unit: String,
    pub target: u32,
    pub done: u32,
    pub complete: bool,
}

#[derive(Serialize, JsonSchema)]
pub struct ChallengeState {
    #[serde(flatten)]
    pub task: TaskState,
    pub rerolls_left: u32,
}

#[derive(Serialize, JsonSchema)]
pub struct LogEntry {
    pub id: Uuid,
    pub quest_date: String,
    /// `objective` | `challenge` | `penalty` | `extra`
    pub kind: String,
    /// Objective, challenge or extra slug.
    pub target_ref: String,
    /// Reps, metres or seconds.
    pub amount: i32,
    pub occurred_at: String,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub rep_offsets_ms: Option<Vec<i32>>,
    pub walked: bool,
    pub backfilled: bool,
}

#[derive(Serialize, JsonSchema)]
pub struct Suggestion {
    pub objective: String,
    /// Always `down`.
    pub direction: String,
    pub from_tier: i16,
    pub to_tier: i16,
    pub reason: String,
}

#[derive(Serialize, JsonSchema)]
pub struct SystemEvent {
    pub id: Uuid,
    /// `level_up` | `tier_up` | `promotion` | `rank_up` | `unlock` | `achievement` | `penalty` | `quest_complete`
    pub kind: String,
    pub title: String,
    pub body: String,
    pub created_at: String,
}

#[derive(Serialize, JsonSchema)]
pub struct QuestDay {
    pub date: String,
    /// `open` | `completed` | `failed` | `rest` | `paused`
    pub status: String,
    pub complete: bool,
    pub starts_at: String,
    pub resets_at: String,
    /// Today, or yesterday until 12:00.
    pub editable: bool,
    /// 1–7 during the Awakening week.
    pub awakening_day: Option<i16>,
    pub objectives: Vec<ObjectiveState>,
    pub challenge: Option<ChallengeState>,
    pub penalty: Option<TaskState>,
    /// Optional extras scheduled for this weekday (empty when none).
    pub extras: Vec<ExtraState>,
    /// The ultra quest (doubled targets) is on.
    pub ultra: bool,
    /// Every objective reached its doubled target. Set when the day is finalized.
    pub ultra_complete: bool,
    /// XP this day awards: what was awarded once finalized, otherwise what finalizing it right now
    /// would award given current progress (streak bonus, ultra doubling and extras included;
    /// negative for an incomplete day in hardcore mode).
    pub xp_preview: i64,
    pub entries: Vec<LogEntry>,
    /// `easy` | `good` | `hard`
    pub feedback: Option<String>,
    pub rest_tokens: i32,
    pub suggestions: Vec<Suggestion>,
    /// Unseen notifications to show.
    pub events: Vec<SystemEvent>,
}

#[derive(Serialize, JsonSchema)]
pub struct CalendarDay {
    pub date: String,
    pub status: String,
    /// 0..1
    pub completion: f64,
}

#[derive(Deserialize, JsonSchema)]
pub struct CalendarQuery {
    pub from: String,
    pub to: String,
}

#[derive(Deserialize, JsonSchema)]
pub struct LogInput {
    /// `objective` | `challenge` | `penalty` | `extra` (amount in seconds)
    pub kind: String,
    pub target_ref: String,
    pub amount: i32,
    /// Client time; future values are clamped.
    pub occurred_at: String,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    /// Tap-to-count: ms since `started_at`.
    pub rep_offsets_ms: Option<Vec<i32>>,
    pub walked: Option<bool>,
    /// Only to backfill yesterday.
    pub quest_date: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
pub struct FeedbackInput {
    /// `easy` | `good` | `hard`
    pub feedback: String,
}

#[derive(sqlx::FromRow)]
struct EntryRow {
    id: Uuid,
    quest_date: Date,
    kind: String,
    target_ref: String,
    amount: i32,
    occurred_at: OffsetDateTime,
    started_at: Option<OffsetDateTime>,
    ended_at: Option<OffsetDateTime>,
    rep_offsets_ms: Option<Vec<i32>>,
    walked: bool,
    backfilled: bool,
}

const ENTRY_COLUMNS: &str =
    "id, quest_date, kind, target_ref, amount, occurred_at, started_at, ended_at, rep_offsets_ms, walked, backfilled";

fn entry(e: EntryRow) -> LogEntry {
    LogEntry {
        id: e.id,
        quest_date: fmt_date(e.quest_date),
        kind: e.kind,
        target_ref: e.target_ref,
        amount: e.amount,
        occurred_at: fmt_ts(e.occurred_at),
        started_at: fmt_opt_ts(e.started_at),
        ended_at: fmt_opt_ts(e.ended_at),
        rep_offsets_ms: e.rep_offsets_ms,
        walked: e.walked,
        backfilled: e.backfilled,
    }
}

fn task(slug: &str, target: i32, done: u32) -> Option<TaskState> {
    let c = challenge::by_slug(slug)?;
    let target = target.max(0) as u32;
    Some(TaskState {
        slug: c.slug.to_owned(),
        name: c.name.to_owned(),
        description: c.description.to_owned(),
        kind: c.kind.as_str().to_owned(),
        unit: c.kind.unit().to_owned(),
        target,
        done,
        complete: done >= target,
    })
}

async fn today_row(conn: &mut PgConnection, user_id: Uuid) -> ApiResult<DayRow> {
    sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {DAY_COLUMNS} FROM quest_days WHERE user_id = $1 ORDER BY date DESC LIMIT 1"
    )))
    .bind(user_id)
    .fetch_optional(conn)
    .await?
    .ok_or_else(|| ApiError::conflict("not_onboarded", "Finish onboarding first."))
}

fn is_editable(ctx: &UserCtx, row: &DayRow, today: Date, at: OffsetDateTime) -> bool {
    row.finalized_at.is_none() && (row.date == today || day::is_editable(jdate(row.date), jts(at), &ctx.tz(), ctx.rh()))
}

pub async fn build_quest_day(conn: &mut PgConnection, ctx: &UserCtx, row: &DayRow, today: Date) -> ApiResult<QuestDay> {
    let uid = ctx.id;
    let done = engine::day_done(conn, uid, row.date).await?;
    let objectives = row
        .objectives()
        .into_iter()
        .map(|o| {
            let d = engine::done_of(&done, "objective", o.objective.as_str());
            let (target, sets) = row.effective(&o);
            ObjectiveState {
                objective: o.objective.as_str().to_owned(),
                unit: o.objective.unit().as_str().to_owned(),
                tier: o.tier,
                target,
                base_target: o.target,
                sets,
                done: d,
                complete: d >= target,
                base_complete: d >= o.target,
                active: o.active,
                locked_until_day: o.locked_until_day,
                disabled: o.disabled,
            }
        })
        .collect();
    let extras: Vec<ExtraState> = row
        .day_extras()
        .into_iter()
        .filter_map(|e| {
            let c = extras::by_slug(&e.slug)?;
            let done = engine::done_of(&done, "extra", &e.slug);
            Some(ExtraState {
                name: c.name.to_owned(),
                description: c.description.to_owned(),
                category: c.category.as_str().to_owned(),
                per_side: c.per_side,
                target: e.goal(),
                base_target: e.target,
                done,
                complete: done >= e.goal(),
                offer: e.offer,
                doubled: e.doubled,
                xp: extras::xp_for(e.target),
                double_xp: extras::double_xp_for(e.target),
                slug: e.slug,
            })
        })
        .collect();
    let (xp, rest_tokens, streak): (i64, i32, i32) =
        sqlx::query_as("SELECT xp, rest_tokens, streak_current FROM player WHERE user_id = $1")
            .bind(uid)
            .fetch_one(&mut *conn)
            .await?;
    let level = player::level_for(xp.max(0) as u64).level;
    let xp_preview = if row.finalized_at.is_some() {
        i64::from(row.xp_awarded)
    } else {
        engine::day_outcome(row, &done, streak.max(0) as u32, player::PenaltyMode::parse(&ctx.penalty_mode), xp).xp
    };
    let challenge = match (&row.challenge_slug, row.challenge_target) {
        (Some(s), Some(t)) => task(s, t, engine::done_of(&done, "challenge", s)).map(|task| ChallengeState {
            rerolls_left: if level >= 5 && row.finalized_at.is_none() && task.done == 0 {
                (1 - row.rerolls_used).max(0) as u32
            } else {
                0
            },
            task,
        }),
        _ => None,
    };
    let penalty = match (&row.penalty_slug, row.penalty_target) {
        (Some(s), Some(t)) => task(s, t, engine::done_of(&done, "penalty", s)),
        _ => None,
    };
    let entries: Vec<EntryRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {ENTRY_COLUMNS} FROM log_entries WHERE user_id = $1 AND quest_date = $2 AND deleted_at IS NULL ORDER BY occurred_at"
    )))
    .bind(uid)
    .bind(row.date)
    .fetch_all(&mut *conn)
    .await?;
    let suggestions: Vec<(String, i16, i16, String)> = sqlx::query_as(
        "SELECT objective, from_tier, to_tier, reason FROM tier_suggestions WHERE user_id = $1 ORDER BY objective",
    )
    .bind(uid)
    .fetch_all(&mut *conn)
    .await?;
    let events: Vec<(Uuid, String, String, String, OffsetDateTime)> = sqlx::query_as(
        "SELECT id, kind, title, body, created_at FROM system_events WHERE user_id = $1 AND seen_at IS NULL ORDER BY created_at LIMIT 20",
    )
    .bind(uid)
    .fetch_all(&mut *conn)
    .await?;

    Ok(QuestDay {
        date: fmt_date(row.date),
        status: row.status.clone(),
        complete: engine::day_complete(row, &done),
        starts_at: fmt_ts(row.starts_at),
        resets_at: fmt_ts(row.ends_at),
        editable: is_editable(ctx, row, today, now()),
        awakening_day: row.awakening_day,
        objectives,
        challenge,
        penalty,
        extras,
        ultra: row.ultra,
        ultra_complete: row.ultra_complete || (row.finalized_at.is_none() && engine::ultra_met(row, &done)),
        xp_preview,
        entries: entries.into_iter().map(entry).collect(),
        feedback: row.feedback.clone(),
        rest_tokens,
        suggestions: suggestions
            .into_iter()
            .map(|(objective, from_tier, to_tier, reason)| Suggestion {
                objective,
                direction: "down".into(),
                from_tier,
                to_tier,
                reason,
            })
            .collect(),
        events: events
            .into_iter()
            .map(|(id, kind, title, body, created_at)| SystemEvent {
                id,
                kind,
                title,
                body,
                created_at: fmt_ts(created_at),
            })
            .collect(),
    })
}

/// Syncs, then renders the given day (today when `None`).
async fn render(db: &PgPool, uid: Uuid, date: Option<Date>) -> ApiResult<QuestDay> {
    engine::sync_user(db, uid, now()).await?;
    let mut conn = db.acquire().await?;
    let ctx = engine::load_ctx(&mut conn, uid).await?;
    let today = today_row(&mut conn, uid).await?;
    let row = match date {
        None => today.clone(),
        Some(d) => engine::load_day(&mut conn, uid, d)
            .await?
            .ok_or_else(|| ApiError::not_found("quest_not_found", "No quest on that day."))?,
    };
    build_quest_day(&mut conn, &ctx, &row, today.date).await
}

/// Today's quest.
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn get_today(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<QuestDay>> {
    Ok(Json(render(&s.db, auth.subject, None).await?))
}

/// A past quest day.
///
/// # Path Parameters
///
/// date: Quest date (YYYY-MM-DD)
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn by_date(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(date): Path<String>,
) -> ApiResult<Json<QuestDay>> {
    Ok(Json(render(&s.db, auth.subject, Some(parse_date(&date)?)).await?))
}

/// Calendar.
///
/// Status and completion (0..1) per day in a date range (at most 400 days).
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn calendar(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Query(q): Query<CalendarQuery>,
) -> ApiResult<Json<Vec<CalendarDay>>> {
    let (from, to) = (parse_date(&q.from)?, parse_date(&q.to)?);
    if to < from || (to - from).whole_days() > 400 {
        return Err(ApiError::bad_request("invalid_range", "`from` must be before `to`, at most 400 days apart."));
    }
    engine::sync_user(&s.db, auth.subject, now()).await?;
    Ok(Json(calendar_days(&s.db, auth.subject, from, to).await?))
}

/// Quest days between two dates with how much of each was done (against the normal targets).
pub async fn calendar_days(db: &PgPool, uid: Uuid, from: Date, to: Date) -> ApiResult<Vec<CalendarDay>> {
    let rows: Vec<(Date, String, serde_json::Value)> = sqlx::query_as(
        "SELECT date, status, prescription FROM quest_days WHERE user_id = $1 AND date BETWEEN $2 AND $3 ORDER BY date",
    )
    .bind(uid)
    .bind(from)
    .bind(to)
    .fetch_all(db)
    .await?;
    let sums: Vec<(Date, String, i64)> = sqlx::query_as(
        "SELECT quest_date, target_ref, sum(amount)::bigint FROM log_entries WHERE user_id = $1 AND kind = 'objective'
         AND quest_date BETWEEN $2 AND $3 AND deleted_at IS NULL GROUP BY 1, 2",
    )
    .bind(uid)
    .bind(from)
    .bind(to)
    .fetch_all(db)
    .await?;
    let out = rows
        .into_iter()
        .map(|(date, status, presc)| {
            let objs: Vec<engine::DayObjective> = serde_json::from_value(presc).unwrap_or_default();
            let active: Vec<_> = objs.iter().filter(|o| o.active).collect();
            let completion = if active.is_empty() {
                0.0
            } else {
                active
                    .iter()
                    .map(|o| {
                        let d = sums.iter().find(|x| x.0 == date && x.1 == o.objective.as_str()).map_or(0, |x| x.2);
                        (d as f64 / f64::from(o.target.max(1))).min(1.0)
                    })
                    .sum::<f64>()
                    / active.len() as f64
            };
            CalendarDay { date: fmt_date(date), status, completion }
        })
        .collect();
    Ok(out)
}

fn amount_limit(kind: &str, unit: &str) -> i32 {
    match (kind, unit) {
        (_, "m") => 100_000,
        (_, "s") => 4 * 3600,
        _ => 2000,
    }
}

/// Log a set, hold or run.
///
/// Idempotent: the client picks the id (UUIDv7) and can retry. Returns the entry's quest day.
///
/// # Path Parameters
///
/// id: Entry id, chosen by the client
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn put_log(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(id): Path<Uuid>,
    Json(b): Json<LogInput>,
) -> ApiResult<Json<QuestDay>> {
    let uid = auth.subject;
    let at = now();
    engine::sync_user(&s.db, uid, at).await?;
    let mut tx = s.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(&mut *tx).await?;
    let ctx = engine::load_ctx(&mut tx, uid).await?;
    let today = today_row(&mut tx, uid).await?;

    let existing: Option<(Uuid, Date)> = sqlx::query_as("SELECT user_id, quest_date FROM log_entries WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    let date = match (&existing, &b.quest_date) {
        (Some((owner, _)), _) if *owner != uid => {
            return Err(ApiError::conflict("id_taken", "This entry id is already used."));
        }
        (Some((_, d)), _) => *d,
        (None, Some(d)) => parse_date(d)?,
        (None, None) => today.date,
    };
    let row = engine::load_day(&mut tx, uid, date)
        .await?
        .ok_or_else(|| ApiError::not_found("quest_not_found", "No quest on that day."))?;
    if !is_editable(&ctx, &row, today.date, at) {
        return Err(ApiError::conflict("day_locked", "That day can no longer be changed."));
    }

    // What is being logged.
    let unit = match b.kind.as_str() {
        "objective" => {
            let o = row
                .objectives()
                .into_iter()
                .find(|o| o.objective.as_str() == b.target_ref)
                .ok_or_else(|| ApiError::bad_request("invalid_target", "Unknown objective."))?;
            if !o.active {
                return Err(ApiError::conflict("objective_locked", "This objective is not part of today's quest."));
            }
            o.objective.unit().as_str()
        }
        "challenge" | "penalty" => {
            let slug = if b.kind == "challenge" { &row.challenge_slug } else { &row.penalty_slug };
            if slug.as_deref() != Some(b.target_ref.as_str()) {
                return Err(ApiError::bad_request(
                    "invalid_target",
                    format!("No {} {:?} on that day.", b.kind, b.target_ref),
                ));
            }
            challenge::by_slug(&b.target_ref).map_or("reps", |c| c.kind.unit())
        }
        "extra" => {
            if !row.day_extras().iter().any(|e| e.slug == b.target_ref) {
                return Err(ApiError::bad_request("invalid_target", "That extra is not scheduled on that day."));
            }
            "s"
        }
        _ => return Err(ApiError::bad_request("invalid_kind", "kind must be objective, challenge, penalty or extra")),
    };
    if b.amount < 0 || b.amount > amount_limit(&b.kind, unit) {
        return Err(ApiError::bad_request(
            "invalid_amount",
            format!("amount must be 0 to {}", amount_limit(&b.kind, unit)),
        ));
    }

    let occurred_at = parse_ts(&b.occurred_at)?.min(at);
    let started_at = b.started_at.as_deref().map(parse_ts).transpose()?;
    let ended_at = b.ended_at.as_deref().map(parse_ts).transpose()?.map(|e| e.min(at));
    let (started_at, ended_at) = match (started_at, ended_at) {
        (Some(s), Some(e)) if e > s && (e - s).whole_hours() <= 6 => (Some(s), Some(e)),
        (None, None) => (None, None),
        _ => {
            return Err(ApiError::bad_request(
                "invalid_timing",
                "started_at and ended_at go together, with ended_at later.",
            ));
        }
    };
    let rep_offsets = match b.rep_offsets_ms {
        Some(v) if v.len() > 1000 || v.iter().any(|x| *x < 0) => {
            return Err(ApiError::bad_request("invalid_rep_offsets", "At most 1000 non-negative offsets."));
        }
        Some(v) if started_at.is_none() => {
            let _ = v;
            None
        }
        other => other,
    };

    let done_before = engine::day_done(&mut tx, uid, row.date).await?;
    let was_complete = engine::day_complete(&row, &done_before);
    let was_ultra = engine::ultra_met(&row, &done_before);

    sqlx::query(
        "INSERT INTO log_entries (id, user_id, quest_date, kind, target_ref, amount, occurred_at, started_at, ended_at,
             rep_offsets_ms, walked, backfilled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (id) DO UPDATE SET kind = $4, target_ref = $5, amount = $6, occurred_at = $7, started_at = $8,
             ended_at = $9, rep_offsets_ms = $10, walked = $11, deleted_at = NULL",
    )
    .bind(id)
    .bind(uid)
    .bind(row.date)
    .bind(&b.kind)
    .bind(&b.target_ref)
    .bind(b.amount)
    .bind(occurred_at)
    .bind(started_at)
    .bind(ended_at)
    .bind(rep_offsets)
    .bind(b.walked.unwrap_or(false))
    .bind(row.date != today.date)
    .execute(&mut *tx)
    .await?;

    let done_after = engine::day_done(&mut tx, uid, row.date).await?;
    if !was_complete && engine::day_complete(&row, &done_after) && row.status == "open" {
        engine::event(
            &mut tx,
            uid,
            "quest_complete",
            "Daily quest complete",
            "All of today's objectives are done. Rewards come at the reset.",
        )
        .await?;
    }
    if !was_ultra && engine::ultra_met(&row, &done_after) && row.status == "open" {
        engine::event(
            &mut tx,
            uid,
            "quest_complete",
            "Ultra quest complete",
            "Every objective hit its doubled target. Double XP comes at the reset.",
        )
        .await?;
    }
    let qd = build_quest_day(&mut tx, &ctx, &row, today.date).await?;
    tx.commit().await?;
    Ok(Json(qd))
}

/// Delete a log entry.
///
/// # Path Parameters
///
/// id: Entry id
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn delete_log(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<QuestDay>> {
    let uid = auth.subject;
    let at = now();
    engine::sync_user(&s.db, uid, at).await?;
    let mut tx = s.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(&mut *tx).await?;
    let ctx = engine::load_ctx(&mut tx, uid).await?;
    let today = today_row(&mut tx, uid).await?;
    let (date,): (Date,) = sqlx::query_as("SELECT quest_date FROM log_entries WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(uid)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("not_found", "Entry not found."))?;
    let row = engine::load_day(&mut tx, uid, date)
        .await?
        .ok_or_else(|| ApiError::not_found("not_found", "Entry not found."))?;
    if !is_editable(&ctx, &row, today.date, at) {
        return Err(ApiError::conflict("day_locked", "That day can no longer be changed."));
    }
    sqlx::query("UPDATE log_entries SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let qd = build_quest_day(&mut tx, &ctx, &row, today.date).await?;
    tx.commit().await?;
    Ok(Json(qd))
}

/// Rate a day.
///
/// How hard the day felt; steers promotions. Only before the day is finalized.
///
/// # Path Parameters
///
/// date: Quest date (YYYY-MM-DD)
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn put_feedback(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(date): Path<String>,
    Json(b): Json<FeedbackInput>,
) -> ApiResult<Json<QuestDay>> {
    let date = parse_date(&date)?;
    if domain::progression::Feedback::parse(&b.feedback).is_none() {
        return Err(ApiError::bad_request("invalid_feedback", "feedback must be easy, good or hard"));
    }
    engine::sync_user(&s.db, auth.subject, now()).await?;
    let n =
        sqlx::query("UPDATE quest_days SET feedback = $3 WHERE user_id = $1 AND date = $2 AND finalized_at IS NULL")
            .bind(auth.subject)
            .bind(date)
            .bind(&b.feedback)
            .execute(&s.db)
            .await?
            .rows_affected();
    if n == 0 {
        return Err(ApiError::conflict("day_locked", "That day can no longer be changed."));
    }
    Ok(Json(render(&s.db, auth.subject, Some(date)).await?))
}

/// Take a rest day.
///
/// Spends a rest token: today counts for the streak without training.
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn rest(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<QuestDay>> {
    let uid = auth.subject;
    engine::sync_user(&s.db, uid, now()).await?;
    let mut tx = s.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(&mut *tx).await?;
    let today = today_row(&mut tx, uid).await?;
    if today.status != "open" || today.finalized_at.is_some() {
        return Err(ApiError::conflict("not_open", "Today is not an open quest day."));
    }
    let n = sqlx::query("UPDATE player SET rest_tokens = rest_tokens - 1 WHERE user_id = $1 AND rest_tokens > 0")
        .bind(uid)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(ApiError::conflict("no_rest_tokens", "No rest tokens left. You earn one every 7-day streak."));
    }
    sqlx::query("UPDATE quest_days SET status = 'rest' WHERE user_id = $1 AND date = $2")
        .bind(uid)
        .bind(today.date)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(render(&s.db, uid, None).await?))
}

/// Reroll today's challenge.
///
/// Once a day from level 5, before logging anything for it.
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn reroll(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<QuestDay>> {
    let uid = auth.subject;
    engine::sync_user(&s.db, uid, now()).await?;
    let mut tx = s.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(&mut *tx).await?;
    let ctx = engine::load_ctx(&mut tx, uid).await?;
    let today = today_row(&mut tx, uid).await?;
    let no = || ApiError::conflict("no_rerolls", "No reroll available.");
    let (xp,): (i64,) =
        sqlx::query_as("SELECT xp FROM player WHERE user_id = $1").bind(uid).fetch_one(&mut *tx).await?;
    let Some(current) = today.challenge_slug.clone() else { return Err(no()) };
    let done = engine::day_done(&mut tx, uid, today.date).await?;
    if player::level_for(xp.max(0) as u64).level < 5
        || today.rerolls_used >= 1
        || engine::done_of(&done, "challenge", &current) > 0
        || today.finalized_at.is_some()
    {
        return Err(no());
    }
    let next =
        engine::pick_challenge(&mut tx, &ctx, today.date, (today.rerolls_used + 1) as u32, Some(&current)).await?;
    let Some((slug, target)) = next else { return Err(no()) };
    sqlx::query(
        "UPDATE quest_days SET challenge_slug = $3, challenge_target = $4, rerolls_used = rerolls_used + 1 WHERE user_id = $1 AND date = $2",
    )
    .bind(uid)
    .bind(today.date)
    .bind(slug)
    .bind(target as i32)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(render(&s.db, uid, None).await?))
}

/// Mark a system event as seen.
///
/// # Path Parameters
///
/// id: Event id
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn event_seen(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    sqlx::query("UPDATE system_events SET seen_at = now() WHERE id = $1 AND user_id = $2 AND seen_at IS NULL")
        .bind(id)
        .bind(auth.subject)
        .execute(&s.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, JsonSchema)]
pub struct UltraInput {
    pub on: bool,
}

/// Turn the ultra quest on or off for today.
///
/// Ultra doubles every active objective's target (and repeats the sets twice). Finishing the
/// normal targets still completes the day; finishing the doubled targets as well triples the
/// day's quest XP at the reset. Only while today is open and not finalized: not on rest days,
/// paused days or during the Awakening week. Turning it off restores the normal targets.
///
/// # Metadata
///
/// @tag quest
#[rovo]
pub async fn ultra(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<UltraInput>,
) -> ApiResult<Json<QuestDay>> {
    let uid = auth.subject;
    engine::sync_user(&s.db, uid, now()).await?;
    let mut tx = s.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(&mut *tx).await?;
    let today = today_row(&mut tx, uid).await?;
    if today.status != "open" || today.finalized_at.is_some() {
        return Err(ApiError::conflict("not_open", "Ultra needs an open quest day."));
    }
    if today.awakening_day.is_some() {
        return Err(ApiError::conflict("awakening", "Ultra unlocks after the Awakening week."));
    }
    sqlx::query("UPDATE quest_days SET ultra = $3 WHERE user_id = $1 AND date = $2")
        .bind(uid)
        .bind(today.date)
        .bind(b.on)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(render(&s.db, uid, None).await?))
}

#[derive(Deserialize, JsonSchema)]
pub struct DoubleDownInput {
    pub on: bool,
}

/// Take or drop today's double down.
///
/// Only for the extra on offer today, while the day is open (rest days included) and not
/// finalized. Taking it doubles that extra's hold; holding it all the way pays three times its
/// XP, while reaching only the normal hold still pays the normal XP.
///
/// # Path Parameters
///
/// slug: The extra on offer
///
/// # Metadata
///
/// @tag extras
#[rovo]
pub async fn double_down(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(slug): Path<String>,
    Json(b): Json<DoubleDownInput>,
) -> ApiResult<Json<QuestDay>> {
    let uid = auth.subject;
    engine::sync_user(&s.db, uid, now()).await?;
    let mut tx = s.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(&mut *tx).await?;
    let today = today_row(&mut tx, uid).await?;
    if today.finalized_at.is_some() || today.status == "paused" {
        return Err(ApiError::conflict("not_open", "Double downs need an open quest day."));
    }
    let mut list = today.day_extras();
    let Some(e) = list.iter_mut().find(|e| e.slug == slug && e.offer) else {
        return Err(ApiError::conflict("no_offer", "That extra has no double down today."));
    };
    e.doubled = b.on;
    sqlx::query("UPDATE quest_days SET extras = $3 WHERE user_id = $1 AND date = $2")
        .bind(uid)
        .bind(today.date)
        .bind(serde_json::to_value(&list).expect("serializable"))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(render(&s.db, uid, None).await?))
}
