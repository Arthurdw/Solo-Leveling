//! Me, onboarding, settings, export and account deletion.

use domain::{Objective, day, player};
use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use session_guard::{AuthSession, PgStore, Sessions, axum::LoggedOut};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    engine,
    error::{ApiError, ApiResult},
    state::AppState,
    util::{clean_name, fmt_ts, jts, now, tdate},
};

#[derive(Serialize, JsonSchema)]
pub struct Me {
    pub id: Uuid,
    pub display_name: String,
    pub created_at: String,
    /// `false` → show onboarding.
    pub onboarded: bool,
    pub settings: Settings,
    pub player: PlayerSummary,
}

#[derive(Serialize, Deserialize, JsonSchema, Clone)]
pub struct Settings {
    pub display_name: String,
    /// IANA zone, e.g. `Europe/Brussels`.
    pub timezone: String,
    /// `metric` | `imperial`
    pub units: String,
    /// Local hour (0–23) at which a new quest day starts.
    pub reset_hour: i16,
    /// `gentle` | `standard` | `hardcore`
    pub penalty_mode: String,
    /// `pullup_bar` | `wall` | `free_weights` | `bench`
    pub equipment: Vec<String>,
    pub rest_timer_seconds: i32,
    /// Start the next timed set when the rest timer runs out.
    #[serde(default = "default_true")]
    pub auto_start_sets: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Serialize, JsonSchema)]
pub struct PlayerSummary {
    pub level: u32,
    pub xp: i64,
    pub xp_into_level: u64,
    pub xp_for_next: u64,
    pub rank: String,
    pub streak_current: i32,
    pub streak_best: i32,
    pub rest_tokens: i32,
    pub title: Option<String>,
    /// XP multiplier of the current penalty mode (gentle 0.8, standard 1.0, hardcore 1.5).
    pub xp_multiplier: f64,
}

#[derive(Deserialize, JsonSchema)]
pub struct Assessment {
    pub pushups: Option<u32>,
    pub situps: Option<u32>,
    pub squats: Option<u32>,
    pub run_m: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
pub struct Onboarding {
    pub timezone: String,
    pub units: String,
    /// Start with the Awakening week (objectives unlock over 7 days).
    pub awakening: bool,
    pub equipment: Vec<String>,
    pub penalty_mode: String,
    /// `null` = "I don't know" → lowest tier.
    pub assessment: Assessment,
}

#[derive(sqlx::FromRow)]
struct UserRow {
    id: Uuid,
    display_name: String,
    timezone: String,
    reset_hour: i16,
    units: String,
    penalty_mode: String,
    equipment: Vec<String>,
    rest_timer_seconds: i32,
    auto_start_sets: bool,
    onboarded_at: Option<OffsetDateTime>,
    created_at: OffsetDateTime,
}

#[derive(sqlx::FromRow)]
pub struct PlayerRow {
    pub xp: i64,
    pub rank: String,
    pub best_rank: String,
    pub streak_current: i32,
    pub streak_best: i32,
    pub rest_tokens: i32,
    pub full_quest_days: i32,
    pub title: Option<String>,
}

impl PlayerRow {
    pub fn summary(&self, penalty_mode: &str) -> PlayerSummary {
        let lvl = player::level_for(self.xp.max(0) as u64);
        PlayerSummary {
            level: lvl.level,
            xp: self.xp,
            xp_into_level: lvl.into_level,
            xp_for_next: lvl.for_next,
            rank: self.rank.clone(),
            streak_current: self.streak_current,
            streak_best: self.streak_best,
            rest_tokens: self.rest_tokens,
            title: self.title.clone(),
            xp_multiplier: player::mode_multiplier(player::PenaltyMode::parse(penalty_mode)),
        }
    }
}

pub async fn load_player(db: &PgPool, user_id: Uuid) -> ApiResult<PlayerRow> {
    Ok(sqlx::query_as(
        "SELECT xp, rank, best_rank, streak_current, streak_best, rest_tokens, full_quest_days, title FROM player WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_one(db)
    .await?)
}

async fn load_user(db: &PgPool, user_id: Uuid) -> ApiResult<UserRow> {
    sqlx::query_as(
        "SELECT id, display_name, timezone, reset_hour, units, penalty_mode, equipment, rest_timer_seconds, auto_start_sets, onboarded_at, created_at
         FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| ApiError::unauthorized("not_authenticated", "Account not found."))
}

fn settings_of(u: &UserRow) -> Settings {
    Settings {
        display_name: u.display_name.clone(),
        timezone: u.timezone.clone(),
        units: u.units.clone(),
        reset_hour: u.reset_hour,
        penalty_mode: u.penalty_mode.clone(),
        equipment: u.equipment.clone(),
        rest_timer_seconds: u.rest_timer_seconds,
        auto_start_sets: u.auto_start_sets,
    }
}

pub async fn load_me(db: &PgPool, user_id: Uuid) -> ApiResult<Me> {
    let u = load_user(db, user_id).await?;
    let p = load_player(db, user_id).await?;
    Ok(Me {
        id: u.id,
        display_name: u.display_name.clone(),
        created_at: fmt_ts(u.created_at),
        onboarded: u.onboarded_at.is_some(),
        settings: settings_of(&u),
        player: p.summary(&u.penalty_mode),
    })
}

fn check_timezone(tz: &str) -> ApiResult<()> {
    jiff::tz::TimeZone::get(tz)
        .map(|_| ())
        .map_err(|_| ApiError::bad_request("invalid_timezone", format!("Unknown timezone {tz:?}")))
}

fn check_one_of(v: &str, allowed: &[&str], code: &'static str) -> ApiResult<()> {
    if allowed.contains(&v) {
        Ok(())
    } else {
        Err(ApiError::bad_request(code, format!("{v:?} must be one of {}", allowed.join(", "))))
    }
}

fn check_equipment(eq: &[String]) -> ApiResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for e in eq {
        check_one_of(e, &["pullup_bar", "wall", "free_weights", "bench"], "invalid_equipment")?;
        if !out.contains(e) {
            out.push(e.clone());
        }
    }
    Ok(out)
}

/// Who am I.
///
/// # Metadata
///
/// @tag account
#[rovo]
pub async fn me(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Me>> {
    engine::sync_user(&s.db, auth.subject, now()).await?;
    Ok(Json(load_me(&s.db, auth.subject).await?))
}

/// Finish onboarding.
///
/// Sets the timezone, starting tiers (from the assessment) and the Awakening week.
///
/// # Metadata
///
/// @tag account
#[rovo]
pub async fn onboarding(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<Onboarding>,
) -> ApiResult<Json<Me>> {
    let uid = auth.subject;
    check_timezone(&b.timezone)?;
    check_one_of(&b.units, &["metric", "imperial"], "invalid_units")?;
    check_one_of(&b.penalty_mode, &["gentle", "standard", "hardcore"], "invalid_penalty_mode")?;
    let equipment = check_equipment(&b.equipment)?;

    let mut tx = s.db.begin().await?;
    let (onboarded, reset_hour): (Option<OffsetDateTime>, i16) =
        sqlx::query_as("SELECT onboarded_at, reset_hour FROM users WHERE id = $1 FOR UPDATE")
            .bind(uid)
            .fetch_one(&mut *tx)
            .await?;
    if onboarded.is_some() {
        return Err(ApiError::conflict("already_onboarded", "Onboarding is already done."));
    }
    let tz = day::parse_tz(&b.timezone);
    let today = tdate(day::quest_date(jts(now()), &tz, reset_hour as i8));
    sqlx::query(
        "UPDATE users SET timezone = $2, units = $3, penalty_mode = $4, equipment = $5, awakening_start = $6, onboarded_at = now()
         WHERE id = $1",
    )
    .bind(uid)
    .bind(&b.timezone)
    .bind(&b.units)
    .bind(&b.penalty_mode)
    .bind(&equipment)
    .bind(b.awakening.then_some(today))
    .execute(&mut *tx)
    .await?;

    let a = &b.assessment;
    for (o, max) in [
        (Objective::Pushups, a.pushups),
        (Objective::Situps, a.situps),
        (Objective::Squats, a.squats),
        (Objective::Run, a.run_m),
    ] {
        let max = max.map(|m| m.min(if o.is_reps() { 1000 } else { 100_000 }));
        let tier = o.starting_tier(max);
        sqlx::query("INSERT INTO objective_tiers (user_id, objective, tier, changed_on, reason) VALUES ($1, $2, $3, $4, 'start')")
            .bind(uid)
            .bind(o.as_str())
            .bind(tier as i16)
            .bind(today)
            .execute(&mut *tx)
            .await?;
        if let Some(m) = max {
            sqlx::query("INSERT INTO assessments (id, user_id, objective, max_value) VALUES ($1, $2, $3, $4)")
                .bind(Uuid::new_v4())
                .bind(uid)
                .bind(o.as_str())
                .bind(m as i32)
                .execute(&mut *tx)
                .await?;
        }
    }
    crate::push::realign_reminders(&mut tx, uid).await?;
    tx.commit().await?;

    engine::sync_user(&s.db, uid, now()).await?;
    Ok(Json(load_me(&s.db, uid).await?))
}

/// Get settings.
///
/// # Metadata
///
/// @tag account
#[rovo]
pub async fn get_settings(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Settings>> {
    Ok(Json(settings_of(&load_user(&s.db, auth.subject).await?)))
}

/// Update settings.
///
/// A new timezone or reset hour applies from the next quest day.
///
/// # Metadata
///
/// @tag account
#[rovo]
pub async fn put_settings(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<Settings>,
) -> ApiResult<Json<Settings>> {
    let name = clean_name(&b.display_name, "Display name", 40)?;
    check_timezone(&b.timezone)?;
    check_one_of(&b.units, &["metric", "imperial"], "invalid_units")?;
    check_one_of(&b.penalty_mode, &["gentle", "standard", "hardcore"], "invalid_penalty_mode")?;
    if !(0..=23).contains(&b.reset_hour) {
        return Err(ApiError::bad_request("invalid_reset_hour", "reset_hour must be 0 to 23"));
    }
    if !(0..=600).contains(&b.rest_timer_seconds) {
        return Err(ApiError::bad_request("invalid_rest_timer", "rest_timer_seconds must be 0 to 600"));
    }
    let equipment = check_equipment(&b.equipment)?;

    let mut tx = s.db.begin().await?;
    sqlx::query(
        "UPDATE users SET display_name = $2, timezone = $3, units = $4, reset_hour = $5, penalty_mode = $6, equipment = $7,
         rest_timer_seconds = $8, auto_start_sets = $9 WHERE id = $1",
    )
    .bind(auth.subject)
    .bind(&name)
    .bind(&b.timezone)
    .bind(&b.units)
    .bind(b.reset_hour)
    .bind(&b.penalty_mode)
    .bind(&equipment)
    .bind(b.rest_timer_seconds)
    .bind(b.auto_start_sets)
    .execute(&mut *tx)
    .await?;
    crate::push::realign_reminders(&mut tx, auth.subject).await?;
    tx.commit().await?;
    Ok(Json(settings_of(&load_user(&s.db, auth.subject).await?)))
}

/// Export your data.
///
/// Everything stored about you, as JSON. Needs a recent sign-in.
///
/// # Metadata
///
/// @tag account
#[rovo]
pub async fn export(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Value>> {
    let (v,): (Value,) = sqlx::query_as(
        r#"SELECT json_build_object(
            'exported_at', now(),
            'user', (SELECT row_to_json(u) FROM users u WHERE id = $1),
            'player', (SELECT row_to_json(p) FROM player p WHERE user_id = $1),
            'passkeys', (SELECT coalesce(json_agg(json_build_object('id', id, 'name', name, 'created_at', created_at,
                         'last_used_at', last_used_at, 'backed_up', backed_up) ORDER BY created_at), '[]')
                         FROM passkeys WHERE user_id = $1),
            'objective_tiers', (SELECT coalesce(json_agg(t ORDER BY id), '[]') FROM objective_tiers t WHERE user_id = $1),
            'assessments', (SELECT coalesce(json_agg(a ORDER BY taken_at), '[]') FROM assessments a WHERE user_id = $1),
            'quest_days', (SELECT coalesce(json_agg(q ORDER BY date), '[]') FROM quest_days q WHERE user_id = $1),
            'log_entries', (SELECT coalesce(json_agg(l ORDER BY occurred_at), '[]') FROM log_entries l
                            WHERE user_id = $1 AND deleted_at IS NULL),
            'challenge_progress', (SELECT coalesce(json_agg(c), '[]') FROM challenge_progress c WHERE user_id = $1),
            'achievements', (SELECT coalesce(json_agg(a ORDER BY earned_at), '[]') FROM achievements a WHERE user_id = $1),
            'pauses', (SELECT coalesce(json_agg(p ORDER BY from_date), '[]') FROM pauses p WHERE user_id = $1),
            'reminders', (SELECT coalesce(json_agg(r), '[]') FROM reminders r WHERE user_id = $1),
            'extras', (SELECT coalesce(json_agg(e ORDER BY slug), '[]') FROM user_extras e WHERE user_id = $1),
            'extra_groups', (SELECT coalesce(json_agg(g ORDER BY category), '[]') FROM user_extra_groups g WHERE user_id = $1)
        )::jsonb"#,
    )
    .bind(auth.subject)
    .fetch_one(&s.db)
    .await?;
    Ok(Json(v))
}

/// Delete your account.
///
/// Deletes everything and signs out all devices. Needs a recent sign-in.
///
/// # Metadata
///
/// @tag account
#[rovo]
pub async fn delete_account(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    sessions: Sessions<PgStore>,
) -> ApiResult<(LoggedOut, StatusCode)> {
    let client = sessions.client().clone();
    let out = sessions.logout().await?;
    s.guard.revoke_all_for_subject(&auth.subject, &client).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(auth.subject).execute(&s.db).await?;
    Ok((out, StatusCode::NO_CONTENT))
}
