mod account;
mod auth;
mod config;
mod engine;
mod error;
mod extras;
mod leaderboard;
mod middleware;
mod profile;
mod progression;
mod push;
mod quests;
mod spa;
mod state;
mod stats;
mod util;

use std::{net::SocketAddr, sync::Arc, time::Duration};

use anyhow::Context;
use axum::{Json as AxumJson, middleware::from_fn_with_state, routing::get as axum_get};
use rovo::{aide::openapi::OpenApi, prelude::*};
use session_guard::{CookieConfig, Guard, GuardConfig, PgStore};
use sqlx::postgres::PgPoolOptions;
use tower_http::{compression::CompressionLayer, trace::TraceLayer};
use tracing_subscriber::EnvFilter;
use webauthn_rs::WebauthnBuilder;

use crate::{config::Config, middleware::Limiter, push::Push, state::AppState};

const RECENT_AUTH: Duration = Duration::from_secs(300);

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn")))
        .init();

    let config = Arc::new(Config::from_env()?);
    let db =
        PgPoolOptions::new().max_connections(16).connect(&config.database_url).await.context("connect to Postgres")?;
    sqlx::migrate!("./migrations").run(&db).await.context("migrations")?;

    let cookie = if config.cookie_secure {
        CookieConfig::named("__Host-dq_sid")
    } else {
        CookieConfig::named("dq_sid").secure(false)
    };
    let mut guard_config = GuardConfig::builder().cookie(cookie).session_lifetime(Duration::from_secs(90 * 24 * 3600));
    if config.trust_proxy {
        guard_config = guard_config.trusted_proxies(["0.0.0.0/0", "::/0"]).context("trusted proxies")?;
    }
    let guard: Guard<PgStore> = Guard::builder(PgStore::migrated(db.clone()).await?, guard_config.build()?).build();
    let _purge = guard.spawn_purge(Duration::from_secs(600));

    let mut wa =
        WebauthnBuilder::new(&config.rp_id, &config.origins[0]).context("WebAuthn config")?.rp_name("Daily Quest");
    for o in &config.origins[1..] {
        wa = wa.append_allowed_origin(o);
    }
    let webauthn = Arc::new(wa.build().context("WebAuthn config")?);

    let push = Arc::new(Push::init(&db, &config).await?);
    push::spawn_scheduler(db.clone(), push.clone());

    let ip_header = config.trust_proxy.then(|| config.client_ip_header.clone());
    let state = AppState { db, guard: guard.clone(), webauthn, config: config.clone(), push };

    let mut api = OpenApi::default();
    api.info.title = "Daily Quest API".into();
    api.info.version = env!("CARGO_PKG_VERSION").into();

    // Unauthenticated ceremonies, rate limited per IP.
    let ceremonies = Router::<AppState>::new()
        .route("/auth/register/start", post(auth::register_start))
        .route("/auth/register/finish", post(auth::register_finish))
        .route("/auth/login/start", post(auth::login_start))
        .route("/auth/login/finish", post(auth::login_finish))
        .route("/device-links/{code}", get(auth::device_link_info))
        .route("/device-links/{code}/start", post(auth::device_link_start))
        .route("/device-links/{code}/finish", post(auth::device_link_finish))
        .finish_api(&mut api)
        .layer(from_fn_with_state(Limiter::new(20, 30, ip_header.clone()), middleware::rate_limit));

    // Public profiles: unauthenticated reads, rate limited per IP.
    let shared = Router::<AppState>::new()
        .route("/public/profiles/{slug}", get(profile::public_profile))
        .finish_api(&mut api)
        .layer(from_fn_with_state(Limiter::new(30, 60, ip_header), middleware::rate_limit));

    let public = Router::<AppState>::new()
        .route("/auth/logout", post(auth::logout))
        .route("/push/vapid-key", get(push::vapid_key))
        .finish_api(&mut api);

    let sensitive = Router::<AppState>::new()
        .route("/passkeys/{id}", delete(auth::delete_passkey))
        .route("/device-links", post(auth::create_device_link))
        .route("/sessions/{id}", delete(auth::revoke_session))
        .route("/account/export", get(account::export))
        .route("/account", delete(account::delete_account))
        .finish_api(&mut api)
        .layer(guard.layer().require_recent_auth(RECENT_AUTH));

    let protected = Router::<AppState>::new()
        .route("/auth/step-up/start", post(auth::step_up_start))
        .route("/auth/step-up/finish", post(auth::step_up_finish))
        .route("/me", get(account::me))
        .route("/onboarding", post(account::onboarding))
        .route("/settings", get(account::get_settings).put(account::put_settings))
        .route("/passkeys", get(auth::list_passkeys))
        .route("/passkeys/{id}", patch(auth::rename_passkey))
        .route("/passkeys/add/start", post(auth::add_passkey_start))
        .route("/passkeys/add/finish", post(auth::add_passkey_finish))
        .route("/sessions", get(auth::list_sessions))
        .route("/quests/today", get(quests::get_today))
        .route("/quests/today/rest", post(quests::rest))
        .route("/quests/today/reroll", post(quests::reroll))
        .route("/quests/today/ultra", post(quests::ultra))
        .route("/quests/today/extras/{slug}/double", put(quests::double_down))
        .route("/quests/{date}", get(quests::by_date))
        .route("/quests/{date}/feedback", put(quests::put_feedback))
        .route("/quests", get(quests::calendar))
        .route("/logs/{id}", put(quests::put_log).delete(quests::delete_log))
        .route("/events/{id}/seen", post(quests::event_seen))
        .route("/extras", get(extras::list))
        .route("/extras/history", get(extras::history))
        .route("/extras/double-downs", put(extras::put_double_downs))
        .route("/extras/{slug}", put(extras::put))
        .route("/extras/groups/{category}", put(extras::put_group))
        .route("/profile/share", get(profile::get_share).put(profile::put_share))
        .route("/profile/share/rotate", post(profile::rotate_share))
        .route("/profile/leaderboard", get(leaderboard::get_visibility).put(leaderboard::put_visibility))
        .route("/leaderboard", get(leaderboard::get_leaderboard))
        .route("/progression", get(progression::get_progression))
        .route("/progression/{objective}", put(progression::put_tier))
        .route("/progression/{objective}/suggestion", post(progression::answer_suggestion))
        .route("/assessments", post(progression::post_assessment))
        .route("/objectives/{objective}/disabled", put(progression::put_disabled))
        .route("/pauses", get(progression::list_pauses).post(progression::create_pause))
        .route("/pauses/{id}", delete(progression::delete_pause))
        .route("/stats/history", get(stats::history))
        .route("/stats/records", get(stats::records))
        .route("/stats/totals", get(stats::totals))
        .route("/player", get(stats::get_player))
        .route("/reminders", get(push::get_reminders).put(push::put_reminders))
        .route("/push/subscriptions", post(push::subscribe))
        .route("/push/unsubscribe", post(push::unsubscribe))
        .route("/push/test", post(push::test_push))
        .finish_api(&mut api)
        .layer(guard.layer());

    session_guard::aide::register(&mut api, &guard);
    let api = Arc::new(api);

    let api_routes = axum::Router::new()
        .merge(ceremonies)
        .merge(shared)
        .merge(public)
        .merge(sensitive)
        .merge(protected)
        .layer(from_fn_with_state(config.clone(), middleware::origin_check))
        .with_state(state);

    let app = axum::Router::new()
        .nest("/api", api_routes)
        .route(
            "/api/openapi.json",
            axum_get(move || {
                let api = api.clone();
                async move { AxumJson((*api).clone()) }
            }),
        )
        .route("/api/docs", axum_get(|| async { axum::response::Html(SCALAR) }))
        .route("/healthz", axum_get(|| async { "ok" }))
        .fallback(spa::fallback)
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http());

    let listener =
        tokio::net::TcpListener::bind(config.listen).await.with_context(|| format!("bind {}", config.listen))?;
    tracing::info!("Daily Quest listening on http://{} (public origin {})", config.listen, config.public_origin());
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

const SCALAR: &str = r#"<!doctype html>
<html><head><title>Daily Quest API</title><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><script id="api-reference" data-url="/api/openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script></body></html>"#;
