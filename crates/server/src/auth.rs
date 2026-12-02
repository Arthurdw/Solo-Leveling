//! Passkey ceremonies, passkey management, device links and sessions.

use std::time::Duration;

use rovo::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use session_guard::{AuthSession, NewSession, PgStore, Sessions, axum::LoggedOut};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;
use webauthn_rs::prelude::{
    CredentialID, DiscoverableAuthentication, DiscoverableKey, Passkey, PasskeyAuthentication, PasskeyRegistration,
    PublicKeyCredential, RegisterPublicKeyCredential,
};

use crate::{
    account::{self, Me},
    error::{ApiError, ApiResult},
    state::AppState,
    util::{b64url, clean_name, fmt_opt_ts, fmt_ts, now, random_bytes},
};

const CEREMONY_TTL: Duration = Duration::from_secs(5 * 60);
const DEVICE_LINK_TTL: Duration = Duration::from_secs(10 * 60);

/// A WebAuthn ceremony to run in the browser.
#[derive(Serialize, JsonSchema)]
pub struct Ceremony {
    /// Pass back in the matching `*/finish` call.
    pub challenge_id: Uuid,
    /// WebAuthn options as produced by webauthn-rs (`{ publicKey, mediation? }`).
    pub options: Value,
}

#[derive(Deserialize, JsonSchema)]
pub struct RegisterStart {
    pub display_name: String,
}

#[derive(Deserialize, JsonSchema)]
pub struct RegisterFinish {
    pub challenge_id: Uuid,
    /// `PublicKeyCredential.toJSON()` of the new credential.
    pub credential: Value,
    pub passkey_name: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
pub struct CeremonyFinish {
    pub challenge_id: Uuid,
    /// `PublicKeyCredential.toJSON()` of the assertion.
    pub credential: Value,
}

#[derive(Deserialize, JsonSchema)]
pub struct LoginQuery {
    /// Conditional mediation (passkey autofill) instead of the button flow.
    pub conditional: Option<bool>,
}

#[derive(Serialize, JsonSchema)]
pub struct PasskeyInfo {
    pub id: Uuid,
    pub name: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
    /// Synced by a passkey provider (iCloud Keychain, Google Password Manager…).
    pub backed_up: bool,
}

#[derive(Deserialize, JsonSchema)]
pub struct RenamePasskey {
    pub name: String,
}

#[derive(Serialize, JsonSchema)]
pub struct DeviceLink {
    pub code: String,
    /// `${origin}/link/${code}`: show as a QR code.
    pub url: String,
    pub expires_at: String,
}

#[derive(Serialize, JsonSchema)]
pub struct DeviceLinkInfo {
    pub display_name: String,
    pub expires_at: String,
}

#[derive(Serialize, JsonSchema)]
pub struct SessionItem {
    pub id: Uuid,
    /// The session making this request.
    pub current: bool,
    pub browser: Option<String>,
    pub os: Option<String>,
    pub created_at: String,
    pub last_seen_at: String,
}

// ---------------------------------------------------------------------------------------------
// Ceremony state
// ---------------------------------------------------------------------------------------------

struct Stored {
    state: Value,
    user_id: Option<Uuid>,
    data: Value,
}

async fn save_state(
    db: &PgPool,
    kind: &str,
    state: &impl Serialize,
    user_id: Option<Uuid>,
    data: Value,
) -> ApiResult<Uuid> {
    let id = Uuid::new_v4();
    let state = serde_json::to_value(state).map_err(ApiError::internal)?;
    sqlx::query(
        "INSERT INTO webauthn_states (id, kind, state, user_id, data, expires_at) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(kind)
    .bind(state)
    .bind(user_id)
    .bind(data)
    .bind(now() + CEREMONY_TTL)
    .execute(db)
    .await?;
    Ok(id)
}

/// Takes (and deletes) a ceremony state: each challenge can be answered once.
async fn take_state(db: &PgPool, id: Uuid, kind: &str) -> ApiResult<Stored> {
    let row: Option<(Value, Option<Uuid>, Value)> = sqlx::query_as(
        "DELETE FROM webauthn_states WHERE id = $1 AND kind = $2 AND expires_at > now() RETURNING state, user_id, data",
    )
    .bind(id)
    .bind(kind)
    .fetch_optional(db)
    .await?;
    let (state, user_id, data) =
        row.ok_or_else(|| ApiError::bad_request("ceremony_expired", "The sign-in request expired. Try again."))?;
    Ok(Stored { state, user_id, data })
}

fn parse<T: serde::de::DeserializeOwned>(v: Value) -> ApiResult<T> {
    serde_json::from_value(v)
        .map_err(|e| ApiError::bad_request("invalid_credential", format!("Malformed credential: {e}")))
}

fn restore<T: serde::de::DeserializeOwned>(v: Value) -> ApiResult<T> {
    serde_json::from_value(v).map_err(ApiError::internal)
}

/// Discoverable credentials are what make username-less sign-in work.
fn require_resident_key(mut options: Value) -> Value {
    if let Some(sel) = options.pointer_mut("/publicKey/authenticatorSelection").and_then(Value::as_object_mut) {
        sel.insert("residentKey".into(), json!("required"));
        sel.insert("requireResidentKey".into(), json!(true));
    }
    options
}

fn backed_up(pk: &Passkey) -> bool {
    serde_json::to_value(pk)
        .ok()
        .and_then(|v| v.pointer("/cred/backup_state").and_then(Value::as_bool))
        .unwrap_or(false)
}

/// A readable default name from the user agent: "iPhone", "Mac", "Android", …
fn device_name(user_agent: Option<&str>) -> String {
    let ua = user_agent.unwrap_or_default();
    let name = [
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Android", "Android"),
        ("Macintosh", "Mac"),
        ("Windows", "Windows"),
        ("CrOS", "Chromebook"),
        ("Linux", "Linux"),
    ]
    .iter()
    .find(|(needle, _)| ua.contains(needle))
    .map_or("Passkey", |(_, n)| n);
    name.to_owned()
}

async fn insert_passkey(conn: &mut PgConnection, user_id: Uuid, pk: &Passkey, name: &str) -> ApiResult<PasskeyInfo> {
    let id = Uuid::new_v4();
    let created_at = now();
    let bu = backed_up(pk);
    let res = sqlx::query(
        "INSERT INTO passkeys (id, user_id, credential_id, passkey, name, backed_up, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(user_id)
    .bind(pk.cred_id().to_vec())
    .bind(serde_json::to_value(pk).map_err(ApiError::internal)?)
    .bind(name)
    .bind(bu)
    .bind(created_at)
    .execute(&mut *conn)
    .await;
    match res {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            Err(ApiError::conflict("passkey_exists", "This passkey is already registered."))
        }
        Err(e) => Err(e.into()),
        Ok(_) => Ok(PasskeyInfo {
            id,
            name: name.to_owned(),
            created_at: fmt_ts(created_at),
            last_used_at: None,
            backed_up: bu,
        }),
    }
}

async fn user_passkeys(db: &PgPool, user_id: Uuid) -> ApiResult<Vec<Passkey>> {
    let rows: Vec<(Value,)> =
        sqlx::query_as("SELECT passkey FROM passkeys WHERE user_id = $1").bind(user_id).fetch_all(db).await?;
    rows.into_iter().map(|(v,)| restore(v)).collect()
}

async fn display_name(db: &PgPool, user_id: Uuid) -> ApiResult<String> {
    let (name,): (String,) = sqlx::query_as("SELECT display_name FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| ApiError::unauthorized("not_authenticated", "Account not found."))?;
    Ok(name)
}

/// Starts registering one more passkey for an existing user.
async fn start_add(s: &AppState, user_id: Uuid, kind: &str, data: Value) -> ApiResult<Ceremony> {
    let name = display_name(&s.db, user_id).await?;
    let exclude: Vec<CredentialID> = user_passkeys(&s.db, user_id).await?.iter().map(|p| p.cred_id().clone()).collect();
    let (ccr, reg) = s.webauthn.start_passkey_registration(user_id, &name, &name, Some(exclude))?;
    let options = require_resident_key(serde_json::to_value(&ccr).map_err(ApiError::internal)?);
    let challenge_id = save_state(&s.db, kind, &reg, Some(user_id), data).await?;
    Ok(Ceremony { challenge_id, options })
}

/// Verifies an assertion against the stored passkey and saves its updated counter.
async fn verify_stored(s: &AppState, user_id: Uuid, cred_id: &[u8]) -> ApiResult<(Uuid, Passkey)> {
    let row: Option<(Uuid, Value)> =
        sqlx::query_as("SELECT id, passkey FROM passkeys WHERE user_id = $1 AND credential_id = $2")
            .bind(user_id)
            .bind(cred_id)
            .fetch_optional(&s.db)
            .await?;
    let (id, pk) = row.ok_or_else(|| ApiError::unauthorized("unknown_passkey", "This passkey is not registered."))?;
    Ok((id, restore(pk)?))
}

async fn touch_passkey(db: &PgPool, id: Uuid, pk: &Passkey) -> ApiResult<()> {
    sqlx::query("UPDATE passkeys SET passkey = $2, backed_up = $3, last_used_at = now() WHERE id = $1")
        .bind(id)
        .bind(serde_json::to_value(pk).map_err(ApiError::internal)?)
        .bind(backed_up(pk))
        .execute(db)
        .await?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Registration and sign-in
// ---------------------------------------------------------------------------------------------

/// Start creating an account.
///
/// Creates a new user handle and returns passkey creation options.
///
/// # Metadata
///
/// @tag auth
#[rovo]
pub async fn register_start(State(s): State<AppState>, Json(b): Json<RegisterStart>) -> ApiResult<Json<Ceremony>> {
    let name = clean_name(&b.display_name, "Display name", 40)?;
    let user_id = Uuid::new_v4();
    let (ccr, reg) = s.webauthn.start_passkey_registration(user_id, &name, &name, None)?;
    let options = require_resident_key(serde_json::to_value(&ccr).map_err(ApiError::internal)?);
    let challenge_id = save_state(&s.db, "register", &reg, Some(user_id), json!({ "display_name": name })).await?;
    Ok(Json(Ceremony { challenge_id, options }))
}

/// Finish creating an account.
///
/// Verifies the new passkey, creates the account and signs in.
///
/// # Metadata
///
/// @tag auth
#[rovo]
pub async fn register_finish(
    State(s): State<AppState>,
    sessions: Sessions<PgStore>,
    Json(b): Json<RegisterFinish>,
) -> ApiResult<(NewSession, Json<Me>)> {
    let st = take_state(&s.db, b.challenge_id, "register").await?;
    let reg: PasskeyRegistration = restore(st.state)?;
    let cred: RegisterPublicKeyCredential = parse(b.credential)?;
    let pk = s.webauthn.finish_passkey_registration(&cred, &reg)?;
    let user_id = st.user_id.ok_or_else(|| ApiError::internal("register state without user"))?;
    let name = st.data["display_name"].as_str().unwrap_or("Hunter").to_owned();
    let pk_name = match b.passkey_name.as_deref() {
        Some(n) if !n.trim().is_empty() => clean_name(n, "Passkey name", 60)?,
        _ => device_name(sessions.client().user_agent.as_deref()),
    };

    let mut tx = s.db.begin().await?;
    sqlx::query("INSERT INTO users (id, display_name) VALUES ($1, $2)")
        .bind(user_id)
        .bind(&name)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO player (user_id) VALUES ($1)").bind(user_id).execute(&mut *tx).await?;
    crate::push::insert_default_reminders(&mut tx, user_id).await?;
    insert_passkey(&mut tx, user_id, &pk, &pk_name).await?;
    tx.commit().await?;

    let session = sessions.login(&user_id).await?;
    let me = account::load_me(&s.db, user_id).await?;
    Ok((session, Json(me)))
}

/// Start signing in.
///
/// Discoverable (username-less) passkey sign-in. Pass `conditional=true` for passkey autofill.
///
/// # Metadata
///
/// @tag auth
#[rovo]
pub async fn login_start(State(s): State<AppState>, Query(q): Query<LoginQuery>) -> ApiResult<Json<Ceremony>> {
    let (rcr, auth) = s.webauthn.start_discoverable_authentication()?;
    let mut options = serde_json::to_value(&rcr).map_err(ApiError::internal)?;
    if !q.conditional.unwrap_or(false)
        && let Some(o) = options.as_object_mut()
    {
        o.remove("mediation");
    }
    let challenge_id = save_state(&s.db, "login", &auth, None, json!({})).await?;
    Ok(Json(Ceremony { challenge_id, options }))
}

/// Finish signing in.
///
/// # Metadata
///
/// @tag auth
#[rovo]
pub async fn login_finish(
    State(s): State<AppState>,
    sessions: Sessions<PgStore>,
    Json(b): Json<CeremonyFinish>,
) -> ApiResult<(NewSession, Json<Me>)> {
    let st = take_state(&s.db, b.challenge_id, "login").await?;
    let auth: DiscoverableAuthentication = restore(st.state)?;
    let cred: PublicKeyCredential = parse(b.credential)?;
    let (user_id, cred_id) = s.webauthn.identify_discoverable_authentication(&cred)?;
    let (pk_id, mut pk) = verify_stored(&s, user_id, cred_id).await?;
    let res = s.webauthn.finish_discoverable_authentication(&cred, auth, &[DiscoverableKey::from(&pk)])?;
    pk.update_credential(&res);
    touch_passkey(&s.db, pk_id, &pk).await?;
    let session = sessions.login(&user_id).await?;
    let me = account::load_me(&s.db, user_id).await?;
    Ok((session, Json(me)))
}

/// Start a step-up.
///
/// Re-verify with one of your passkeys before a sensitive action (`401 step_up_required`).
///
/// # Metadata
///
/// @tag auth
#[rovo]
pub async fn step_up_start(State(s): State<AppState>, sessions: Sessions<PgStore>) -> ApiResult<Json<Ceremony>> {
    let user_id = session_subject(&sessions).await?;
    let passkeys = user_passkeys(&s.db, user_id).await?;
    let (rcr, auth) = s.webauthn.start_passkey_authentication(&passkeys)?;
    let options = serde_json::to_value(&rcr).map_err(ApiError::internal)?;
    let challenge_id = save_state(&s.db, "step_up", &auth, Some(user_id), json!({})).await?;
    Ok(Json(Ceremony { challenge_id, options }))
}

/// Finish a step-up.
///
/// Rotates the session cookie and marks the session as recently authenticated.
///
/// # Metadata
///
/// @tag auth
#[rovo]
pub async fn step_up_finish(
    State(s): State<AppState>,
    sessions: Sessions<PgStore>,
    Json(b): Json<CeremonyFinish>,
) -> ApiResult<(session_guard::IssuedToken, StatusCode)> {
    let st = take_state(&s.db, b.challenge_id, "step_up").await?;
    let user_id = st.user_id.ok_or_else(|| ApiError::internal("step-up state without user"))?;
    if session_subject(&sessions).await? != user_id {
        return Err(ApiError::unauthorized("subject_mismatch", "Signed in as someone else."));
    }
    let auth: PasskeyAuthentication = restore(st.state)?;
    let cred: PublicKeyCredential = parse(b.credential)?;
    let res = s.webauthn.finish_passkey_authentication(&cred, &auth)?;
    let (pk_id, mut pk) = verify_stored(&s, user_id, res.cred_id()).await?;
    pk.update_credential(&res);
    touch_passkey(&s.db, pk_id, &pk).await?;
    let token = sessions
        .complete_step_up(&user_id)
        .await
        .map_err(|e| ApiError::unauthorized("step_up_failed", e.to_string()))?;
    Ok((token, StatusCode::NO_CONTENT))
}

/// The subject of the request's session, which may be waiting for step-up.
async fn session_subject(sessions: &Sessions<PgStore>) -> ApiResult<Uuid> {
    let token = sessions.token().ok_or_else(|| ApiError::unauthorized("not_authenticated", "Not signed in."))?;
    let info = sessions
        .guard()
        .peek(token)
        .await?
        .ok_or_else(|| ApiError::unauthorized("not_authenticated", "Not signed in."))?;
    Ok(info.subject)
}

/// Sign out.
///
/// # Metadata
///
/// @tag auth
#[rovo]
pub async fn logout(State(_s): State<AppState>, sessions: Sessions<PgStore>) -> ApiResult<(LoggedOut, StatusCode)> {
    Ok((sessions.logout().await?, StatusCode::NO_CONTENT))
}

// ---------------------------------------------------------------------------------------------
// Passkeys
// ---------------------------------------------------------------------------------------------

type PasskeyRow = (Uuid, String, OffsetDateTime, Option<OffsetDateTime>, bool);

fn passkey_info((id, name, created_at, last_used_at, backed_up): PasskeyRow) -> PasskeyInfo {
    PasskeyInfo { id, name, created_at: fmt_ts(created_at), last_used_at: fmt_opt_ts(last_used_at), backed_up }
}

/// List your passkeys.
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn list_passkeys(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Vec<PasskeyInfo>>> {
    let rows: Vec<PasskeyRow> = sqlx::query_as(
        "SELECT id, name, created_at, last_used_at, backed_up FROM passkeys WHERE user_id = $1 ORDER BY created_at",
    )
    .bind(auth.subject)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows.into_iter().map(passkey_info).collect()))
}

/// Rename a passkey.
///
/// # Path Parameters
///
/// id: Passkey id
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn rename_passkey(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(id): Path<Uuid>,
    Json(b): Json<RenamePasskey>,
) -> ApiResult<Json<PasskeyInfo>> {
    let name = clean_name(&b.name, "Passkey name", 60)?;
    let row: Option<PasskeyRow> = sqlx::query_as(
        "UPDATE passkeys SET name = $3 WHERE id = $1 AND user_id = $2 RETURNING id, name, created_at, last_used_at, backed_up",
    )
    .bind(id)
    .bind(auth.subject)
    .bind(name)
    .fetch_optional(&s.db)
    .await?;
    row.map(|r| Json(passkey_info(r))).ok_or_else(|| ApiError::not_found("not_found", "Passkey not found."))
}

/// Remove a passkey.
///
/// Needs a recent sign-in. The last passkey cannot be removed.
///
/// # Path Parameters
///
/// id: Passkey id
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn delete_passkey(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = s.db.begin().await?;
    let ids: Vec<(Uuid,)> = sqlx::query_as("SELECT id FROM passkeys WHERE user_id = $1 FOR UPDATE")
        .bind(auth.subject)
        .fetch_all(&mut *tx)
        .await?;
    if !ids.iter().any(|(i,)| *i == id) {
        return Err(ApiError::not_found("not_found", "Passkey not found."));
    }
    if ids.len() <= 1 {
        return Err(ApiError::conflict("last_passkey", "You can't remove your only passkey."));
    }
    sqlx::query("DELETE FROM passkeys WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Start adding a passkey on this device.
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn add_passkey_start(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Ceremony>> {
    Ok(Json(start_add(&s, auth.subject, "add", json!({})).await?))
}

/// Finish adding a passkey on this device.
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn add_passkey_finish(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    sessions: Sessions<PgStore>,
    Json(b): Json<RegisterFinish>,
) -> ApiResult<Json<PasskeyInfo>> {
    let st = take_state(&s.db, b.challenge_id, "add").await?;
    if st.user_id != Some(auth.subject) {
        return Err(ApiError::bad_request("ceremony_expired", "The request expired. Try again."));
    }
    let reg: PasskeyRegistration = restore(st.state)?;
    let cred: RegisterPublicKeyCredential = parse(b.credential)?;
    let pk = s.webauthn.finish_passkey_registration(&cred, &reg)?;
    let pk_name = match b.passkey_name.as_deref() {
        Some(n) if !n.trim().is_empty() => clean_name(n, "Passkey name", 60)?,
        _ => device_name(sessions.client().user_agent.as_deref()),
    };
    let mut conn = s.db.acquire().await?;
    Ok(Json(insert_passkey(&mut conn, auth.subject, &pk, &pk_name).await?))
}

// ---------------------------------------------------------------------------------------------
// Device links: add a passkey on another device by scanning a QR code
// ---------------------------------------------------------------------------------------------

fn code_hash(code: &str) -> Vec<u8> {
    Sha256::digest(code.as_bytes()).to_vec()
}

/// Create a device link.
///
/// A single-use link, valid for 10 minutes, that lets another device add a passkey to this
/// account. Needs a recent sign-in.
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn create_device_link(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<DeviceLink>> {
    let code = b64url(&random_bytes::<18>());
    let expires_at = now() + DEVICE_LINK_TTL;
    // One live link per user.
    sqlx::query("DELETE FROM device_links WHERE user_id = $1 AND used_at IS NULL")
        .bind(auth.subject)
        .execute(&s.db)
        .await?;
    sqlx::query("INSERT INTO device_links (code_hash, user_id, expires_at) VALUES ($1, $2, $3)")
        .bind(code_hash(&code))
        .bind(auth.subject)
        .bind(expires_at)
        .execute(&s.db)
        .await?;
    Ok(Json(DeviceLink {
        url: format!("{}/link/{code}", s.config.public_origin()),
        code,
        expires_at: fmt_ts(expires_at),
    }))
}

async fn live_link(db: &PgPool, code: &str) -> ApiResult<(Uuid, String, OffsetDateTime)> {
    let row: Option<(Uuid, String, OffsetDateTime)> = sqlx::query_as(
        "SELECT l.user_id, u.display_name, l.expires_at FROM device_links l JOIN users u ON u.id = l.user_id
         WHERE l.code_hash = $1 AND l.used_at IS NULL AND l.expires_at > now()",
    )
    .bind(code_hash(code))
    .fetch_optional(db)
    .await?;
    row.ok_or_else(|| ApiError::not_found("link_invalid", "This link has expired or was already used."))
}

/// Look up a device link.
///
/// # Path Parameters
///
/// code: The code from the link
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn device_link_info(State(s): State<AppState>, Path(code): Path<String>) -> ApiResult<Json<DeviceLinkInfo>> {
    let (_, display_name, expires_at) = live_link(&s.db, &code).await?;
    Ok(Json(DeviceLinkInfo { display_name, expires_at: fmt_ts(expires_at) }))
}

/// Start adding a passkey through a device link.
///
/// # Path Parameters
///
/// code: The code from the link
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn device_link_start(State(s): State<AppState>, Path(code): Path<String>) -> ApiResult<Json<Ceremony>> {
    let (user_id, _, _) = live_link(&s.db, &code).await?;
    Ok(Json(start_add(&s, user_id, "device_link", json!({ "code_hash": hex::encode(code_hash(&code)) })).await?))
}

/// Finish adding a passkey through a device link.
///
/// Uses up the link and signs this device in.
///
/// # Path Parameters
///
/// code: The code from the link
///
/// # Metadata
///
/// @tag passkeys
#[rovo]
pub async fn device_link_finish(
    State(s): State<AppState>,
    sessions: Sessions<PgStore>,
    Path(code): Path<String>,
    Json(b): Json<RegisterFinish>,
) -> ApiResult<(NewSession, Json<Me>)> {
    let hash = code_hash(&code);
    let st = take_state(&s.db, b.challenge_id, "device_link").await?;
    if st.data["code_hash"].as_str() != Some(hex::encode(&hash).as_str()) {
        return Err(ApiError::bad_request("ceremony_expired", "The request expired. Try again."));
    }
    let reg: PasskeyRegistration = restore(st.state)?;
    let cred: RegisterPublicKeyCredential = parse(b.credential)?;
    let pk = s.webauthn.finish_passkey_registration(&cred, &reg)?;
    let pk_name = match b.passkey_name.as_deref() {
        Some(n) if !n.trim().is_empty() => clean_name(n, "Passkey name", 60)?,
        _ => device_name(sessions.client().user_agent.as_deref()),
    };

    let mut tx = s.db.begin().await?;
    let used: Option<(Uuid,)> = sqlx::query_as(
        "UPDATE device_links SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id",
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await?;
    let user_id = match used {
        Some((u,)) if Some(u) == st.user_id => u,
        _ => return Err(ApiError::not_found("link_invalid", "This link has expired or was already used.")),
    };
    insert_passkey(&mut tx, user_id, &pk, &pk_name).await?;
    tx.commit().await?;

    let session = sessions.login(&user_id).await?;
    let me = account::load_me(&s.db, user_id).await?;
    Ok((session, Json(me)))
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

/// List your signed-in devices.
///
/// # Metadata
///
/// @tag sessions
#[rovo]
pub async fn list_sessions(State(s): State<AppState>, auth: AuthSession<Uuid>) -> ApiResult<Json<Vec<SessionItem>>> {
    let mut list: Vec<SessionItem> = s
        .guard
        .list_sessions(&auth.subject)
        .await?
        .into_iter()
        .map(|i| SessionItem {
            id: i.session_id,
            current: i.session_id == auth.session_id,
            browser: i.browser,
            os: i.os,
            created_at: fmt_ts(i.created_at),
            last_seen_at: fmt_ts(i.last_seen_at),
        })
        .collect();
    list.sort_by(|a, b| b.current.cmp(&a.current).then(b.last_seen_at.cmp(&a.last_seen_at)));
    Ok(Json(list))
}

/// Sign out a device.
///
/// Needs a recent sign-in.
///
/// # Path Parameters
///
/// id: Session id
///
/// # Metadata
///
/// @tag sessions
#[rovo]
pub async fn revoke_session(
    State(s): State<AppState>,
    auth: AuthSession<Uuid>,
    sessions: Sessions<PgStore>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    if s.guard.revoke_session(&auth.subject, id, sessions.client()).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("not_found", "Session not found."))
    }
}
