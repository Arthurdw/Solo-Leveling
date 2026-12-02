//! Optional extras (planks, stretches): the catalog, which ones the player switched on, and the
//! System's build-up for each. The player never picks days or durations.

use domain::extras::{self, Extra, ExtraCategory};
use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use session_guard::AuthSession;
use sqlx::{PgConnection, PgPool};
use time::{Date, Duration};
use uuid::Uuid;

use crate::{
    engine::{self, ExtraPlanRow},
    error::{ApiError, ApiResult},
    state::AppState,
    util::{fmt_date, now},
};

/// Weeks shown in the extras history.
const HISTORY_WEEKS: i64 = 12;

#[derive(Serialize, JsonSchema)]
pub struct ExtraConfig {
    pub slug: String,
    pub name: String,
    /// How to do it.
    pub description: String,
    /// `core` | `mobility`
    pub category: String,
    /// Switch sides halfway; time adds up.
    pub per_side: bool,
    /// Always `s`.
    pub unit: String,
    pub enabled: bool,
    /// Planned one extra session a week and placed first when days fill up.
    pub priority: bool,
    /// Current hold in seconds.
    pub target_seconds: u32,
    /// XP for holding it to target.
    pub xp: u32,
    /// Sessions a week, priority bonus included.
    pub per_week: u8,
    /// Step on the duration ladder; `max_level` is the ten-minute hold.
    pub level: u16,
    pub max_level: u16,
    /// Weekdays (Monday = 0) it is planned on this week. Empty while switched off.
    pub this_week: Vec<u8>,
}

#[derive(Serialize, JsonSchema)]
pub struct ExtrasOverview {
    /// Some days offer one extra at double time for triple XP.
    pub double_downs: bool,
    /// Longest hold any extra builds up to, in seconds.
    pub max_seconds: u32,
    /// Sessions a week an extra builds up to, before the priority bonus.
    pub max_per_week: u8,
    /// Most extras planned on one day.
    pub daily_cap: u8,
    /// The whole catalog in display order.
    pub extras: Vec<ExtraConfig>,
}

#[derive(Deserialize, JsonSchema)]
pub struct ExtraInput {
    /// Switch it on or off. Switching on starts from the weekday with the fewest extras.
    pub enabled: Option<bool>,
    /// One extra session a week, and first pick of busy days.
    pub priority: Option<bool>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct DoubleDownsInput {
    pub enabled: bool,
}

#[derive(Serialize, JsonSchema)]
pub struct ExtrasWeek {
    /// Monday of the week (YYYY-MM-DD).
    pub week: String,
    /// Seconds held across all extras.
    pub seconds: i64,
    /// Sessions the System planned.
    pub planned: i64,
    /// Planned sessions held to target.
    pub done: i64,
}

#[derive(sqlx::FromRow)]
struct Row {
    slug: String,
    enabled: bool,
    priority: bool,
    level: i16,
    per_week: i16,
}

fn config_of(e: &Extra, row: Option<&Row>, plan: &[(&'static Extra, ExtraPlanRow, Vec<u8>)]) -> ExtraConfig {
    let (enabled, priority, level, per_week) = row
        .map_or((false, false, 0, 1), |r| (r.enabled, r.priority, r.level.max(0) as u16, r.per_week.clamp(1, 7) as u8));
    let target = extras::target_at(e.start_target, level);
    ExtraConfig {
        slug: e.slug.into(),
        name: e.name.into(),
        description: e.description.into(),
        category: e.category.as_str().into(),
        per_side: e.per_side,
        unit: "s".into(),
        enabled,
        priority,
        target_seconds: target,
        xp: extras::xp_for(target),
        per_week: extras::sessions(per_week, priority),
        level,
        max_level: extras::max_level(e.start_target),
        this_week: plan.iter().find(|p| p.0.slug == e.slug).map(|p| p.2.clone()).unwrap_or_default(),
    }
}

async fn overview(conn: &mut PgConnection, uid: Uuid) -> ApiResult<ExtrasOverview> {
    let rows: Vec<Row> =
        sqlx::query_as("SELECT slug, enabled, priority, level, per_week FROM user_extras WHERE user_id = $1")
            .bind(uid)
            .fetch_all(&mut *conn)
            .await?;
    let plan = engine::week_plan(&mut *conn, uid).await?;
    let (double_downs,): (bool,) =
        sqlx::query_as("SELECT extras_double_downs FROM users WHERE id = $1").bind(uid).fetch_one(&mut *conn).await?;
    Ok(ExtrasOverview {
        double_downs,
        max_seconds: extras::MAX_TARGET_S,
        max_per_week: extras::MAX_PER_WEEK,
        daily_cap: extras::DAILY_CAP as u8,
        extras: extras::CATALOG.iter().map(|e| config_of(e, rows.iter().find(|r| r.slug == e.slug), &plan)).collect(),
    })
}

/// Today's quest date for the caller.
async fn today(conn: &mut PgConnection, uid: Uuid) -> ApiResult<Date> {
    Ok(engine::load_ctx(conn, uid).await?.today(now()))
}

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

/// Brings the user up to date and opens a locked transaction for a settings change.
async fn begin(db: &PgPool, uid: Uuid) -> ApiResult<(Tx, Date)> {
    engine::sync_user(db, uid, now()).await?;
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(uid).execute(&mut *tx).await?;
    let day = today(&mut tx, uid).await?;
    Ok((tx, day))
}

/// Refreshes today's extras after a change, commits and returns the overview.
async fn finish(mut tx: Tx, uid: Uuid, day: Date) -> ApiResult<Json<ExtrasOverview>> {
    engine::refresh_extras(&mut tx, uid, day).await?;
    let out = overview(&mut tx, uid).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// Switches `slugs` on (each from the least busy weekday from today on) or off. Switching on
/// again starts a fresh first week; earned levels are kept.
async fn set_enabled(conn: &mut PgConnection, uid: Uuid, slugs: &[&str], on: bool, day: Date) -> ApiResult<()> {
    if !on {
        sqlx::query("UPDATE user_extras SET enabled = false WHERE user_id = $1 AND slug = ANY($2)")
            .bind(uid)
            .bind(slugs)
            .execute(conn)
            .await?;
        return Ok(());
    }
    let rows: Vec<(String, bool, i16)> =
        sqlx::query_as("SELECT slug, enabled, anchor FROM user_extras WHERE user_id = $1")
            .bind(uid)
            .fetch_all(&mut *conn)
            .await?;
    let mut anchors: Vec<u8> = rows.iter().filter(|r| r.1).map(|r| r.2.clamp(0, 6) as u8).collect();
    for slug in slugs {
        if rows.iter().any(|r| r.0 == *slug && r.1) {
            continue;
        }
        let anchor = extras::spread_anchor(engine::weekday(day), &anchors);
        anchors.push(anchor);
        sqlx::query(
            "INSERT INTO user_extras (user_id, slug, enabled, anchor) VALUES ($1, $2, true, $3)
             ON CONFLICT (user_id, slug) DO UPDATE SET enabled = true, anchor = $3, week_of = NULL",
        )
        .bind(uid)
        .bind(slug)
        .bind(i16::from(anchor))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// The extras.
///
/// The whole catalog with where each switched-on extra stands: its current hold, sessions a
/// week and the days planned this week. Extras are optional: they never affect the daily
/// quest, the streak or the rank. Each one held to target earns XP when the day closes.
///
/// # Metadata
///
/// @tag extras
#[rovo]
pub async fn list(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<ExtrasOverview>> {
    let mut conn = s.db.acquire().await?;
    let day = today(&mut conn, auth.subject).await?;
    engine::materialize_extra_groups(&mut conn, auth.subject, engine::weekday(day)).await?;
    Ok(Json(overview(&mut conn, auth.subject).await?))
}

/// Keeps the category's "all on" flag in step with its extras: set when every one is enabled,
/// cleared as soon as one is not.
async fn sync_group(conn: &mut PgConnection, uid: Uuid, category: ExtraCategory) -> ApiResult<()> {
    let slugs: Vec<&str> = extras::CATALOG.iter().filter(|e| e.category == category).map(|e| e.slug).collect();
    sqlx::query(
        "INSERT INTO user_extra_groups (user_id, category, all_on)
         SELECT $1, $2, count(*) FILTER (WHERE enabled) = cardinality($3::text[])
           FROM user_extras WHERE user_id = $1 AND slug = ANY($3)
         ON CONFLICT (user_id, category) DO UPDATE SET all_on = EXCLUDED.all_on",
    )
    .bind(uid)
    .bind(category.as_str())
    .bind(&slugs)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(Deserialize, JsonSchema)]
pub struct GroupInput {
    pub enabled: bool,
}

/// Switch a whole category of extras on or off.
///
/// Switching on enables every extra in the category, spread over the week, and keeps extras
/// added to the category later switched on too. Switching off disables them all.
///
/// # Path Parameters
///
/// category: `core` or `mobility`
///
/// # Metadata
///
/// @tag extras
#[rovo]
pub async fn put_group(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(category): Path<String>,
    Json(b): Json<GroupInput>,
) -> ApiResult<Json<ExtrasOverview>> {
    let uid = auth.subject;
    let cat = match category.as_str() {
        "core" => ExtraCategory::Core,
        "mobility" => ExtraCategory::Mobility,
        _ => return Err(ApiError::not_found("category_not_found", "Unknown extras category.")),
    };
    let slugs: Vec<&str> = extras::CATALOG.iter().filter(|e| e.category == cat).map(|e| e.slug).collect();
    let (mut tx, day) = begin(&s.db, uid).await?;
    sqlx::query(
        "INSERT INTO user_extra_groups (user_id, category, all_on) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, category) DO UPDATE SET all_on = $3",
    )
    .bind(uid)
    .bind(cat.as_str())
    .bind(b.enabled)
    .execute(&mut *tx)
    .await?;
    set_enabled(&mut tx, uid, &slugs, b.enabled, day).await?;
    finish(tx, uid, day).await
}

/// Switch an extra on or off, or make it a priority.
///
/// Partial update. Today's list refreshes straight away; extras with time already logged
/// today keep their place.
///
/// # Path Parameters
///
/// slug: Extra slug
///
/// # Metadata
///
/// @tag extras
#[rovo]
pub async fn put(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(slug): Path<String>,
    Json(b): Json<ExtraInput>,
) -> ApiResult<Json<ExtrasOverview>> {
    let uid = auth.subject;
    let e = extras::by_slug(&slug).ok_or_else(|| ApiError::not_found("extra_not_found", "Unknown extra."))?;
    let (mut tx, day) = begin(&s.db, uid).await?;
    if let Some(on) = b.enabled {
        set_enabled(&mut tx, uid, &[e.slug], on, day).await?;
    }
    if let Some(p) = b.priority {
        sqlx::query(
            "INSERT INTO user_extras (user_id, slug, enabled, priority) VALUES ($1, $2, false, $3)
             ON CONFLICT (user_id, slug) DO UPDATE SET priority = $3",
        )
        .bind(uid)
        .bind(e.slug)
        .bind(p)
        .execute(&mut *tx)
        .await?;
    }
    sync_group(&mut tx, uid, e.category).await?;
    finish(tx, uid, day).await
}

/// Turn double-down offers on or off.
///
/// On about one day in four, one of the day's extras can be taken at twice the hold for
/// three times the XP.
///
/// # Metadata
///
/// @tag extras
#[rovo]
pub async fn put_double_downs(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<DoubleDownsInput>,
) -> ApiResult<Json<ExtrasOverview>> {
    let uid = auth.subject;
    let (mut tx, day) = begin(&s.db, uid).await?;
    sqlx::query("UPDATE users SET extras_double_downs = $2 WHERE id = $1")
        .bind(uid)
        .bind(b.enabled)
        .execute(&mut *tx)
        .await?;
    finish(tx, uid, day).await
}

/// Extras per week.
///
/// The last 12 weeks, oldest first, the current one last: time held and planned sessions done.
///
/// # Metadata
///
/// @tag extras
#[rovo]
pub async fn history(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Vec<ExtrasWeek>>> {
    let uid = auth.subject;
    let mut conn = s.db.acquire().await?;
    let first = engine::week_start(today(&mut conn, uid).await?) - Duration::weeks(HISTORY_WEEKS - 1);
    let rows: Vec<(Date, i64, i64, i64)> = sqlx::query_as(
        "SELECT w.week,
                (SELECT coalesce(sum(l.amount), 0)::bigint FROM log_entries l
                  WHERE l.user_id = $1 AND l.kind = 'extra' AND l.deleted_at IS NULL
                    AND l.quest_date >= w.week AND l.quest_date < w.week + 7),
                count(x.slug),
                count(x.slug) FILTER (WHERE x.held >= x.target)
           FROM generate_series(0, $3 - 1) AS g(i)
           CROSS JOIN LATERAL (SELECT ($2::date + 7 * g.i) AS week) w
           LEFT JOIN LATERAL (
                SELECT e.slug, e.target,
                       (SELECT coalesce(sum(l.amount), 0) FROM log_entries l
                         WHERE l.user_id = q.user_id AND l.quest_date = q.date AND l.kind = 'extra'
                           AND l.target_ref = e.slug AND l.deleted_at IS NULL) AS held
                  FROM quest_days q, jsonb_to_recordset(q.extras) AS e(slug text, target int)
                 WHERE q.user_id = $1 AND q.date >= w.week AND q.date < w.week + 7 AND q.status <> 'paused'
           ) x ON true
          GROUP BY w.week
          ORDER BY w.week",
    )
    .bind(uid)
    .bind(first)
    .bind(HISTORY_WEEKS as i32)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|(week, seconds, planned, done)| ExtrasWeek { week: fmt_date(week), seconds, planned, done })
            .collect(),
    ))
}
