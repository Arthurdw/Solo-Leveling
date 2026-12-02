//! Tiers, deload suggestions, assessments, objective toggles and pauses.

use domain::objective::Objective;
use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use session_guard::AuthSession;
use sqlx::PgConnection;
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::{
    engine,
    error::{ApiError, ApiResult},
    quests::Suggestion,
    state::AppState,
    util::{clean_name, fmt_date, fmt_ts, now, parse_date},
};

#[derive(Serialize, JsonSchema)]
pub struct Step {
    /// Set size (reps) or distance (m).
    pub value: u32,
    pub target: u32,
    pub sets: Vec<u32>,
}

#[derive(Serialize, JsonSchema)]
pub struct ProgressionItem {
    pub objective: String,
    pub label: String,
    /// `reps` | `m`
    pub unit: String,
    pub tier: usize,
    pub max_tier: usize,
    /// Set size (reps) or distance (m).
    pub value: u32,
    pub target: u32,
    pub sets: Vec<u32>,
    pub next: Option<Step>,
    /// Every tier's value.
    pub ladder: Vec<u32>,
    pub last_changed_on: Option<String>,
    /// Switched off (injury, no equipment).
    pub disabled: bool,
    pub suggestion: Option<Suggestion>,
}

#[derive(Deserialize, JsonSchema)]
pub struct SuggestionAnswer {
    pub accept: bool,
}

#[derive(Deserialize, JsonSchema)]
pub struct SetTier {
    pub tier: usize,
}

#[derive(Deserialize, JsonSchema)]
pub struct AssessmentInput {
    pub objective: String,
    /// Max reps in one set, or comfortable distance in metres.
    pub max_value: u32,
}

#[derive(Serialize, JsonSchema)]
pub struct AssessmentResult {
    pub suggested_tier: usize,
    pub value: u32,
    pub target: u32,
    pub sets: Vec<u32>,
}

#[derive(Deserialize, JsonSchema)]
pub struct ToggleInput {
    pub disabled: bool,
}

#[derive(Serialize, JsonSchema)]
pub struct Pause {
    pub id: Uuid,
    pub from: String,
    pub to: String,
    pub reason: Option<String>,
    pub created_at: String,
}

#[derive(Deserialize, JsonSchema)]
pub struct PauseInput {
    pub from: String,
    pub to: String,
    pub reason: Option<String>,
}

fn step(o: Objective, tier: usize) -> Step {
    let p = o.prescription(tier);
    Step { value: p.value, target: p.target, sets: p.sets }
}

fn parse_objective(s: &str) -> ApiResult<Objective> {
    Objective::parse(s).ok_or_else(|| ApiError::not_found("unknown_objective", "Unknown objective."))
}

async fn items(conn: &mut PgConnection, uid: Uuid) -> ApiResult<Vec<ProgressionItem>> {
    let disabled: Vec<(String,)> =
        sqlx::query_as("SELECT objective FROM objective_toggles WHERE user_id = $1 AND disabled")
            .bind(uid)
            .fetch_all(&mut *conn)
            .await?;
    let suggestions: Vec<(String, i16, i16, String)> =
        sqlx::query_as("SELECT objective, from_tier, to_tier, reason FROM tier_suggestions WHERE user_id = $1")
            .bind(uid)
            .fetch_all(&mut *conn)
            .await?;
    let mut out = Vec::new();
    for o in Objective::ALL {
        let (tier, changed) = engine::current_tier(conn, uid, o).await?;
        let p = o.prescription(tier);
        out.push(ProgressionItem {
            objective: o.as_str().into(),
            label: o.label().into(),
            unit: o.unit().as_str().into(),
            tier: p.tier,
            max_tier: o.max_tier(),
            value: p.value,
            target: p.target,
            sets: p.sets,
            next: (tier < o.max_tier()).then(|| step(o, tier + 1)),
            ladder: o.ladder().to_vec(),
            last_changed_on: changed.map(fmt_date),
            disabled: disabled.iter().any(|(d,)| d == o.as_str()),
            suggestion: suggestions.iter().find(|(s, ..)| s == o.as_str()).map(
                |(objective, from_tier, to_tier, reason)| Suggestion {
                    objective: objective.clone(),
                    direction: "down".into(),
                    from_tier: *from_tier,
                    to_tier: *to_tier,
                    reason: reason.clone(),
                },
            ),
        });
    }
    Ok(out)
}

async fn item(conn: &mut PgConnection, uid: Uuid, o: Objective) -> ApiResult<ProgressionItem> {
    let all = items(conn, uid).await?;
    all.into_iter().find(|i| i.objective == o.as_str()).ok_or_else(|| ApiError::internal("objective missing"))
}

/// Sets a tier; it applies from the next quest day.
async fn set_tier(conn: &mut PgConnection, uid: Uuid, o: Objective, tier: usize, reason: &str) -> ApiResult<()> {
    let ctx = engine::load_ctx(conn, uid).await?;
    let today = ctx.today(now());
    sqlx::query(
        "INSERT INTO objective_tiers (user_id, objective, tier, changed_on, reason) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(uid)
    .bind(o.as_str())
    .bind(tier as i16)
    .bind(today)
    .bind(reason)
    .execute(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM tier_suggestions WHERE user_id = $1 AND objective = $2")
        .bind(uid)
        .bind(o.as_str())
        .execute(&mut *conn)
        .await?;
    engine::refresh_open_days(conn, &ctx, today.next_day().unwrap_or(today)).await
}

async fn lock(conn: &mut PgConnection, uid: Uuid) -> ApiResult<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(conn).await?;
    Ok(())
}

/// Progression overview.
///
/// Current and next tier per objective, the full ladder and any deload suggestion.
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn get_progression(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
) -> ApiResult<Json<Vec<ProgressionItem>>> {
    let mut conn = s.db.acquire().await?;
    Ok(Json(items(&mut conn, auth.subject).await?))
}

/// Change a tier manually.
///
/// Takes effect from the next quest day.
///
/// # Path Parameters
///
/// objective: `pushups` | `situps` | `squats` | `run`
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn put_tier(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(objective): Path<String>,
    Json(b): Json<SetTier>,
) -> ApiResult<Json<ProgressionItem>> {
    let o = parse_objective(&objective)?;
    if b.tier > o.max_tier() {
        return Err(ApiError::bad_request("invalid_tier", format!("tier must be 0 to {}", o.max_tier())));
    }
    let mut tx = s.db.begin().await?;
    lock(&mut tx, auth.subject).await?;
    set_tier(&mut tx, auth.subject, o, b.tier, "manual").await?;
    let out = item(&mut tx, auth.subject, o).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// Answer a deload suggestion.
///
/// Accepting lowers the tier from the next quest day; declining dismisses it.
///
/// # Path Parameters
///
/// objective: `pushups` | `situps` | `squats` | `run`
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn answer_suggestion(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(objective): Path<String>,
    Json(b): Json<SuggestionAnswer>,
) -> ApiResult<Json<ProgressionItem>> {
    let o = parse_objective(&objective)?;
    let mut tx = s.db.begin().await?;
    lock(&mut tx, auth.subject).await?;
    let (to,): (i16,) = sqlx::query_as("SELECT to_tier FROM tier_suggestions WHERE user_id = $1 AND objective = $2")
        .bind(auth.subject)
        .bind(o.as_str())
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("no_suggestion", "No suggestion for this objective."))?;
    if b.accept {
        set_tier(&mut tx, auth.subject, o, o.clamp_tier(i64::from(to)), "deload").await?;
    } else {
        sqlx::query("DELETE FROM tier_suggestions WHERE user_id = $1 AND objective = $2")
            .bind(auth.subject)
            .bind(o.as_str())
            .execute(&mut *tx)
            .await?;
    }
    let out = item(&mut tx, auth.subject, o).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// Record an assessment.
///
/// Stores a max-effort test and returns the tier it suggests. Applying it is a separate tier change.
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn post_assessment(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<AssessmentInput>,
) -> ApiResult<Json<AssessmentResult>> {
    let o = Objective::parse(&b.objective)
        .ok_or_else(|| ApiError::bad_request("unknown_objective", "Unknown objective."))?;
    let limit = if o.is_reps() { 1000 } else { 100_000 };
    if b.max_value == 0 || b.max_value > limit {
        return Err(ApiError::bad_request("invalid_value", format!("max_value must be 1 to {limit}")));
    }
    sqlx::query("INSERT INTO assessments (id, user_id, objective, max_value) VALUES ($1, $2, $3, $4)")
        .bind(Uuid::now_v7())
        .bind(auth.subject)
        .bind(o.as_str())
        .bind(b.max_value as i32)
        .execute(&s.db)
        .await?;
    let tier = o.starting_tier(Some(b.max_value));
    let p = o.prescription(tier);
    Ok(Json(AssessmentResult { suggested_tier: p.tier, value: p.value, target: p.target, sets: p.sets }))
}

/// Enable or disable an objective.
///
/// For injuries or missing equipment. Applies to today's quest right away.
///
/// # Path Parameters
///
/// objective: `pushups` | `situps` | `squats` | `run`
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn put_disabled(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(objective): Path<String>,
    Json(b): Json<ToggleInput>,
) -> ApiResult<StatusCode> {
    let o = parse_objective(&objective)?;
    let uid = auth.subject;
    engine::sync_user(&s.db, uid, now()).await?;
    let mut tx = s.db.begin().await?;
    lock(&mut tx, uid).await?;
    if b.disabled {
        let (n,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM objective_toggles WHERE user_id = $1 AND disabled AND objective <> $2",
        )
        .bind(uid)
        .bind(o.as_str())
        .fetch_one(&mut *tx)
        .await?;
        if n >= 3 {
            return Err(ApiError::conflict("last_objective", "At least one objective has to stay on."));
        }
    }
    sqlx::query(
        "INSERT INTO objective_toggles (user_id, objective, disabled) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, objective) DO UPDATE SET disabled = $3",
    )
    .bind(uid)
    .bind(o.as_str())
    .bind(b.disabled)
    .execute(&mut *tx)
    .await?;
    let ctx = engine::load_ctx(&mut tx, uid).await?;
    let (today,): (Option<Date>,) =
        sqlx::query_as("SELECT max(date) FROM quest_days WHERE user_id = $1").bind(uid).fetch_one(&mut *tx).await?;
    if let Some(today) = today {
        engine::refresh_open_days(&mut tx, &ctx, today).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow)]
struct PauseRow {
    id: Uuid,
    from_date: Date,
    to_date: Date,
    reason: Option<String>,
    created_at: OffsetDateTime,
}

impl From<PauseRow> for Pause {
    fn from(p: PauseRow) -> Self {
        Pause {
            id: p.id,
            from: fmt_date(p.from_date),
            to: fmt_date(p.to_date),
            reason: p.reason,
            created_at: fmt_ts(p.created_at),
        }
    }
}

/// Re-applies pauses to today's open quest day.
async fn apply_pause_today(conn: &mut PgConnection, uid: Uuid) -> ApiResult<()> {
    sqlx::query(
        "UPDATE quest_days q SET status = CASE WHEN EXISTS (
             SELECT 1 FROM pauses p WHERE p.user_id = q.user_id AND q.date BETWEEN p.from_date AND p.to_date
         ) THEN 'paused' ELSE 'open' END
         WHERE q.user_id = $1 AND q.finalized_at IS NULL AND q.status IN ('open', 'paused')",
    )
    .bind(uid)
    .execute(conn)
    .await?;
    Ok(())
}

/// List pauses.
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn list_pauses(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Vec<Pause>>> {
    let rows: Vec<PauseRow> = sqlx::query_as(
        "SELECT id, from_date, to_date, reason, created_at FROM pauses WHERE user_id = $1 ORDER BY from_date DESC",
    )
    .bind(auth.subject)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows.into_iter().map(Pause::from).collect()))
}

/// Plan a pause.
///
/// Illness or travel: paused days don't count, so the streak is kept. At most 60 days; can start today.
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn create_pause(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<PauseInput>,
) -> ApiResult<(StatusCode, Json<Pause>)> {
    let uid = auth.subject;
    let (from, to) = (parse_date(&b.from)?, parse_date(&b.to)?);
    engine::sync_user(&s.db, uid, now()).await?;
    let mut tx = s.db.begin().await?;
    lock(&mut tx, uid).await?;
    let ctx = engine::load_ctx(&mut tx, uid).await?;
    let today = ctx.today(now());
    if from < today {
        return Err(ApiError::bad_request("invalid_range", "A pause can't start in the past."));
    }
    if to < from || (to - from).whole_days() >= 60 {
        return Err(ApiError::bad_request("invalid_range", "A pause is 1 to 60 days, ending after it starts."));
    }
    let reason = b.reason.as_deref().map(|r| clean_name(r, "reason", 200)).transpose()?;
    let (overlap,): (bool,) =
        sqlx::query_as("SELECT EXISTS (SELECT 1 FROM pauses WHERE user_id = $1 AND from_date <= $3 AND to_date >= $2)")
            .bind(uid)
            .bind(from)
            .bind(to)
            .fetch_one(&mut *tx)
            .await?;
    if overlap {
        return Err(ApiError::conflict("pause_overlap", "This overlaps another pause."));
    }
    let row: PauseRow = sqlx::query_as(
        "INSERT INTO pauses (id, user_id, from_date, to_date, reason) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, from_date, to_date, reason, created_at",
    )
    .bind(Uuid::now_v7())
    .bind(uid)
    .bind(from)
    .bind(to)
    .bind(reason)
    .fetch_one(&mut *tx)
    .await?;
    apply_pause_today(&mut tx, uid).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row.into())))
}

/// Cancel a pause.
///
/// # Path Parameters
///
/// id: Pause id
///
/// # Metadata
///
/// @tag progression
#[rovo]
pub async fn delete_pause(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let uid = auth.subject;
    let mut tx = s.db.begin().await?;
    lock(&mut tx, uid).await?;
    let ctx = engine::load_ctx(&mut tx, uid).await?;
    let today = ctx.today(now());
    // Past days stay paused: a pause that already started is ended yesterday instead.
    let row: Option<(Date,)> = sqlx::query_as("SELECT from_date FROM pauses WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(uid)
        .fetch_optional(&mut *tx)
        .await?;
    let Some((from,)) = row else { return Err(ApiError::not_found("not_found", "Pause not found.")) };
    if from < today {
        sqlx::query("UPDATE pauses SET to_date = LEAST(to_date, $2::date - 1) WHERE id = $1")
            .bind(id)
            .bind(today)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("DELETE FROM pauses WHERE id = $1").bind(id).execute(&mut *tx).await?;
    }
    apply_pause_today(&mut tx, uid).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
