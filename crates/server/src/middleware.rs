//! CSRF origin check and per-IP rate limiting for the unauthenticated ceremony endpoints.

use std::{
    net::{IpAddr, SocketAddr},
    num::NonZeroU32,
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::{ConnectInfo, Request, State},
    http::{HeaderName, Method, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use governor::{DefaultKeyedRateLimiter, Quota, RateLimiter};
use rovo::prelude::StatusCode;

use crate::{config::Config, error::ApiError};

/// Rejects state-changing requests whose `Origin` (or `Referer`) is not one of ours.
pub async fn origin_check(State(config): State<Arc<Config>>, req: Request, next: Next) -> Response {
    if matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        return next.run(req).await;
    }
    let headers = req.headers();
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).map(str::to_owned).or_else(|| {
        headers
            .get(header::REFERER)
            .and_then(|v| v.to_str().ok())
            .and_then(|r| url::Url::parse(r).ok())
            .map(|u| u.origin().ascii_serialization())
    });
    match origin {
        Some(o) if config.origin_allowed(&o) => next.run(req).await,
        _ => ApiError::new(StatusCode::FORBIDDEN, "bad_origin", "Request origin not allowed.").into_response(),
    }
}

#[derive(Clone)]
pub struct Limiter {
    inner: Arc<DefaultKeyedRateLimiter<IpAddr>>,
    /// The proxy header holding the client IP; `None` uses the socket address.
    ip_header: Option<HeaderName>,
}

impl Limiter {
    /// `burst` requests at once, refilling `per_minute` each minute.
    pub fn new(burst: u32, per_minute: u32, ip_header: Option<HeaderName>) -> Self {
        let quota = Quota::with_period(Duration::from_secs(60) / per_minute.max(1))
            .expect("non-zero period")
            .allow_burst(NonZeroU32::new(burst.max(1)).expect("non-zero"));
        let inner = Arc::new(RateLimiter::keyed(quota));
        let weak = Arc::downgrade(&inner);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(300));
            loop {
                tick.tick().await;
                let Some(l) = weak.upgrade() else { break };
                l.retain_recent();
            }
        });
        Self { inner, ip_header }
    }

    fn client_ip(&self, req: &Request) -> Option<IpAddr> {
        if let Some(name) = &self.ip_header
            && let Some(ip) = req
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(',').next())
                .and_then(|v| v.trim().parse().ok())
        {
            return Some(ip);
        }
        req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip())
    }
}

pub async fn rate_limit(State(limiter): State<Limiter>, req: Request, next: Next) -> Response {
    let Some(ip) = limiter.client_ip(&req) else { return next.run(req).await };
    match limiter.inner.check_key(&ip) {
        Ok(()) => next.run(req).await,
        Err(_) => ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "Too many attempts. Wait a minute and try again.",
        )
        .into_response(),
    }
}
