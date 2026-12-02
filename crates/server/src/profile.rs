//! Opt-in public profile: a random share link and the unauthenticated read-only view behind it.

use domain::player::{self, Rank};
use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use session_guard::AuthSession;
use sqlx::PgPool;
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::{
    account::PlayerRow,
    engine::ACHIEVEMENTS,
    error::{ApiError, ApiResult},
    quests::{self, CalendarDay},
    state::AppState,
    stats::{self, AchievementItem, Stats},
    util::{fmt_date, fmt_ts, random_bytes},
};

#[derive(Serialize, JsonSchema)]
pub struct ShareState {
    /// A share link exists (link-only or public).
    pub enabled: bool,
    /// Also public: other players can open the profile from the leaderboard.
    pub public: bool,
    /// The secret part of the link; `null` while sharing is off.
    pub slug: Option<String>,
    /// Full public link (`<origin>/u/<slug>`); `null` while sharing is off.
    pub url: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
pub struct ShareInput {
    /// Keep a share link. `false` removes the link and makes the profile private.
    pub enabled: bool,
    /// Also open it from the leaderboard. Leave out to keep the current choice;
    /// `true` creates a link if there is none.
    pub public: Option<bool>,
}

#[derive(Serialize, JsonSchema)]
pub struct PublicTotals {
    pub quests_completed: i64,
    pub pushups: i64,
    pub situps: i64,
    pub squats: i64,
    pub run_m: i64,
    pub hold_seconds: i64,
}

#[derive(Serialize, JsonSchema)]
pub struct PublicProfile {
    pub display_name: String,
    /// Current rank letter.
    pub rank: String,
    pub level: u32,
    pub title: Option<String>,
    pub streak_current: i32,
    pub streak_best: i32,
    pub stats: Stats,
    /// Earned achievements only.
    pub achievements: Vec<AchievementItem>,
    pub totals: PublicTotals,
    /// Date the account was created (YYYY-MM-DD).
    pub member_since: String,
    /// The last 30 quest days.
    pub recent: Vec<CalendarDay>,
}

const ALPHABET: &[u8; 32] = b"abcdefghjkmnpqrstuvwxyz23456789_";

fn new_slug() -> String {
    // 10 chars x 5 bits = 50 bits of randomness; `_` is replaced to keep links tidy.
    random_bytes::<10>()
        .iter()
        .map(|b| ALPHABET[(*b & 31) as usize])
        .map(|c| if c == b'_' { 'x' } else { c as char })
        .collect()
}

fn share_state((slug, public): (Option<String>, bool), origin: &str) -> ShareState {
    ShareState {
        enabled: slug.is_some(),
        public: public && slug.is_some(),
        url: slug.as_ref().map(|s| format!("{origin}/u/{s}")),
        slug,
    }
}

async fn set_slug(db: &PgPool, uid: Uuid, slug: Option<&str>) -> ApiResult<()> {
    sqlx::query("UPDATE users SET share_slug = $2 WHERE id = $1").bind(uid).bind(slug).execute(db).await?;
    Ok(())
}

async fn assign_new_slug(db: &PgPool, uid: Uuid) -> ApiResult<String> {
    for _ in 0..8 {
        let slug = new_slug();
        match set_slug(db, uid, Some(&slug)).await {
            Ok(()) => return Ok(slug),
            Err(e) => {
                // Unique collision is astronomically unlikely; any other failure is real.
                let taken: Option<(Uuid,)> =
                    sqlx::query_as("SELECT id FROM users WHERE share_slug = $1").bind(&slug).fetch_optional(db).await?;
                if taken.is_none() {
                    return Err(e);
                }
            }
        }
    }
    Err(ApiError::internal("could not allocate a share slug"))
}

async fn current(db: &PgPool, uid: Uuid) -> ApiResult<(Option<String>, bool)> {
    Ok(sqlx::query_as("SELECT share_slug, profile_public FROM users WHERE id = $1").bind(uid).fetch_one(db).await?)
}

/// Sharing state.
///
/// # Metadata
///
/// @tag profile
#[rovo]
pub async fn get_share(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<ShareState>> {
    Ok(Json(share_state(current(&s.db, auth.subject).await?, &s.config.public_origin())))
}

/// Set who can see the profile.
///
/// Three levels: private (`enabled: false`), link-only (`enabled: true, public: false`) and
/// public (`public: true`), where other players also open it from the leaderboard.
/// A link is created when first needed and kept while sharing stays on. Going private kills
/// the link; sharing again creates a new one.
///
/// # Metadata
///
/// @tag profile
#[rovo]
pub async fn put_share(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<ShareInput>,
) -> ApiResult<Json<ShareState>> {
    let uid = auth.subject;
    let (slug, was_public) = current(&s.db, uid).await?;
    let enabled = b.enabled || b.public == Some(true);
    let public = enabled && b.public.unwrap_or(was_public);
    let slug = match (enabled, slug) {
        (true, Some(slug)) => Some(slug),
        (true, None) => Some(assign_new_slug(&s.db, uid).await?),
        (false, _) => {
            set_slug(&s.db, uid, None).await?;
            None
        }
    };
    sqlx::query("UPDATE users SET profile_public = $2 WHERE id = $1").bind(uid).bind(public).execute(&s.db).await?;
    Ok(Json(share_state((slug, public), &s.config.public_origin())))
}

/// Replace the share link.
///
/// The old link stops working. Only while sharing is on.
///
/// # Metadata
///
/// @tag profile
#[rovo]
pub async fn rotate_share(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<ShareState>> {
    let uid = auth.subject;
    let (slug, public) = current(&s.db, uid).await?;
    if slug.is_none() {
        return Err(ApiError::conflict("sharing_off", "Turn sharing on first."));
    }
    let slug = assign_new_slug(&s.db, uid).await?;
    Ok(Json(share_state((Some(slug), public), &s.config.public_origin())))
}

/// A shared profile.
///
/// Public and unauthenticated; rate limited per IP. Only what the owner chose to share:
/// never the email, passkeys, sessions or timezone. 404 when sharing is off or the link is unknown.
///
/// # Path Parameters
///
/// slug: The share link's secret part
///
/// # Metadata
///
/// @tag profile
#[rovo]
pub async fn public_profile(State(s): State<AppState>, Path(slug): Path<String>) -> ApiResult<Json<PublicProfile>> {
    let not_found = || ApiError::not_found("profile_not_found", "No such profile.");
    if slug.len() > 32 || !slug.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(not_found());
    }
    let (uid, display_name, created_at): (Uuid, String, OffsetDateTime) =
        sqlx::query_as("SELECT id, display_name, created_at FROM users WHERE share_slug = $1")
            .bind(&slug)
            .fetch_optional(&s.db)
            .await?
            .ok_or_else(not_found)?;
    let p: PlayerRow = sqlx::query_as(
        "SELECT xp, rank, best_rank, streak_current, streak_best, rest_tokens, full_quest_days, title FROM player WHERE user_id = $1",
    )
    .bind(uid)
    .fetch_optional(&s.db)
    .await?
    .ok_or_else(not_found)?;
    let t = stats::load_totals(&s.db, uid).await?;
    let stats = stats::compute_stats(&s.db, uid, &p, &t).await?;

    let earned: Vec<(String, OffsetDateTime)> =
        sqlx::query_as("SELECT slug, earned_at FROM achievements WHERE user_id = $1")
            .bind(uid)
            .fetch_all(&s.db)
            .await?;
    let rarity = stats::achievement_rarity(&s.db).await?;
    let achievements = ACHIEVEMENTS
        .iter()
        .filter_map(|a| {
            let at = earned.iter().find(|e| e.0 == a.slug)?.1;
            Some(AchievementItem {
                slug: a.slug.into(),
                name: a.name.into(),
                description: a.description.into(),
                category: a.category.into(),
                icon: a.icon.into(),
                earned_at: Some(fmt_ts(at)),
                global_pct: stats::pct_of(&rarity, a.slug),
            })
        })
        .collect();

    let (last,): (Option<Date>,) =
        sqlx::query_as("SELECT max(date) FROM quest_days WHERE user_id = $1").bind(uid).fetch_one(&s.db).await?;
    let recent = match last {
        Some(to) => quests::calendar_days(&s.db, uid, to - time::Duration::days(29), to).await?,
        None => Vec::new(),
    };
    let lvl = player::level_for(p.xp.max(0) as u64);
    Ok(Json(PublicProfile {
        display_name,
        rank: Rank::parse(&p.rank).as_str().into(),
        level: lvl.level,
        title: p.title,
        streak_current: p.streak_current,
        streak_best: p.streak_best,
        stats,
        achievements,
        totals: PublicTotals {
            quests_completed: t.quests_completed,
            pushups: t.pushups,
            situps: t.situps,
            squats: t.squats,
            run_m: t.run_m,
            hold_seconds: t.hold_seconds,
        },
        member_since: fmt_date(created_at.date()),
        recent,
    }))
}
