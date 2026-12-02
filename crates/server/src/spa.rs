//! Serves the built PWA (`apps/web/dist`) embedded in the binary.

use axum::{
    body::Body,
    http::{HeaderValue, Uri, header},
    response::{IntoResponse, Response},
};
use rovo::prelude::StatusCode;
use rust_embed::RustEmbed;

use crate::error::ApiError;

#[derive(RustEmbed)]
#[folder = "../../apps/web/dist"]
#[allow_missing = true]
struct Assets;

fn file(path: &str) -> Option<Response> {
    let f = Assets::get(path)?;
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        // index.html, sw.js, manifest: always revalidate so updates roll out.
        "no-cache"
    };
    let mut res = Response::new(Body::from(f.data.into_owned()));
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    if path == "sw.js" {
        h.insert("service-worker-allowed", HeaderValue::from_static("/"));
    }
    Some(res)
}

pub async fn fallback(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path == "api" || path.starts_with("api/") {
        return ApiError::not_found("not_found", "No such endpoint.").into_response();
    }
    if let Some(r) = file(path) {
        return r;
    }
    // Missing hashed asset: a real 404, not the app shell.
    if path.starts_with("assets/") || path.rsplit('/').next().is_some_and(|last| last.contains('.')) {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }
    file("index.html").unwrap_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "Frontend not built. Run `pnpm --filter web build`, or use the Vite dev server.",
        )
            .into_response()
    })
}
