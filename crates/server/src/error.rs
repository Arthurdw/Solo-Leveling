use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use rovo::aide::OperationOutput;
use rovo::schemars::JsonSchema;
use serde::Serialize;

/// Body of every non-2xx response.
#[derive(Debug, Serialize, JsonSchema)]
pub struct ErrorBody {
    /// Machine-readable code, e.g. `not_found`, `step_up_required`.
    pub error: String,
    /// Human-readable explanation.
    pub message: String,
}

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into() }
    }
    pub fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code, message)
    }
    pub fn not_found(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, code, message)
    }
    pub fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, code, message)
    }
    pub fn unauthorized(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, code, message)
    }
    pub fn internal(e: impl std::fmt::Display) -> Self {
        tracing::error!(error = %e, "internal error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "Something went wrong.")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(ErrorBody { error: self.code.to_owned(), message: self.message })).into_response()
    }
}

impl OperationOutput for ApiError {
    type Inner = ErrorBody;
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        Self::internal(e)
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        Self::internal(format!("{e:#}"))
    }
}

impl From<session_guard::GuardError> for ApiError {
    fn from(e: session_guard::GuardError) -> Self {
        Self::internal(e)
    }
}

impl From<webauthn_rs::prelude::WebauthnError> for ApiError {
    fn from(e: webauthn_rs::prelude::WebauthnError) -> Self {
        tracing::info!(error = %e, "webauthn ceremony failed");
        Self::bad_request("webauthn_failed", "The passkey could not be verified.")
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(e: serde_json::Error) -> Self {
        Self::bad_request("invalid_credential", format!("Malformed credential: {e}"))
    }
}
