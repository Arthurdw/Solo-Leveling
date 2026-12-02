use std::net::SocketAddr;

use anyhow::{Context, Result, bail};
use axum::http::HeaderName;
use url::Url;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub listen: SocketAddr,
    /// WebAuthn relying party id (the bare domain, `localhost` in dev).
    pub rp_id: String,
    /// Allowed origins. The first one is the public origin used in links.
    pub origins: Vec<Url>,
    /// `Secure` session cookie. Only off for plain-HTTP setups that are not `localhost`.
    pub cookie_secure: bool,
    /// Base64url raw P-256 private key; generated and stored in the DB when unset.
    pub vapid_private_key: Option<String>,
    /// VAPID `sub` claim (a `mailto:` or `https:` URL).
    pub vapid_subject: String,
    /// Take the client IP from a proxy header (behind a reverse proxy).
    pub trust_proxy: bool,
    /// The header that carries the client IP when `trust_proxy` is on. Its first entry is used.
    pub client_ip_header: HeaderName,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        let database_url = var("DATABASE_URL").unwrap_or_else(|| "postgres://dq:dq@127.0.0.1:5442/dq".into());
        let port: u16 = var("PORT").map(|p| p.parse()).transpose().context("PORT")?.unwrap_or(3000);
        let host = var("HOST").unwrap_or_else(|| "0.0.0.0".into());
        let listen: SocketAddr = format!("{host}:{port}").parse().context("HOST/PORT")?;
        let origins: Vec<Url> = var("RP_ORIGIN")
            .unwrap_or_else(|| "http://localhost:5173,http://localhost:3000".into())
            .split(',')
            .map(|s| Url::parse(s.trim()).with_context(|| format!("RP_ORIGIN entry {s:?}")))
            .collect::<Result<_>>()?;
        if origins.is_empty() {
            bail!("RP_ORIGIN needs at least one origin");
        }
        let rp_id = var("RP_ID").or_else(|| origins[0].host_str().map(str::to_owned)).context("RP_ID")?;
        let cookie_secure = var("COOKIE_SECURE").is_none_or(|v| v != "0" && v != "false");
        let vapid_subject = var("VAPID_SUBJECT").unwrap_or_else(|| {
            let o = origins[0].origin().ascii_serialization();
            if o.starts_with("https://") { o } else { "https://daily-quest.invalid".into() }
        });
        let client_ip_header = var("CLIENT_IP_HEADER")
            .as_deref()
            .unwrap_or("x-forwarded-for")
            .trim()
            .parse::<HeaderName>()
            .context("CLIENT_IP_HEADER")?;
        Ok(Self {
            database_url,
            listen,
            rp_id,
            origins,
            cookie_secure,
            vapid_private_key: var("VAPID_PRIVATE_KEY"),
            vapid_subject,
            trust_proxy: var("TRUST_PROXY").is_some_and(|v| v == "1" || v == "true"),
            client_ip_header,
        })
    }

    pub fn public_origin(&self) -> String {
        self.origins[0].origin().ascii_serialization()
    }

    pub fn origin_allowed(&self, origin: &str) -> bool {
        self.origins.iter().any(|o| o.origin().ascii_serialization() == origin)
    }
}
