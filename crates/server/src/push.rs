//! Web Push: VAPID keys, subscriptions, reminders and the background scheduler.

use std::time::Duration;

use domain::day;
use jiff::{Timestamp, ToSpan, tz::TimeZone};
use rovo::prelude::*;
use sad_web_push::{
    ContentEncoding, HyperWebPushClient, SubscriptionInfo, VapidSignatureBuilder, WebPushClient, WebPushError,
    WebPushMessageBuilder,
};
use serde::{Deserialize, Serialize};
use session_guard::AuthSession;
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    config::Config,
    engine::{self, DAY_COLUMNS, DayRow},
    error::{ApiError, ApiResult},
    state::AppState,
    util::{b64url, jts, now, ots, random_bytes},
};

const KINDS: [&str; 4] = ["morning", "evening", "final", "summary"];
/// A reminder this late (server was down) is skipped instead of sent.
const STALE_AFTER_MIN: i64 = 90;
/// Subscriptions are dropped after this many failures in a row.
const MAX_FAILURES: i32 = 10;

pub struct Push {
    private_key: String,
    public_key: String,
    subject: String,
    client: HyperWebPushClient,
}

#[derive(Serialize, Clone)]
pub struct Payload {
    pub title: String,
    pub body: String,
    pub url: String,
    pub tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge_count: Option<u32>,
}

impl Push {
    /// Uses `VAPID_PRIVATE_KEY`, else the key stored in `app_secrets`, else generates and stores one.
    pub async fn init(db: &PgPool, config: &Config) -> anyhow::Result<Self> {
        let private_key = match &config.vapid_private_key {
            Some(k) => k.clone(),
            None => {
                let stored: Option<(String,)> =
                    sqlx::query_as("SELECT value FROM app_secrets WHERE key = 'vapid_private_key'")
                        .fetch_optional(db)
                        .await?;
                match stored {
                    Some((k,)) => k,
                    None => {
                        let k = loop {
                            let k = b64url(&random_bytes::<32>());
                            if VapidSignatureBuilder::from_base64_no_sub(&k).is_ok() {
                                break k;
                            }
                        };
                        sqlx::query("INSERT INTO app_secrets (key, value) VALUES ('vapid_private_key', $1) ON CONFLICT (key) DO NOTHING")
                            .bind(&k)
                            .execute(db)
                            .await?;
                        let (k,): (String,) =
                            sqlx::query_as("SELECT value FROM app_secrets WHERE key = 'vapid_private_key'")
                                .fetch_one(db)
                                .await?;
                        k
                    }
                }
            }
        };
        let partial =
            VapidSignatureBuilder::from_base64_no_sub(&private_key).map_err(|e| anyhow::anyhow!("VAPID key: {e:?}"))?;
        let public_key = b64url(&partial.get_public_key());
        let client = HyperWebPushClient::with_timeout(Duration::from_secs(15))
            .map_err(|e| anyhow::anyhow!("push client: {e:?}"))?;
        Ok(Self { private_key, public_key, subject: config.vapid_subject.clone(), client })
    }

    pub fn public_key(&self) -> &str {
        &self.public_key
    }

    async fn send(&self, sub: &SubscriptionInfo, payload: &[u8]) -> Result<(), WebPushError> {
        let mut sig = VapidSignatureBuilder::from_base64(&self.private_key, sub)?;
        sig.add_claim("sub", self.subject.as_str());
        let mut msg = WebPushMessageBuilder::new(sub);
        msg.set_payload(ContentEncoding::Aes128Gcm, payload);
        msg.set_ttl(4 * 3600);
        msg.set_vapid_signature(sig.build()?);
        self.client.send(msg.build()?).await
    }
}

/// Sends to every subscription of a user; returns how many accepted it.
pub async fn send_to_user(db: &PgPool, push: &Push, user_id: Uuid, payload: &Payload) -> ApiResult<usize> {
    let subs: Vec<(Uuid, String, String, String)> =
        sqlx::query_as("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(db)
            .await?;
    let body = serde_json::to_vec(payload).map_err(ApiError::internal)?;
    let mut sent = 0;
    for (id, endpoint, p256dh, auth) in subs {
        let info = SubscriptionInfo::new(endpoint, p256dh, auth);
        match push.send(&info, &body).await {
            Ok(()) => {
                sent += 1;
                sqlx::query("UPDATE push_subscriptions SET last_success_at = now(), failures = 0 WHERE id = $1")
                    .bind(id)
                    .execute(db)
                    .await?;
            }
            Err(WebPushError::EndpointNotValid(_) | WebPushError::EndpointNotFound(_) | WebPushError::InvalidUri) => {
                sqlx::query("DELETE FROM push_subscriptions WHERE id = $1").bind(id).execute(db).await?;
            }
            Err(e) => {
                tracing::warn!(error = ?e, "push failed");
                sqlx::query("UPDATE push_subscriptions SET failures = failures + 1 WHERE id = $1")
                    .bind(id)
                    .execute(db)
                    .await?;
                sqlx::query("DELETE FROM push_subscriptions WHERE id = $1 AND failures >= $2")
                    .bind(id)
                    .bind(MAX_FAILURES)
                    .execute(db)
                    .await?;
            }
        }
    }
    Ok(sent)
}

// ---------------------------------------------------------------------------------------------
// Reminders

fn default_minute(kind: &str, reset_hour: i16) -> (i32, bool) {
    let rh = i32::from(reset_hour);
    match kind {
        "morning" => (8 * 60, true),
        "evening" => (20 * 60, true),
        "final" => (((rh + 23) % 24) * 60, false),
        _ => (rh * 60, false),
    }
}

pub async fn insert_default_reminders(conn: &mut PgConnection, user_id: Uuid) -> ApiResult<()> {
    let (rh,): (i16,) =
        sqlx::query_as("SELECT reset_hour FROM users WHERE id = $1").bind(user_id).fetch_one(&mut *conn).await?;
    for kind in KINDS {
        let (minute, enabled) = default_minute(kind, rh);
        sqlx::query(
            "INSERT INTO reminders (user_id, kind, local_minute, enabled) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
        )
        .bind(user_id)
        .bind(kind)
        .bind(minute)
        .bind(enabled)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Where a reminder belongs after the reset hour changed: `Some(minute)` for an uncustomized
/// reminder whose default follows the reset hour (`final`, `summary`), `None` to leave it.
fn realigned_minute(kind: &str, customized: bool, reset_hour: i16) -> Option<i32> {
    (!customized && matches!(kind, "final" | "summary")).then(|| default_minute(kind, reset_hour).0)
}

/// Moves the reset-hour-bound reminders the user hasn't customized to the current reset hour's
/// defaults, then reschedules. Call whenever `reset_hour` may have changed.
pub async fn realign_reminders(conn: &mut PgConnection, user_id: Uuid) -> ApiResult<()> {
    let (rh,): (i16,) =
        sqlx::query_as("SELECT reset_hour FROM users WHERE id = $1").bind(user_id).fetch_one(&mut *conn).await?;
    let rows: Vec<(String, i32, bool)> =
        sqlx::query_as("SELECT kind, local_minute, customized FROM reminders WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(&mut *conn)
            .await?;
    for (kind, minute, customized) in rows {
        if let Some(m) = realigned_minute(&kind, customized, rh)
            && m != minute
        {
            sqlx::query("UPDATE reminders SET local_minute = $3 WHERE user_id = $1 AND kind = $2")
                .bind(user_id)
                .bind(&kind)
                .bind(m)
                .execute(&mut *conn)
                .await?;
        }
    }
    reschedule_reminders(conn, user_id).await
}

/// Next wall-clock occurrence of a local minute after `after`.
fn next_fire(tz: &TimeZone, minute: i32, after: Timestamp) -> Timestamp {
    let local = after.to_zoned(tz.clone());
    let (h, m) = ((minute / 60) as i8, (minute % 60) as i8);
    let mut date = local.date();
    for _ in 0..3 {
        if let Ok(z) = tz.to_ambiguous_zoned(date.at(h, m, 0, 0)).compatible()
            && z.timestamp() > after
        {
            return z.timestamp();
        }
        date = date.tomorrow().unwrap_or(date);
    }
    after + 24.hours()
}

/// Recomputes `next_fire_at` for all of a user's reminders (after onboarding or a settings change).
pub async fn reschedule_reminders(conn: &mut PgConnection, user_id: Uuid) -> ApiResult<()> {
    let (tz, onboarded): (String, bool) =
        sqlx::query_as("SELECT timezone, onboarded_at IS NOT NULL FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_one(&mut *conn)
            .await?;
    let tz = day::parse_tz(&tz);
    let rows: Vec<(String, i32, bool)> =
        sqlx::query_as("SELECT kind, local_minute, enabled FROM reminders WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(&mut *conn)
            .await?;
    let at = jts(now());
    for (kind, minute, enabled) in rows {
        let next = (enabled && onboarded).then(|| ots(next_fire(&tz, minute, at)));
        sqlx::query("UPDATE reminders SET next_fire_at = $3 WHERE user_id = $1 AND kind = $2")
            .bind(user_id)
            .bind(kind)
            .bind(next)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct Reminder {
    /// `morning` | `evening` | `final` | `summary`
    pub kind: String,
    /// Local time, `HH:MM`.
    pub local_time: String,
    pub enabled: bool,
}

fn parse_hhmm(s: &str) -> Option<i32> {
    let (h, m) = s.split_once(':')?;
    let (h, m): (i32, i32) = (h.parse().ok()?, m.parse().ok()?);
    ((0..24).contains(&h) && (0..60).contains(&m)).then_some(h * 60 + m)
}

async fn load_reminders(db: &PgPool, user_id: Uuid) -> ApiResult<Vec<Reminder>> {
    let rows: Vec<(String, i32, bool)> =
        sqlx::query_as("SELECT kind, local_minute, enabled FROM reminders WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(db)
            .await?;
    let mut out: Vec<Reminder> = rows
        .into_iter()
        .map(|(kind, m, enabled)| Reminder { kind, local_time: format!("{:02}:{:02}", m / 60, m % 60), enabled })
        .collect();
    out.sort_by_key(|r| KINDS.iter().position(|k| *k == r.kind));
    Ok(out)
}

/// Reminder times.
///
/// # Metadata
///
/// @tag push
#[rovo]
pub async fn get_reminders(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Vec<Reminder>>> {
    let mut conn = s.db.acquire().await?;
    insert_default_reminders(&mut conn, auth.subject).await?;
    drop(conn);
    Ok(Json(load_reminders(&s.db, auth.subject).await?))
}

/// Update reminder times.
///
/// Send any subset of the four reminders; the others keep their settings.
///
/// # Metadata
///
/// @tag push
#[rovo]
pub async fn put_reminders(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<Vec<Reminder>>,
) -> ApiResult<Json<Vec<Reminder>>> {
    let mut tx = s.db.begin().await?;
    insert_default_reminders(&mut tx, auth.subject).await?;
    for r in &b {
        if !KINDS.contains(&r.kind.as_str()) {
            return Err(ApiError::bad_request("invalid_kind", format!("Unknown reminder {:?}.", r.kind)));
        }
        let minute = parse_hhmm(&r.local_time)
            .ok_or_else(|| ApiError::bad_request("invalid_time", "local_time must be HH:MM."))?;
        // A changed time pins the reminder: it no longer follows the reset hour.
        sqlx::query(
            "UPDATE reminders SET customized = customized OR local_minute <> $3, local_minute = $3, enabled = $4
             WHERE user_id = $1 AND kind = $2",
        )
        .bind(auth.subject)
        .bind(&r.kind)
        .bind(minute)
        .bind(r.enabled)
        .execute(&mut *tx)
        .await?;
    }
    reschedule_reminders(&mut tx, auth.subject).await?;
    tx.commit().await?;
    Ok(Json(load_reminders(&s.db, auth.subject).await?))
}

#[derive(Serialize, JsonSchema)]
pub struct VapidKey {
    /// Base64url public key, for `applicationServerKey`.
    pub key: String,
}

#[derive(Deserialize, JsonSchema)]
pub struct SubscriptionKeys {
    pub p256dh: String,
    pub auth: String,
}

#[derive(Deserialize, JsonSchema)]
pub struct Subscribe {
    pub endpoint: String,
    pub keys: SubscriptionKeys,
}

#[derive(Deserialize, JsonSchema)]
pub struct Unsubscribe {
    pub endpoint: String,
}

/// VAPID public key.
///
/// # Metadata
///
/// @tag push
#[rovo]
pub async fn vapid_key(State(s): State<AppState>) -> ApiResult<Json<VapidKey>> {
    Ok(Json(VapidKey { key: s.push.public_key().to_owned() }))
}

/// Register a push subscription.
///
/// # Metadata
///
/// @tag push
#[rovo]
pub async fn subscribe(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<Subscribe>,
) -> ApiResult<StatusCode> {
    let valid = url::Url::parse(&b.endpoint).is_ok_and(|u| u.scheme() == "https")
        && b.endpoint.len() <= 2048
        && (1..=200).contains(&b.keys.p256dh.len())
        && (1..=100).contains(&b.keys.auth.len());
    if !valid {
        return Err(ApiError::bad_request("invalid_subscription", "Not a valid push subscription."));
    }
    sqlx::query(
        "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = $2, p256dh = $4, auth = $5, failures = 0",
    )
    .bind(Uuid::now_v7())
    .bind(auth.subject)
    .bind(&b.endpoint)
    .bind(&b.keys.p256dh)
    .bind(&b.keys.auth)
    .execute(&s.db)
    .await?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM push_subscriptions WHERE user_id = $1")
        .bind(auth.subject)
        .fetch_one(&s.db)
        .await?;
    if n > 10 {
        sqlx::query(
            "DELETE FROM push_subscriptions WHERE id IN (
               SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY coalesce(last_success_at, created_at) LIMIT $2)",
        )
        .bind(auth.subject)
        .bind(n - 10)
        .execute(&s.db)
        .await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Remove a push subscription.
///
/// # Metadata
///
/// @tag push
#[rovo]
pub async fn unsubscribe(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Json(b): Json<Unsubscribe>,
) -> ApiResult<StatusCode> {
    sqlx::query("DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2")
        .bind(auth.subject)
        .bind(&b.endpoint)
        .execute(&s.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Send a test notification.
///
/// # Metadata
///
/// @tag push
#[rovo]
pub async fn test_push(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<StatusCode> {
    let payload = Payload {
        title: "[System] Test".into(),
        body: "Notifications are working. The System will remind you of your daily quest.".into(),
        url: "/".into(),
        tag: "test".into(),
        badge_count: None,
    };
    if send_to_user(&s.db, &s.push, auth.subject, &payload).await? == 0 {
        return Err(ApiError::conflict(
            "no_subscription",
            "No device accepted the notification. Turn notifications on first.",
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------------------------
// Scheduler

pub fn spawn_scheduler(db: PgPool, push: std::sync::Arc<Push>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if let Err(e) = run_once(&db, &push).await {
                tracing::error!(error = %e, "scheduler run failed");
            }
        }
    });
}

async fn run_once(db: &PgPool, push: &Push) -> anyhow::Result<()> {
    let at = now();
    // 1. Roll quest days over and finalize the ones that are due.
    let users: Vec<(Uuid,)> = sqlx::query_as(
        "SELECT u.id FROM users u WHERE u.onboarded_at IS NOT NULL AND (
           EXISTS (SELECT 1 FROM quest_days q WHERE q.user_id = u.id AND q.finalized_at IS NULL AND q.finalize_after <= $1)
           OR NOT EXISTS (SELECT 1 FROM quest_days q WHERE q.user_id = u.id AND q.ends_at > $1))",
    )
    .bind(at)
    .fetch_all(db)
    .await?;
    for (uid,) in users {
        if let Err(e) = engine::sync_user(db, uid, at).await {
            tracing::error!(user = %uid, error = ?e, "sync failed");
        }
    }

    // 2. Claim the due reminders (moving next_fire_at forward first, so no other instance sends them).
    let due: Vec<(Uuid, String, i32, OffsetDateTime, String)> = sqlx::query_as(
        "SELECT r.user_id, r.kind, r.local_minute, r.next_fire_at, u.timezone FROM reminders r JOIN users u ON u.id = r.user_id
         WHERE r.enabled AND r.next_fire_at <= $1 ORDER BY r.next_fire_at LIMIT 500 FOR UPDATE OF r SKIP LOCKED",
    )
    .bind(at)
    .fetch_all(db)
    .await?;
    let mut claimed = Vec::new();
    for (uid, kind, minute, fire_at, tz) in due {
        let next = ots(next_fire(&day::parse_tz(&tz), minute, jts(at)));
        let n = sqlx::query(
            "UPDATE reminders SET next_fire_at = $4 WHERE user_id = $1 AND kind = $2 AND next_fire_at = $3",
        )
        .bind(uid)
        .bind(&kind)
        .bind(fire_at)
        .bind(next)
        .execute(db)
        .await?
        .rows_affected();
        if n == 1 && (at - fire_at).whole_minutes() <= STALE_AFTER_MIN {
            claimed.push((uid, kind));
        }
    }
    for (uid, kind) in claimed {
        match reminder_payload(db, uid, &kind).await {
            Ok(Some(p)) => {
                if let Err(e) = send_to_user(db, push, uid, &p).await {
                    tracing::warn!(user = %uid, error = ?e, "reminder send failed");
                }
            }
            Ok(None) => {}
            Err(e) => tracing::warn!(user = %uid, error = ?e, "reminder failed"),
        }
    }

    // 3. Housekeeping.
    sqlx::query("DELETE FROM webauthn_states WHERE expires_at < $1").bind(at).execute(db).await?;
    sqlx::query("DELETE FROM device_links WHERE expires_at < $1 - interval '1 day'").bind(at).execute(db).await?;
    Ok(())
}

fn fmt_amount(unit: &str, n: u32) -> String {
    if unit == "m" { format!("{:.1} km", f64::from(n) / 1000.0) } else { n.to_string() }
}

/// Builds the message for a reminder, or `None` when it shouldn't be sent today.
async fn reminder_payload(db: &PgPool, uid: Uuid, kind: &str) -> ApiResult<Option<Payload>> {
    let mut conn = db.acquire().await?;
    let rows: Vec<DayRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {DAY_COLUMNS} FROM quest_days WHERE user_id = $1 ORDER BY date DESC LIMIT 2"
    )))
    .bind(uid)
    .fetch_all(&mut *conn)
    .await?;
    let Some(today) = rows.first() else { return Ok(None) };

    if kind == "summary" {
        let Some(prev) = rows.get(1).filter(|r| r.finalized_at.is_some()) else { return Ok(None) };
        let body = match prev.status.as_str() {
            "completed" => format!("Quest complete. +{} XP. A new quest has arrived.", prev.xp_awarded),
            "failed" => "Quest failed. The streak is reset. A new quest has arrived.".to_owned(),
            "rest" => "Rest day taken. A new quest has arrived.".to_owned(),
            _ => return Ok(None),
        };
        return Ok(Some(Payload {
            title: "[System] Day summary".into(),
            body,
            url: "/".into(),
            tag: "summary".into(),
            badge_count: None,
        }));
    }

    if today.status != "open" || today.finalized_at.is_some() {
        return Ok(None);
    }
    let done = engine::day_done(&mut conn, uid, today.date).await?;
    let left: Vec<(String, String, u32)> = today
        .objectives()
        .into_iter()
        .filter(|o| o.active)
        .filter_map(|o| {
            let d = engine::done_of(&done, "objective", o.objective.as_str());
            (d < o.target)
                .then(|| (o.objective.label().to_lowercase(), o.objective.unit().as_str().to_owned(), o.target - d))
        })
        .collect();
    let badge = Some(left.len() as u32);
    let list =
        left.iter().map(|(label, unit, n)| format!("{} {label}", fmt_amount(unit, *n))).collect::<Vec<_>>().join(", ");
    let p = match kind {
        "morning" => {
            let all: Vec<String> = today
                .objectives()
                .into_iter()
                .filter(|o| o.active)
                .map(|o| {
                    format!(
                        "{} {}",
                        fmt_amount(o.objective.unit().as_str(), o.target),
                        o.objective.label().to_lowercase()
                    )
                })
                .collect();
            Payload {
                title: "[System] Daily Quest has arrived".into(),
                body: format!("Today: {}.", all.join(", ")),
                url: "/".into(),
                tag: "quest".into(),
                badge_count: badge,
            }
        }
        _ if left.is_empty() => return Ok(None),
        "evening" => Payload {
            title: "[System] Quest incomplete".into(),
            body: format!("Remaining: {list}."),
            url: "/".into(),
            tag: "quest".into(),
            badge_count: badge,
        },
        _ => Payload {
            title: "[System] Final warning".into(),
            body: format!("The quest resets in an hour. Remaining: {list}. Failing it means a penalty."),
            url: "/".into(),
            tag: "quest".into(),
            badge_count: badge,
        },
    };
    Ok(Some(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uncustomized_reset_bound_reminders_follow_reset_hour() {
        assert_eq!(realigned_minute("final", false, 4), Some(3 * 60));
        assert_eq!(realigned_minute("summary", false, 4), Some(4 * 60));
        assert_eq!(realigned_minute("final", false, 0), Some(23 * 60));
        assert_eq!(realigned_minute("summary", false, 0), Some(0));
    }

    #[test]
    fn customized_and_fixed_reminders_stay() {
        assert_eq!(realigned_minute("final", true, 6), None);
        assert_eq!(realigned_minute("summary", true, 6), None);
        assert_eq!(realigned_minute("morning", false, 6), None);
        assert_eq!(realigned_minute("evening", false, 6), None);
    }
}
