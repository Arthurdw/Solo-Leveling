//! Global leaderboard: display name, level, rank and title only. Players can opt out.

use domain::player::{self, Rank};
use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use session_guard::AuthSession;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{error::ApiResult, state::AppState};

/// Rows per page by default, and the allowed range.
const PER_PAGE: u32 = 25;
const PER_PAGE_MIN: u32 = 10;
const PER_PAGE_MAX: u32 = 100;
/// Longest name search honoured, in characters.
const Q_MAX: usize = 40;

#[derive(Debug, Serialize, JsonSchema, PartialEq, Eq)]
pub struct LeaderboardEntry {
    /// 1-based position among visible players.
    pub position: i64,
    pub display_name: String,
    pub level: u32,
    /// Current rank letter.
    pub rank: String,
    pub title: Option<String>,
    /// This is the caller's own row.
    pub you: bool,
    /// Share slug when the player made their profile public; open it at `/u/<slug>`.
    pub profile: Option<String>,
}

#[derive(Serialize, JsonSchema)]
pub struct Leaderboard {
    /// One page of visible players matching the search, by XP then earliest account.
    /// Positions are global, also when searching.
    pub entries: Vec<LeaderboardEntry>,
    /// The caller's own row (global position); `null` when they opted out.
    pub you: Option<LeaderboardEntry>,
    /// Number of visible players.
    pub total: i64,
    /// 1-based page returned (clamped to the last page).
    pub page: u32,
    pub per_page: u32,
    /// Number of pages of matches; at least 1.
    pub pages: u32,
    /// Visible players matching the search; equals `total` without one.
    pub matches: i64,
}

#[derive(Deserialize, JsonSchema)]
pub struct LeaderboardQuery {
    /// 1-based page, default 1.
    pub page: Option<u32>,
    /// 10 to 100, default 25.
    pub per_page: Option<u32>,
    /// Case-insensitive part of a display name.
    pub q: Option<String>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct LeaderboardVisibility {
    pub visible: bool,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    display_name: String,
    xp: i64,
    rank: String,
    title: Option<String>,
    position: i64,
    profile: Option<String>,
    /// Part of the requested page (otherwise it's only the caller's own row).
    in_page: bool,
}

fn entry(r: &Row, me: Uuid) -> LeaderboardEntry {
    LeaderboardEntry {
        position: r.position,
        display_name: r.display_name.clone(),
        level: player::level_for(r.xp.max(0) as u64).level,
        rank: Rank::parse(&r.rank).as_str().into(),
        title: r.title.clone(),
        you: r.id == me,
        profile: r.profile.clone(),
    }
}

/// A trimmed, length-capped ILIKE pattern for a name search; `None` when empty.
fn name_pattern(q: Option<&str>) -> Option<String> {
    let q: String = q?.trim().chars().take(Q_MAX).collect();
    let q = q.trim();
    if q.is_empty() {
        return None;
    }
    let mut p = String::with_capacity(q.len() + 2);
    p.push('%');
    for c in q.chars() {
        if matches!(c, '\\' | '%' | '_') {
            p.push('\\');
        }
        p.push(c);
    }
    p.push('%');
    Some(p)
}

/// Page count for `matches` rows, at least 1.
fn page_count(matches: i64, per_page: u32) -> u32 {
    let per = i64::from(per_page.max(1));
    u32::try_from(((matches.max(0) + per - 1) / per).max(1)).unwrap_or(u32::MAX)
}

/// Splits the ranked rows (one page plus possibly the caller) into the response.
fn assemble(rows: &[Row], me: Uuid, total: i64, matches: i64, page: u32, per_page: u32) -> Leaderboard {
    Leaderboard {
        entries: rows.iter().filter(|r| r.in_page).map(|r| entry(r, me)).collect(),
        you: rows.iter().find(|r| r.id == me).map(|r| entry(r, me)),
        total,
        page,
        per_page,
        pages: page_count(matches, per_page),
        matches,
    }
}

async fn load(db: &PgPool, me: Uuid, q: &LeaderboardQuery) -> ApiResult<Leaderboard> {
    let pattern = name_pattern(q.q.as_deref());
    let per_page = q.per_page.unwrap_or(PER_PAGE).clamp(PER_PAGE_MIN, PER_PAGE_MAX);
    let (total, matches): (i64, i64) = sqlx::query_as(
        "SELECT count(*), count(*) FILTER (WHERE $1::text IS NULL OR u.display_name ILIKE $1 ESCAPE '\\')
         FROM users u JOIN player p ON p.user_id = u.id
         WHERE u.onboarded_at IS NOT NULL AND u.leaderboard_visible",
    )
    .bind(pattern.as_deref())
    .fetch_one(db)
    .await?;
    let page = q.page.unwrap_or(1).clamp(1, page_count(matches, per_page));
    let offset = i64::from(page - 1) * i64::from(per_page);
    let rows: Vec<Row> = sqlx::query_as(
        "WITH ranked AS (
             SELECT u.id, u.display_name, p.xp, p.rank, p.title,
                    CASE WHEN u.profile_public THEN u.share_slug END AS profile,
                    row_number() OVER (ORDER BY p.xp DESC, u.created_at, u.id) AS position
             FROM users u JOIN player p ON p.user_id = u.id
             WHERE u.onboarded_at IS NOT NULL AND u.leaderboard_visible
         ), found AS (
             SELECT id, row_number() OVER (ORDER BY position) AS idx FROM ranked
             WHERE $2::text IS NULL OR display_name ILIKE $2 ESCAPE '\\'
         )
         SELECT r.id, r.display_name, r.xp, r.rank, r.title, r.position, r.profile,
                COALESCE(f.idx > $3 AND f.idx <= $3 + $4, false) AS in_page
         FROM ranked r LEFT JOIN found f ON f.id = r.id
         WHERE (f.idx > $3 AND f.idx <= $3 + $4) OR r.id = $1
         ORDER BY r.position",
    )
    .bind(me)
    .bind(pattern.as_deref())
    .bind(offset)
    .bind(i64::from(per_page))
    .fetch_all(db)
    .await?;
    Ok(assemble(&rows, me, total, matches, page, per_page))
}

/// The global leaderboard.
///
/// One page of players by XP (earliest account wins ties), plus the caller's own position.
/// `q` filters by display name (case-insensitive); positions stay global. Shows display name,
/// level, rank and title only. Players who opted out are left out entirely.
///
/// # Metadata
///
/// @tag leaderboard
#[rovo]
pub async fn get_leaderboard(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Query(q): Query<LeaderboardQuery>,
) -> ApiResult<Json<Leaderboard>> {
    Ok(Json(load(&s.db, auth.subject, &q).await?))
}

/// Whether you appear on the leaderboard.
///
/// # Metadata
///
/// @tag profile
#[rovo]
pub async fn get_visibility(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
) -> ApiResult<Json<LeaderboardVisibility>> {
    let (visible,): (bool,) = sqlx::query_as("SELECT leaderboard_visible FROM users WHERE id = $1")
        .bind(auth.subject)
        .fetch_one(&s.db)
        .await?;
    Ok(Json(LeaderboardVisibility { visible }))
}

/// Show or hide yourself on the leaderboard.
///
/// # Metadata
///
/// @tag profile
#[rovo]
pub async fn put_visibility(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<LeaderboardVisibility>,
) -> ApiResult<Json<LeaderboardVisibility>> {
    sqlx::query("UPDATE users SET leaderboard_visible = $2 WHERE id = $1")
        .bind(auth.subject)
        .bind(b.visible)
        .execute(&s.db)
        .await?;
    Ok(Json(LeaderboardVisibility { visible: b.visible }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(n: u8, xp: i64, position: i64, in_page: bool) -> Row {
        Row {
            id: Uuid::from_bytes([n; 16]),
            display_name: format!("p{n}"),
            xp,
            rank: "C".into(),
            title: None,
            position,
            profile: None,
            in_page,
        }
    }

    #[test]
    fn caller_outside_page_is_only_in_you() {
        let mut rows: Vec<Row> = (1..=25).map(|i| row(i, 10_000 - i64::from(i), i64::from(i), true)).collect();
        rows.push(row(200, 5, 57, false));
        let me = Uuid::from_bytes([200; 16]);
        let lb = assemble(&rows, me, 60, 60, 1, 25);
        assert_eq!(lb.entries.len(), 25);
        assert!(lb.entries.iter().all(|e| !e.you));
        let you = lb.you.unwrap();
        assert_eq!((you.position, you.you, you.level), (57, true, 1));
        assert_eq!((lb.total, lb.matches, lb.page, lb.per_page, lb.pages), (60, 60, 1, 25, 3));
    }

    #[test]
    fn caller_in_page_is_flagged_in_both() {
        let rows = vec![row(1, 400, 1, true), row(2, 100, 2, true)];
        let lb = assemble(&rows, Uuid::from_bytes([2; 16]), 2, 2, 1, 25);
        assert!(lb.entries[1].you && !lb.entries[0].you);
        assert_eq!(lb.you.as_ref(), Some(&lb.entries[1]));
        assert_eq!(lb.entries[0].level, player::level_for(400).level);
    }

    #[test]
    fn opted_out_caller_has_no_row() {
        let rows = vec![row(1, 400, 1, true)];
        let lb = assemble(&rows, Uuid::from_bytes([9; 16]), 1, 1, 1, 25);
        assert!(lb.you.is_none());
        assert_eq!(lb.entries.len(), 1);
    }

    #[test]
    fn search_keeps_global_positions() {
        let rows = vec![row(1, 400, 1, false), row(7, 90, 7, true), row(9, 50, 9, true)];
        let lb = assemble(&rows, Uuid::from_bytes([1; 16]), 30, 2, 1, 25);
        assert_eq!(lb.entries.iter().map(|e| e.position).collect::<Vec<_>>(), vec![7, 9]);
        assert_eq!(lb.you.map(|y| y.position), Some(1));
        assert_eq!((lb.matches, lb.pages), (2, 1));
    }

    #[test]
    fn pages_round_up_and_never_zero() {
        assert_eq!(page_count(0, 25), 1);
        assert_eq!(page_count(25, 25), 1);
        assert_eq!(page_count(26, 25), 2);
        assert_eq!(page_count(100, 10), 10);
    }

    #[test]
    fn name_pattern_escapes_and_trims() {
        assert_eq!(name_pattern(None), None);
        assert_eq!(name_pattern(Some("   ")), None);
        assert_eq!(name_pattern(Some("  Jin ")).as_deref(), Some("%Jin%"));
        assert_eq!(name_pattern(Some(r"a%b_c\d")).as_deref(), Some(r"%a\%b\_c\\d%"));
        let long = "x".repeat(100);
        assert_eq!(name_pattern(Some(&long)).map(|p| p.len()), Some(Q_MAX + 2));
    }
}
