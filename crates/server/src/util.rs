//! Conversions between sqlx's `time` types and the domain's `jiff` types, plus small helpers.

use base64::Engine;
use jiff::{Timestamp, civil};
use time::{Date, OffsetDateTime};

use crate::error::{ApiError, ApiResult};

pub fn jts(t: OffsetDateTime) -> Timestamp {
    Timestamp::from_nanosecond(t.unix_timestamp_nanos()).expect("timestamp in range")
}

pub fn ots(t: Timestamp) -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp_nanos(t.as_nanosecond()).expect("timestamp in range")
}

pub fn jdate(d: Date) -> civil::Date {
    civil::date(d.year() as i16, d.month() as i8, d.day() as i8)
}

pub fn tdate(d: civil::Date) -> Date {
    Date::from_calendar_date(i32::from(d.year()), time::Month::try_from(d.month() as u8).expect("month"), d.day() as u8)
        .expect("date in range")
}

/// RFC 3339, UTC.
pub fn fmt_ts(t: OffsetDateTime) -> String {
    jts(t).to_string()
}

pub fn fmt_opt_ts(t: Option<OffsetDateTime>) -> Option<String> {
    t.map(fmt_ts)
}

pub fn fmt_date(d: Date) -> String {
    jdate(d).to_string()
}

pub fn parse_date(s: &str) -> ApiResult<Date> {
    s.parse::<civil::Date>()
        .map(tdate)
        .map_err(|_| ApiError::bad_request("invalid_date", format!("{s:?} is not a YYYY-MM-DD date")))
}

pub fn parse_ts(s: &str) -> ApiResult<OffsetDateTime> {
    s.parse::<Timestamp>()
        .map(ots)
        .map_err(|_| ApiError::bad_request("invalid_timestamp", format!("{s:?} is not an RFC 3339 timestamp")))
}

pub fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

pub fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    rand::fill(&mut b);
    b
}

/// Trims and checks a user-supplied name.
pub fn clean_name(s: &str, field: &'static str, max: usize) -> ApiResult<String> {
    let s = s.trim();
    if s.is_empty() || s.chars().count() > max {
        return Err(ApiError::bad_request("invalid_name", format!("{field} must be 1 to {max} characters")));
    }
    Ok(s.to_owned())
}
