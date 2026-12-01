use std::sync::Arc;

use axum::extract::FromRef;
use session_guard::{Guard, PgStore};
use sqlx::PgPool;
use webauthn_rs::Webauthn;

use crate::{config::Config, push::Push};

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub guard: Guard<PgStore>,
    pub webauthn: Arc<Webauthn>,
    pub config: Arc<Config>,
    pub push: Arc<Push>,
}

impl FromRef<AppState> for Guard<PgStore> {
    fn from_ref(s: &AppState) -> Self {
        s.guard.clone()
    }
}
