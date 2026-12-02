//! The quest-day engine: creates quest days, finalizes them, awards XP, streaks, ranks,
//! promotions and achievements. Everything for one user runs under an advisory lock.

use std::collections::HashMap;

use domain::{
    Objective,
    achievements::{self, Facts},
    challenge::{self, Equipment},
    day, extras,
    metrics::{self, TimedSet},
    objective::{ultra_sets, ultra_target},
    player::{self, CompletedDay, DayXpInput, PenaltyMode, Rank},
    progression::{self, DayRecord, Decision, Feedback},
};
use jiff::ToSpan;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, PgPool};
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::{
    error::ApiResult,
    util::{fmt_date, jdate, jts, ots, tdate},
};

/// Days created at most when filling a gap in quest days.
const MAX_GAP_DAYS: i64 = 60;
const HARDCORE_XP_LOSS: i64 = 150;

/// One objective's frozen prescription for a quest day (stored in `quest_days.prescription`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayObjective {
    pub objective: Objective,
    pub tier: usize,
    pub value: u32,
    pub target: u32,
    pub sets: Vec<u32>,
    pub active: bool,
    pub locked_until_day: Option<i16>,
    pub disabled: bool,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct DayRow {
    pub date: Date,
    pub status: String,
    pub starts_at: OffsetDateTime,
    pub ends_at: OffsetDateTime,
    pub finalize_after: OffsetDateTime,
    pub awakening_day: Option<i16>,
    pub prescription: Value,
    pub challenge_slug: Option<String>,
    pub challenge_target: Option<i32>,
    pub rerolls_used: i32,
    pub penalty_slug: Option<String>,
    pub penalty_target: Option<i32>,
    pub feedback: Option<String>,
    pub xp_awarded: i32,
    pub finalized_at: Option<OffsetDateTime>,
    pub extras: Value,
    pub ultra: bool,
    pub ultra_complete: bool,
}

pub const DAY_COLUMNS: &str = "date, status, starts_at, ends_at, finalize_after, awakening_day, prescription, \
     challenge_slug, challenge_target, rerolls_used, penalty_slug, penalty_target, feedback, xp_awarded, finalized_at, \
     extras, ultra, ultra_complete";

/// An extra scheduled for a quest day (stored in `quest_days.extras`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DayExtra {
    pub slug: String,
    /// Hold for the day in seconds, before any double down.
    pub target: u32,
    /// Offered as today's double down.
    #[serde(default)]
    pub offer: bool,
    /// The double down was taken: twice the hold for triple XP.
    #[serde(default)]
    pub doubled: bool,
}

impl DayExtra {
    /// The hold to reach: doubled when the double down was taken.
    pub fn goal(&self) -> u32 {
        if self.doubled { self.target.saturating_mul(2) } else { self.target }
    }

    /// XP this extra pays with `done` seconds held. A taken double down still pays the normal
    /// XP when only the base hold was reached.
    pub fn xp(&self, done: u32) -> u32 {
        if self.doubled && done >= self.goal() {
            extras::double_xp_for(self.target)
        } else if done >= self.target {
            extras::xp_for(self.target)
        } else {
            0
        }
    }
}

/// Weekday of `date`, Monday = 0.
pub fn weekday(date: Date) -> u8 {
    jdate(date).weekday().to_monday_zero_offset() as u8
}

/// The Monday of `date`'s week.
pub fn week_start(date: Date) -> Date {
    date - time::Duration::days(i64::from(weekday(date)))
}

impl DayRow {
    /// The objectives with their normal (base) targets, which decide whether the day is complete.
    pub fn objectives(&self) -> Vec<DayObjective> {
        serde_json::from_value(self.prescription.clone()).unwrap_or_default()
    }

    /// The target and sets in force: doubled while the ultra quest is on.
    pub fn effective(&self, o: &DayObjective) -> (u32, Vec<u32>) {
        if self.ultra { (ultra_target(o.target), ultra_sets(&o.sets)) } else { (o.target, o.sets.clone()) }
    }

    pub fn day_extras(&self) -> Vec<DayExtra> {
        serde_json::from_value(self.extras.clone()).unwrap_or_default()
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct UserCtx {
    pub id: Uuid,
    pub timezone: String,
    pub reset_hour: i16,
    pub penalty_mode: String,
    pub equipment: Vec<String>,
    pub awakening_start: Option<Date>,
    pub onboarded_at: Option<OffsetDateTime>,
    pub break_checked_at: Option<OffsetDateTime>,
}

impl UserCtx {
    pub fn tz(&self) -> jiff::tz::TimeZone {
        day::parse_tz(&self.timezone)
    }
    pub fn rh(&self) -> i8 {
        self.reset_hour as i8
    }
    pub fn equipment(&self) -> Vec<Equipment> {
        self.equipment.iter().filter_map(|e| Equipment::parse(e)).collect()
    }
    pub fn today(&self, now: OffsetDateTime) -> Date {
        tdate(day::quest_date(jts(now), &self.tz(), self.rh()))
    }
}

pub use domain::achievements::ACHIEVEMENTS;

pub async fn load_ctx(conn: &mut PgConnection, user_id: Uuid) -> ApiResult<UserCtx> {
    Ok(sqlx::query_as(
        "SELECT id, timezone, reset_hour, penalty_mode, equipment, awakening_start, onboarded_at, break_checked_at FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(conn)
    .await?)
}

pub async fn load_day(conn: &mut PgConnection, user_id: Uuid, date: Date) -> ApiResult<Option<DayRow>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {DAY_COLUMNS} FROM quest_days WHERE user_id = $1 AND date = $2"
    )))
    .bind(user_id)
    .bind(date)
    .fetch_optional(conn)
    .await?)
}

pub async fn event(conn: &mut PgConnection, user_id: Uuid, kind: &str, title: &str, body: &str) -> ApiResult<()> {
    sqlx::query("INSERT INTO system_events (id, user_id, kind, title, body) VALUES ($1, $2, $3, $4, $5)")
        .bind(Uuid::now_v7())
        .bind(user_id)
        .bind(kind)
        .bind(title)
        .bind(body)
        .execute(conn)
        .await?;
    Ok(())
}

/// Sum of logged amounts per (kind, target_ref) for one day.
pub async fn day_done(conn: &mut PgConnection, user_id: Uuid, date: Date) -> ApiResult<HashMap<(String, String), i64>> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT kind, target_ref, sum(amount)::bigint FROM log_entries
         WHERE user_id = $1 AND quest_date = $2 AND deleted_at IS NULL GROUP BY 1, 2",
    )
    .bind(user_id)
    .bind(date)
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(|(k, t, s)| ((k, t), s)).collect())
}

pub fn done_of(done: &HashMap<(String, String), i64>, kind: &str, target: &str) -> u32 {
    done.get(&(kind.to_owned(), target.to_owned())).copied().unwrap_or(0).clamp(0, i64::from(u32::MAX)) as u32
}

/// Whether a quest day's mandatory part is done: every active objective and the penalty.
pub fn day_complete(row: &DayRow, done: &HashMap<(String, String), i64>) -> bool {
    let objs = row.objectives();
    let active: Vec<&DayObjective> = objs.iter().filter(|o| o.active).collect();
    let objectives_ok =
        !active.is_empty() && active.iter().all(|o| done_of(done, "objective", o.objective.as_str()) >= o.target);
    let penalty_ok = match (&row.penalty_slug, row.penalty_target) {
        (Some(slug), Some(t)) => i64::from(done_of(done, "penalty", slug)) >= i64::from(t),
        _ => true,
    };
    objectives_ok && penalty_ok
}

/// Whether the ultra quest is on and every active objective reached its doubled target.
pub fn ultra_met(row: &DayRow, done: &HashMap<(String, String), i64>) -> bool {
    row.ultra
        && day_complete(row, done)
        && row
            .objectives()
            .iter()
            .filter(|o| o.active)
            .all(|o| done_of(done, "objective", o.objective.as_str()) >= row.effective(o).0)
}

/// Gives every catalog extra in an "all on" category a config row, switched on and spaced from
/// weekday `anchor`. Extras added to the catalog later so start switched on for those players.
pub async fn materialize_extra_groups(conn: &mut PgConnection, user_id: Uuid, anchor: u8) -> ApiResult<()> {
    let (slugs, cats): (Vec<&str>, Vec<&str>) = extras::CATALOG.iter().map(|e| (e.slug, e.category.as_str())).unzip();
    sqlx::query(
        "INSERT INTO user_extras (user_id, slug, enabled, anchor)
         SELECT $1, c.slug, true, $4
           FROM unnest($2::text[], $3::text[]) AS c(slug, category)
           JOIN user_extra_groups g ON g.user_id = $1 AND g.category = c.category AND g.all_on
         ON CONFLICT (user_id, slug) DO NOTHING",
    )
    .bind(user_id)
    .bind(&slugs)
    .bind(&cats)
    .bind(i16::from(anchor))
    .execute(conn)
    .await?;
    Ok(())
}

/// Sessions planned and held to target for one extra in the week starting `week`, from the
/// day snapshots. Paused days don't count.
async fn week_tally(conn: &mut PgConnection, user_id: Uuid, slug: &str, week: Date) -> ApiResult<(u32, u32)> {
    let (planned, done): (i64, i64) = sqlx::query_as(
        "SELECT count(*),
                count(*) FILTER (WHERE (SELECT coalesce(sum(amount), 0) FROM log_entries l
                    WHERE l.user_id = q.user_id AND l.quest_date = q.date AND l.kind = 'extra'
                      AND l.target_ref = e.slug AND l.deleted_at IS NULL) >= e.target)
         FROM quest_days q, jsonb_to_recordset(q.extras) AS e(slug text, target int)
         WHERE q.user_id = $1 AND q.date >= $2 AND q.date < $2 + 7 AND q.status <> 'paused' AND e.slug = $3",
    )
    .bind(user_id)
    .bind(week)
    .bind(slug)
    .fetch_one(conn)
    .await?;
    Ok((planned.max(0) as u32, done.max(0) as u32))
}

/// Once a week, before the week's first day is built: moves every enabled extra up or down
/// its build-up based on how its last planned week went (see [`extras::Progress::review`]).
pub async fn review_extras(conn: &mut PgConnection, user_id: Uuid, date: Date) -> ApiResult<()> {
    let week = week_start(date);
    let rows: Vec<(String, i16, i16, i16, i16, Option<Date>)> = sqlx::query_as(
        "SELECT slug, level, per_week, good_weeks, bad_weeks, week_of FROM user_extras
         WHERE user_id = $1 AND enabled AND (week_of IS NULL OR week_of < $2)",
    )
    .bind(user_id)
    .bind(week)
    .fetch_all(&mut *conn)
    .await?;
    for (slug, level, per_week, good, bad, week_of) in rows {
        let Some(e) = extras::by_slug(&slug) else { continue };
        let mut p = extras::Progress {
            level: level.max(0) as u16,
            per_week: per_week.clamp(1, 7) as u8,
            good_weeks: good.max(0) as u16,
            bad_weeks: bad.max(0) as u16,
        };
        if let Some(prev) = week_of {
            let (planned, done) = week_tally(conn, user_id, &slug, prev).await?;
            p = p.review(planned, done, extras::max_level(e.start_target));
        }
        sqlx::query(
            "UPDATE user_extras SET level = $3, per_week = $4, good_weeks = $5, bad_weeks = $6, week_of = $7
             WHERE user_id = $1 AND slug = $2",
        )
        .bind(user_id)
        .bind(&slug)
        .bind(p.level as i16)
        .bind(i16::from(p.per_week))
        .bind(p.good_weeks.min(i16::MAX as u16) as i16)
        .bind(p.bad_weeks.min(i16::MAX as u16) as i16)
        .bind(week)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// A switched-on extra's place in the build-up.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ExtraPlanRow {
    pub slug: String,
    pub priority: bool,
    pub level: i16,
    pub per_week: i16,
    pub anchor: i16,
}

/// The enabled extras in catalog order, each with the weekdays it is planned on this week.
pub async fn week_plan(
    conn: &mut PgConnection,
    user_id: Uuid,
) -> ApiResult<Vec<(&'static extras::Extra, ExtraPlanRow, Vec<u8>)>> {
    let rows: Vec<ExtraPlanRow> = sqlx::query_as(
        "SELECT slug, priority, level, per_week, anchor FROM user_extras WHERE user_id = $1 AND enabled",
    )
    .bind(user_id)
    .fetch_all(conn)
    .await?;
    let mut on: Vec<(&'static extras::Extra, ExtraPlanRow)> =
        rows.into_iter().filter_map(|r| Some((extras::by_slug(&r.slug)?, r))).collect();
    on.sort_by_key(|(e, _)| extras::CATALOG.iter().position(|c| c.slug == e.slug));
    let items: Vec<extras::PlanItem> = on
        .iter()
        .map(|(_, r)| extras::PlanItem {
            anchor: r.anchor.clamp(0, 6) as u8,
            per_week: r.per_week.clamp(1, 7) as u8,
            priority: r.priority,
        })
        .collect();
    let plan = extras::plan_week(&items);
    Ok(on.into_iter().zip(plan).map(|((e, r), days)| (e, r, days)).collect())
}

/// The extras due on `date`, from the System's plan for its week, with the day's double down
/// offer when the player has them on.
pub async fn build_extras(conn: &mut PgConnection, user_id: Uuid, date: Date) -> ApiResult<Vec<DayExtra>> {
    let wd = weekday(date);
    materialize_extra_groups(&mut *conn, user_id, wd).await?;
    review_extras(&mut *conn, user_id, date).await?;
    let mut due: Vec<DayExtra> = week_plan(&mut *conn, user_id)
        .await?
        .into_iter()
        .filter(|(_, _, days)| days.contains(&wd))
        .map(|(e, r, _)| DayExtra {
            slug: e.slug.to_owned(),
            target: extras::target_at(e.start_target, r.level.max(0) as u16),
            offer: false,
            doubled: false,
        })
        .collect();
    let (double_downs,): (bool,) =
        sqlx::query_as("SELECT extras_double_downs FROM users WHERE id = $1").bind(user_id).fetch_one(conn).await?;
    if double_downs && let Some(i) = extras::double_down_pick(user_id.as_bytes(), &fmt_date(date), due.len()) {
        due[i].offer = true;
    }
    Ok(due)
}

/// Re-reads the extras plan for a day that is still open. Extras that already have logged
/// time or a taken double down keep their snapshot, so earlier work is never taken away.
pub async fn refresh_extras(conn: &mut PgConnection, user_id: Uuid, date: Date) -> ApiResult<()> {
    let Some(row) = load_day(conn, user_id, date).await? else { return Ok(()) };
    if row.finalized_at.is_some() {
        return Ok(());
    }
    let done = day_done(conn, user_id, date).await?;
    let current = row.day_extras();
    let mut next = build_extras(conn, user_id, date).await?;
    // Started extras keep their snapshot (target included); the offer follows today's plan and
    // settings unless it was already taken.
    for kept in current.iter().filter(|e| e.doubled || done_of(&done, "extra", &e.slug) > 0) {
        let offer = next.iter().find(|e| e.slug == kept.slug).is_some_and(|e| e.offer);
        let kept = DayExtra { offer: offer || kept.doubled, ..kept.clone() };
        match next.iter_mut().find(|e| e.slug == kept.slug) {
            Some(e) => *e = kept,
            None => next.push(kept),
        }
    }
    // One double down a day: once taken, no other offer stands.
    if next.iter().any(|e| e.doubled) {
        next.iter_mut().filter(|e| !e.doubled).for_each(|e| e.offer = false);
    }
    next.sort_by_key(|e| extras::CATALOG.iter().position(|c| c.slug == e.slug));
    sqlx::query("UPDATE quest_days SET extras = $3 WHERE user_id = $1 AND date = $2")
        .bind(user_id)
        .bind(date)
        .bind(serde_json::to_value(&next).expect("serializable"))
        .execute(conn)
        .await?;
    Ok(())
}

/// The tier in force on `date`: the latest change made before that day; the first known tier
/// when there is none.
pub async fn tier_for_date(conn: &mut PgConnection, user_id: Uuid, o: Objective, date: Date) -> ApiResult<usize> {
    let row: Option<(i16,)> = sqlx::query_as(
        "SELECT tier FROM objective_tiers WHERE user_id = $1 AND objective = $2
         ORDER BY (changed_on < $3) DESC, CASE WHEN changed_on < $3 THEN id ELSE -id END DESC LIMIT 1",
    )
    .bind(user_id)
    .bind(o.as_str())
    .bind(date)
    .fetch_optional(conn)
    .await?;
    Ok(o.clamp_tier(row.map_or(0, |r| i64::from(r.0))))
}

/// The latest tier and when it changed.
pub async fn current_tier(conn: &mut PgConnection, user_id: Uuid, o: Objective) -> ApiResult<(usize, Option<Date>)> {
    let row: Option<(i16, Date)> = sqlx::query_as(
        "SELECT tier, changed_on FROM objective_tiers WHERE user_id = $1 AND objective = $2 ORDER BY id DESC LIMIT 1",
    )
    .bind(user_id)
    .bind(o.as_str())
    .fetch_optional(conn)
    .await?;
    Ok(row.map_or((0, None), |(t, d)| (o.clamp_tier(i64::from(t)), Some(d))))
}

fn awakening_day(ctx: &UserCtx, date: Date) -> Option<i16> {
    let start = ctx.awakening_start?;
    let n = day::days_between(jdate(start), jdate(date));
    (0..7).contains(&n).then(|| n as i16 + 1)
}

/// Awakening day on which an objective unlocks.
fn unlock_day(o: Objective) -> i16 {
    match o {
        Objective::Pushups | Objective::Squats => 1,
        Objective::Situps => 3,
        Objective::Run => 5,
    }
}

pub async fn build_objectives(conn: &mut PgConnection, ctx: &UserCtx, date: Date) -> ApiResult<Vec<DayObjective>> {
    let toggles: Vec<(String,)> =
        sqlx::query_as("SELECT objective FROM objective_toggles WHERE user_id = $1 AND disabled")
            .bind(ctx.id)
            .fetch_all(&mut *conn)
            .await?;
    let aw = awakening_day(ctx, date);
    let mut out = Vec::new();
    for o in Objective::ALL {
        let p = o.prescription(tier_for_date(conn, ctx.id, o, date).await?);
        let locked = aw.is_some_and(|d| d < unlock_day(o));
        let disabled = toggles.iter().any(|(t,)| t == o.as_str());
        out.push(DayObjective {
            objective: o,
            tier: p.tier,
            value: p.value,
            target: p.target,
            sets: p.sets,
            active: !locked && !disabled,
            locked_until_day: locked.then(|| unlock_day(o)),
            disabled,
        });
    }
    Ok(out)
}

/// Recomputes the prescriptions of the not yet finalized days from `from` on (after a
/// promotion, a tier change or an objective toggle).
pub async fn refresh_open_days(conn: &mut PgConnection, ctx: &UserCtx, from: Date) -> ApiResult<()> {
    let dates: Vec<(Date,)> =
        sqlx::query_as("SELECT date FROM quest_days WHERE user_id = $1 AND date >= $2 AND finalized_at IS NULL")
            .bind(ctx.id)
            .bind(from)
            .fetch_all(&mut *conn)
            .await?;
    for (d,) in dates {
        let objs = build_objectives(conn, ctx, d).await?;
        sqlx::query("UPDATE quest_days SET prescription = $3 WHERE user_id = $1 AND date = $2")
            .bind(ctx.id)
            .bind(d)
            .bind(serde_json::to_value(&objs).expect("serializable"))
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

async fn player_level(conn: &mut PgConnection, user_id: Uuid) -> ApiResult<u32> {
    let (xp,): (i64,) =
        sqlx::query_as("SELECT xp FROM player WHERE user_id = $1").bind(user_id).fetch_one(conn).await?;
    Ok(player::level_for(xp.max(0) as u64).level)
}

async fn challenge_steps(conn: &mut PgConnection, user_id: Uuid) -> ApiResult<HashMap<String, usize>> {
    let rows: Vec<(String, i32)> = sqlx::query_as("SELECT slug, step FROM challenge_progress WHERE user_id = $1")
        .bind(user_id)
        .fetch_all(conn)
        .await?;
    Ok(rows.into_iter().map(|(s, n)| (s, n.max(0) as usize)).collect())
}

/// Picks the challenge for a day (`None` during Awakening or with nothing eligible).
pub async fn pick_challenge(
    conn: &mut PgConnection,
    ctx: &UserCtx,
    date: Date,
    reroll: u32,
    exclude: Option<&str>,
) -> ApiResult<Option<(&'static str, u32)>> {
    if awakening_day(ctx, date).is_some() {
        return Ok(None);
    }
    let level = player_level(conn, ctx.id).await?;
    let recent: Vec<(String,)> = sqlx::query_as(
        "SELECT challenge_slug FROM quest_days WHERE user_id = $1 AND date < $2 AND challenge_slug IS NOT NULL ORDER BY date DESC LIMIT 3",
    )
    .bind(ctx.id)
    .bind(date)
    .fetch_all(&mut *conn)
    .await?;
    let mut recent: Vec<&str> = recent.iter().map(|(s,)| s.as_str()).collect();
    if let Some(e) = exclude {
        recent.push(e);
    }
    let Some(c) = challenge::pick(ctx.id.as_bytes(), &fmt_date(date), reroll, level, &ctx.equipment(), &recent) else {
        return Ok(None);
    };
    let steps = challenge_steps(conn, ctx.id).await?;
    Ok(Some((c.slug, c.target(steps.get(c.slug).copied().unwrap_or(0)))))
}

async fn in_pause(conn: &mut PgConnection, user_id: Uuid, date: Date) -> ApiResult<bool> {
    let (b,): (bool,) =
        sqlx::query_as("SELECT EXISTS (SELECT 1 FROM pauses WHERE user_id = $1 AND $2 BETWEEN from_date AND to_date)")
            .bind(user_id)
            .bind(date)
            .fetch_one(conn)
            .await?;
    Ok(b)
}

/// Creates the quest day row if it does not exist yet.
async fn ensure_day(
    conn: &mut PgConnection,
    ctx: &UserCtx,
    date: Date,
    starts_at: OffsetDateTime,
    ends_at: OffsetDateTime,
    is_today: bool,
) -> ApiResult<()> {
    if load_day(conn, ctx.id, date).await?.is_some() {
        return Ok(());
    }
    let tz = ctx.tz();
    let aw = awakening_day(ctx, date);
    let objectives = build_objectives(conn, ctx, date).await?;
    let day_extras = build_extras(conn, ctx.id, date).await?;
    let challenge = if is_today { pick_challenge(conn, ctx, date, 0, None).await? } else { None };
    let status = if in_pause(conn, ctx.id, date).await? { "paused" } else { "open" };
    let next = jdate(date).tomorrow().unwrap_or(jdate(date));
    let noon_next =
        tz.to_ambiguous_zoned(next.at(12, 0, 0, 0)).compatible().map(|z| ots(z.timestamp())).unwrap_or(ends_at);
    let finalize_after = ends_at.max(noon_next);

    let inserted = sqlx::query(
        "INSERT INTO quest_days (user_id, date, status, starts_at, ends_at, finalize_after, awakening_day, prescription,
             challenge_slug, challenge_target, extras)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING",
    )
    .bind(ctx.id)
    .bind(date)
    .bind(status)
    .bind(starts_at)
    .bind(ends_at)
    .bind(finalize_after)
    .bind(aw)
    .bind(serde_json::to_value(&objectives).expect("serializable"))
    .bind(challenge.map(|c| c.0))
    .bind(challenge.map(|c| c.1 as i32))
    .bind(serde_json::to_value(&day_extras).expect("serializable"))
    .execute(&mut *conn)
    .await?
    .rows_affected()
        > 0;

    if inserted && is_today {
        match aw {
            Some(3) => {
                event(conn, ctx.id, "unlock", "Sit-ups unlocked", "Awakening day 3: sit-ups join the daily quest.")
                    .await?
            }
            Some(5) => {
                event(conn, ctx.id, "unlock", "Run unlocked", "Awakening day 5: the run joins the daily quest.").await?
            }
            None if ctx.awakening_start.is_some_and(|s| day::days_between(jdate(s), jdate(date)) == 7) => {
                event(
                    conn,
                    ctx.id,
                    "unlock",
                    "Awakening complete",
                    "Daily challenges are unlocked. The real quest starts now.",
                )
                .await?
            }
            _ => {}
        }
    }
    Ok(())
}

/// Brings a user's quest days up to date: creates missing days up to today and finalizes the
/// ones that are over. Safe to call on every request.
pub async fn sync_user(db: &PgPool, user_id: Uuid, now: OffsetDateTime) -> ApiResult<()> {
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(user_id).execute(&mut *tx).await?;
    let ctx = load_ctx(&mut tx, user_id).await?;
    if ctx.onboarded_at.is_none() {
        return Ok(());
    }
    let tz = ctx.tz();
    let rh = ctx.rh();

    let last: Option<DayRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {DAY_COLUMNS} FROM quest_days WHERE user_id = $1 ORDER BY date DESC LIMIT 1"
    )))
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let today = match &last {
        Some(l) if now < l.ends_at => l.date,
        _ => {
            let mut d = ctx.today(now);
            let mut start = ots(day::day_start(jdate(d), &tz, rh));
            if let Some(l) = &last {
                if d <= l.date {
                    d = tdate(jdate(l.date).tomorrow().expect("date in range"));
                }
                // Gap days in between are created below; today starts after the last known day.
                if d == tdate(jdate(l.date).tomorrow().expect("date in range")) || start < l.ends_at {
                    start = l.ends_at;
                }
            }
            let mut end = ots(day::day_end(jdate(d), &tz, rh));
            if end <= now {
                end = ots(jts(now) + 1.hour());
            }

            // Days nobody opened the app on.
            if let Some(l) = &last {
                let first_gap = jdate(l.date).tomorrow().expect("date in range");
                let gap = day::days_between(first_gap, jdate(d));
                let skip = (gap - MAX_GAP_DAYS).max(0);
                let mut prev_end = l.ends_at;
                for i in skip..gap {
                    let gd = first_gap + i.days();
                    let gs = if i == 0 { prev_end } else { ots(day::day_start(gd, &tz, rh)) };
                    let ge = ots(day::day_end(gd, &tz, rh)).max(gs);
                    ensure_day(&mut tx, &ctx, tdate(gd), gs, ge, false).await?;
                    prev_end = ge;
                }
            }
            ensure_day(&mut tx, &ctx, d, start, end, true).await?;
            d
        }
    };

    break_check(&mut tx, &ctx, today, now).await?;

    let due: Vec<DayRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {DAY_COLUMNS} FROM quest_days WHERE user_id = $1 AND finalized_at IS NULL AND ends_at <= $2 ORDER BY date"
    )))
    .bind(user_id)
    .bind(now)
    .fetch_all(&mut *tx)
    .await?;
    for row in due {
        finalize(&mut tx, &ctx, row, now).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// After a week or more without logging, suggest dropping tiers (spec §4.1 "Re-awakening").
async fn break_check(conn: &mut PgConnection, ctx: &UserCtx, today: Date, now: OffsetDateTime) -> ApiResult<()> {
    let (last_log,): (Option<OffsetDateTime>,) =
        sqlx::query_as("SELECT max(occurred_at) FROM log_entries WHERE user_id = $1 AND deleted_at IS NULL")
            .bind(ctx.id)
            .fetch_one(&mut *conn)
            .await?;
    let Some(last_log) = last_log else { return Ok(()) };
    if ctx.break_checked_at.is_some_and(|c| c >= last_log) {
        return Ok(());
    }
    let gap = day::days_between(day::quest_date(jts(last_log), &ctx.tz(), ctx.rh()), jdate(today));
    let drop = progression::break_deload(gap);
    if drop == 0 {
        return Ok(());
    }
    for o in Objective::ALL {
        let (tier, _) = current_tier(conn, ctx.id, o).await?;
        if tier == 0 {
            continue;
        }
        let to = tier.saturating_sub(drop);
        sqlx::query(
            "INSERT INTO tier_suggestions (user_id, objective, from_tier, to_tier, reason) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (user_id, objective) DO UPDATE SET from_tier = $3, to_tier = $4, reason = $5, created_at = now()",
        )
        .bind(ctx.id)
        .bind(o.as_str())
        .bind(tier as i16)
        .bind(to as i16)
        .bind(format!("{gap} days since your last workout. Ease back in."))
        .execute(&mut *conn)
        .await?;
    }
    sqlx::query("UPDATE users SET break_checked_at = $2 WHERE id = $1").bind(ctx.id).bind(now).execute(conn).await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct PlayerState {
    xp: i64,
    rank: String,
    best_rank: String,
    streak_current: i32,
    streak_best: i32,
    rest_tokens: i32,
    full_quest_days: i32,
}

/// XP for the extras held on a day: by hold length, triple for a double down held all the way.
/// Not multiplied by streak or ultra.
pub fn extras_xp(row: &DayRow, done: &HashMap<(String, String), i64>) -> u32 {
    row.day_extras().iter().map(|e| e.xp(done_of(done, "extra", &e.slug))).sum()
}

/// What finalizing a day with the given progress yields. The mode multiplier scales the quest
/// XP and the extras XP; the hardcore loss on a failed day is applied after it, unscaled.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DayOutcome {
    pub completed: bool,
    pub ultra_done: bool,
    pub full_quest: bool,
    pub challenge_done: bool,
    pub penalty_done: bool,
    /// XP change, extras included. Negative only for a failed hardcore day.
    pub xp: i64,
}

/// The XP a day awards when finalized with progress `done`. Pure: shared by `finalize` and the
/// quest-day XP preview. `player_xp` is the total before this day (only used for the hardcore floor).
pub fn day_outcome(
    row: &DayRow,
    done: &HashMap<(String, String), i64>,
    streak_before: u32,
    mode: PenaltyMode,
    player_xp: i64,
) -> DayOutcome {
    let extras = player::apply_mode(i64::from(extras_xp(row, done)), mode);
    if matches!(row.status.as_str(), "paused" | "rest") {
        return DayOutcome {
            completed: false,
            ultra_done: false,
            full_quest: false,
            challenge_done: false,
            penalty_done: false,
            xp: extras,
        };
    }
    let completed = day_complete(row, done);
    let objs = row.objectives();
    let active: Vec<&DayObjective> = objs.iter().filter(|o| o.active).collect();
    let ultra_done = completed && ultra_met(row, done);
    let mut objectives_completed = 0;
    let (mut overflow_reps, mut overflow_m) = (0u32, 0u32);
    for o in &active {
        let d = done_of(done, "objective", o.objective.as_str());
        if d >= o.target {
            objectives_completed += 1;
            // The extra reps that paid for the ultra target are not overflow.
            let counted = if ultra_done { row.effective(o).0 } else { o.target };
            if o.objective.is_reps() {
                overflow_reps += d.saturating_sub(counted);
            } else {
                overflow_m += d.saturating_sub(counted);
            }
        }
    }
    let challenge_done = match (&row.challenge_slug, row.challenge_target) {
        (Some(s), Some(t)) => i64::from(done_of(done, "challenge", s)) >= i64::from(t),
        _ => false,
    };
    let penalty_done = match (&row.penalty_slug, row.penalty_target) {
        (Some(s), Some(t)) => i64::from(done_of(done, "penalty", s)) >= i64::from(t),
        _ => false,
    };
    let completed_day =
        CompletedDay { targets: active.iter().map(|o| (o.objective, o.target, o.sets.len())).collect() };
    let full_quest = completed && active.len() == Objective::ALL.len() && completed_day.is_full_quest();

    let mut gained: i64;
    if completed {
        gained = i64::from(player::day_xp(&DayXpInput {
            objectives_completed,
            full_quest,
            challenge: challenge_done,
            penalty: penalty_done,
            overflow_reps,
            overflow_m,
            streak_before,
        }));
        if ultra_done {
            gained *= player::ULTRA_XP_MULT;
        }
        gained = player::apply_mode(gained, mode);
    } else {
        gained = i64::from(player::day_xp(&DayXpInput {
            objectives_completed,
            full_quest: false,
            challenge: challenge_done,
            penalty: penalty_done,
            overflow_reps: 0,
            overflow_m: 0,
            streak_before: 0,
        }));
        gained = player::apply_mode(gained, mode);
        if mode == PenaltyMode::Hardcore {
            let floor = player::level_for(player_xp.max(0) as u64).floor as i64;
            gained = ((player_xp + gained - HARDCORE_XP_LOSS).max(floor.min(player_xp))) - player_xp;
        }
    }
    DayOutcome { completed, ultra_done, full_quest, challenge_done, penalty_done, xp: gained + extras }
}

async fn mark(
    conn: &mut PgConnection,
    uid: Uuid,
    date: Date,
    status: &str,
    xp: i32,
    now: OffsetDateTime,
) -> ApiResult<()> {
    sqlx::query(
        "UPDATE quest_days SET status = $3, xp_awarded = $4, finalized_at = $5 WHERE user_id = $1 AND date = $2",
    )
    .bind(uid)
    .bind(date)
    .bind(status)
    .bind(xp)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

/// Finalizes a quest day that is over. Incomplete days wait for the backfill window.
async fn finalize(conn: &mut PgConnection, ctx: &UserCtx, row: DayRow, now: OffsetDateTime) -> ApiResult<()> {
    let uid = ctx.id;
    let mut p: PlayerState = sqlx::query_as(
        "SELECT xp, rank, best_rank, streak_current, streak_best, rest_tokens, full_quest_days FROM player WHERE user_id = $1 FOR UPDATE",
    )
    .bind(uid)
    .fetch_one(&mut *conn)
    .await?;

    let done = day_done(conn, uid, row.date).await?;
    let rest_xp = player::apply_mode(i64::from(extras_xp(&row, &done)), PenaltyMode::parse(&ctx.penalty_mode));

    match row.status.as_str() {
        "paused" | "rest" => {
            let old_level = player::level_for(p.xp.max(0) as u64).level;
            if row.status == "rest" {
                p.streak_current += 1;
                p.streak_best = p.streak_best.max(p.streak_current);
            }
            p.xp += rest_xp;
            sqlx::query("UPDATE player SET xp = $2, streak_current = $3, streak_best = $4 WHERE user_id = $1")
                .bind(uid)
                .bind(p.xp)
                .bind(p.streak_current)
                .bind(p.streak_best)
                .execute(&mut *conn)
                .await?;
            level_up(conn, uid, old_level, player::level_for(p.xp.max(0) as u64).level).await?;
            return mark(conn, uid, row.date, &row.status, rest_xp as i32, now).await;
        }
        _ => {}
    }

    let completed = day_complete(&row, &done);
    if !completed && now < row.finalize_after {
        return Ok(());
    }

    let objs = row.objectives();
    let active: Vec<&DayObjective> = objs.iter().filter(|o| o.active).collect();
    let out = day_outcome(&row, &done, p.streak_current.max(0) as u32, PenaltyMode::parse(&ctx.penalty_mode), p.xp);
    let (challenge_done, ultra_done, full_quest) = (out.challenge_done, out.ultra_done, out.full_quest);

    let old_level = player::level_for(p.xp.max(0) as u64);
    let old_rank = Rank::parse(&p.rank);
    if completed {
        p.streak_current += 1;
        p.streak_best = p.streak_best.max(p.streak_current);
        if (p.streak_current as u32).is_multiple_of(player::STREAK_TOKEN_EVERY) {
            p.rest_tokens = (p.rest_tokens + 1).min(player::MAX_REST_TOKENS as i32);
        }
        if full_quest {
            p.full_quest_days += 1;
        }
    } else {
        p.streak_current = 0;
    }
    let gained = out.xp;
    p.xp += gained;
    if challenge_done && let Some(slug) = &row.challenge_slug {
        sqlx::query(
            "INSERT INTO challenge_progress (user_id, slug, step) VALUES ($1, $2, 1)
             ON CONFLICT (user_id, slug) DO UPDATE SET step = challenge_progress.step + 1",
        )
        .bind(uid)
        .bind(slug)
        .execute(&mut *conn)
        .await?;
    }
    mark(conn, uid, row.date, if completed { "completed" } else { "failed" }, gained as i32, now).await?;
    if ultra_done {
        sqlx::query("UPDATE quest_days SET ultra_complete = true WHERE user_id = $1 AND date = $2")
            .bind(uid)
            .bind(row.date)
            .execute(&mut *conn)
            .await?;
    }

    // Penalty quest for the next day.
    if !completed && ctx.penalty_mode != "gentle" && row.awakening_day.is_none() {
        let next = tdate(jdate(row.date).tomorrow().expect("date in range"));
        let steps = challenge_steps(conn, uid).await?;
        let (c, target) =
            challenge::pick_penalty(uid.as_bytes(), &fmt_date(next), |s| steps.get(s).copied().unwrap_or(0));
        let set = sqlx::query(
            "UPDATE quest_days SET penalty_slug = $3, penalty_target = $4
             WHERE user_id = $1 AND date = $2 AND finalized_at IS NULL AND ends_at > $5 AND status = 'open'",
        )
        .bind(uid)
        .bind(next)
        .bind(c.slug)
        .bind(target as i32)
        .bind(now)
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if set > 0 {
            let unit = if c.kind.unit() == "s" { format!("{target} s") } else { format!("{target} reps") };
            event(
                conn,
                uid,
                "penalty",
                "Penalty quest",
                &format!("Yesterday's quest was not completed. Today you also owe: {} — {unit}.", c.name),
            )
            .await?;
        }
    }

    // Rank over the last 7 counted days.
    let last7: Vec<DayRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {DAY_COLUMNS} FROM quest_days WHERE user_id = $1 AND finalized_at IS NOT NULL
         AND status IN ('completed', 'failed') ORDER BY date DESC LIMIT 7"
    )))
    .bind(uid)
    .fetch_all(&mut *conn)
    .await?;
    let last7: Vec<Option<CompletedDay>> = last7
        .iter()
        .map(|d| {
            (d.status == "completed").then(|| CompletedDay {
                targets: d
                    .objectives()
                    .iter()
                    .filter(|o| o.active)
                    .map(|o| (o.objective, o.target, o.sets.len()))
                    .collect(),
            })
        })
        .collect();
    let rank = old_rank.max(player::rank_for(&last7, p.full_quest_days.max(0) as u32));
    let best_rank = rank.max(Rank::parse(&p.best_rank));
    sqlx::query(
        "UPDATE player SET xp = $2, rank = $3, best_rank = $4, streak_current = $5, streak_best = $6, rest_tokens = $7,
         full_quest_days = $8 WHERE user_id = $1",
    )
    .bind(uid)
    .bind(p.xp)
    .bind(rank.as_str())
    .bind(best_rank.as_str())
    .bind(p.streak_current)
    .bind(p.streak_best)
    .bind(p.rest_tokens)
    .bind(p.full_quest_days)
    .execute(&mut *conn)
    .await?;
    if rank > old_rank {
        event(
            conn,
            uid,
            "rank_up",
            &format!("Rank {}", rank.as_str()),
            &format!("You are now an {}-rank hunter.", rank.as_str()),
        )
        .await?;
    }
    let new_level = player::level_for(p.xp.max(0) as u64).level;
    level_up(conn, uid, old_level.level, new_level).await?;

    // Tier progression for each objective that counted today.
    for o in &active {
        progress_objective(conn, ctx, o.objective, row.date).await?;
    }

    p.best_rank = best_rank.as_str().to_owned();
    achievements(conn, ctx, &row, completed, &p, new_level).await?;
    Ok(())
}

async fn level_up(conn: &mut PgConnection, uid: Uuid, old: u32, new: u32) -> ApiResult<()> {
    if new > old {
        event(conn, uid, "level_up", "Level up!", &format!("You reached level {new}.")).await?;
        let tier = domain::player::tier_for(new);
        if tier != domain::player::tier_for(old) {
            event(conn, uid, "tier_up", tier, &format!("Level {new}")).await?;
        }
        if old < 5 && new >= 5 {
            event(
                conn,
                uid,
                "unlock",
                "Rerolls unlocked",
                "Once a day you can reroll the daily challenge. Pull-up challenges unlocked.",
            )
            .await?;
        }
        if old < 8 && new >= 8 {
            event(
                conn,
                uid,
                "unlock",
                "Time trials unlocked",
                "Race the clock: 100 push-ups or squats as fast as you can.",
            )
            .await?;
        }
    }
    Ok(())
}

async fn progress_objective(conn: &mut PgConnection, ctx: &UserCtx, o: Objective, date: Date) -> ApiResult<()> {
    let uid = ctx.id;
    let days: Vec<(Date, Value, Option<String>, String)> = sqlx::query_as(
        "SELECT date, prescription, feedback, status FROM quest_days WHERE user_id = $1 AND date <= $2 AND finalized_at IS NOT NULL
         AND status IN ('completed', 'failed') ORDER BY date DESC LIMIT 14",
    )
    .bind(uid)
    .bind(date)
    .fetch_all(&mut *conn)
    .await?;
    let Some(first) = days.last().map(|d| d.0) else { return Ok(()) };
    let sets: Vec<(Date, i32)> = sqlx::query_as(
        "SELECT quest_date, amount FROM log_entries WHERE user_id = $1 AND kind = 'objective' AND target_ref = $2
         AND quest_date BETWEEN $3 AND $4 AND deleted_at IS NULL",
    )
    .bind(uid)
    .bind(o.as_str())
    .bind(first)
    .bind(date)
    .fetch_all(&mut *conn)
    .await?;

    let mut history: Vec<DayRecord> = Vec::new();
    for (d, presc, feedback, _) in days.iter().rev() {
        let objs: Vec<DayObjective> = serde_json::from_value(presc.clone()).unwrap_or_default();
        let Some(obj) = objs.into_iter().find(|x| x.objective == o && x.active) else { continue };
        let mut amounts: Vec<u32> = sets.iter().filter(|(sd, _)| sd == d).map(|(_, a)| (*a).max(0) as u32).collect();
        let total: u32 = amounts.iter().sum();
        history.push(DayRecord {
            date: jdate(*d),
            tier: obj.tier,
            value: obj.value,
            completed: total >= obj.target,
            median_set: progression::median(&mut amounts),
            feedback: feedback.as_deref().and_then(Feedback::parse),
        });
    }
    let (tier, last_change) = current_tier(conn, uid, o).await?;
    if history.last().is_none_or(|h| h.tier != tier || h.date != jdate(date)) {
        return Ok(());
    }
    match progression::evaluate(o, tier, &history, last_change.map(jdate)) {
        Decision::Promote => {
            let to = tier + 1;
            sqlx::query("INSERT INTO objective_tiers (user_id, objective, tier, changed_on, reason) VALUES ($1, $2, $3, $4, 'promotion')")
                .bind(uid)
                .bind(o.as_str())
                .bind(to as i16)
                .bind(date)
                .execute(&mut *conn)
                .await?;
            sqlx::query("DELETE FROM tier_suggestions WHERE user_id = $1 AND objective = $2")
                .bind(uid)
                .bind(o.as_str())
                .execute(&mut *conn)
                .await?;
            let p = o.prescription(to);
            let body = if o.is_reps() {
                format!("New prescription: {} reps in sets of {}.", p.target, p.value)
            } else {
                format!("New distance: {:.1} km.", f64::from(p.value) / 1000.0)
            };
            event(conn, uid, "promotion", &format!("{} promoted", o.label()), &body).await?;
            let next = tdate(jdate(date).tomorrow().expect("date in range"));
            refresh_open_days(conn, ctx, next).await?;
        }
        Decision::SuggestDown { to_tier, reason } => {
            sqlx::query(
                "INSERT INTO tier_suggestions (user_id, objective, from_tier, to_tier, reason) VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (user_id, objective) DO UPDATE SET from_tier = $3, to_tier = $4, reason = $5, created_at = now()",
            )
            .bind(uid)
            .bind(o.as_str())
            .bind(tier as i16)
            .bind(to_tier as i16)
            .bind(reason)
            .execute(&mut *conn)
            .await?;
        }
        Decision::Hold => {}
    }
    Ok(())
}

/// Lifetime counts used by achievements and the totals: completed quests, completed
/// challenges, completed extras and completed ultra quests.
pub async fn lifetime_counts(conn: &mut PgConnection, uid: Uuid) -> ApiResult<(i64, i64, i64, i64)> {
    Ok(sqlx::query_as(
        "SELECT
           (SELECT count(*) FROM quest_days WHERE user_id = $1 AND status = 'completed'),
           (SELECT count(*) FROM quest_days q WHERE q.user_id = $1 AND q.challenge_slug IS NOT NULL AND q.challenge_target IS NOT NULL
              AND (SELECT coalesce(sum(amount), 0) FROM log_entries l WHERE l.user_id = q.user_id AND l.quest_date = q.date
                   AND l.kind = 'challenge' AND l.target_ref = q.challenge_slug AND l.deleted_at IS NULL) >= q.challenge_target),
           (SELECT count(*) FROM quest_days q, jsonb_to_recordset(q.extras) AS e(slug text, target int)
              WHERE q.user_id = $1
              AND (SELECT coalesce(sum(amount), 0) FROM log_entries l WHERE l.user_id = q.user_id AND l.quest_date = q.date
                   AND l.kind = 'extra' AND l.target_ref = e.slug AND l.deleted_at IS NULL) >= e.target),
           (SELECT count(*) FROM quest_days WHERE user_id = $1 AND ultra_complete)",
    )
    .bind(uid)
    .fetch_one(conn)
    .await?)
}

async fn achievements(
    conn: &mut PgConnection,
    ctx: &UserCtx,
    row: &DayRow,
    completed: bool,
    p: &PlayerState,
    level: u32,
) -> ApiResult<()> {
    let uid = ctx.id;
    let totals: Vec<(String, i64)> = sqlx::query_as(
        "SELECT target_ref, sum(amount)::bigint FROM log_entries WHERE user_id = $1 AND kind = 'objective' AND deleted_at IS NULL GROUP BY 1",
    )
    .bind(uid)
    .fetch_all(&mut *conn)
    .await?;
    let total = |o: &str| totals.iter().find(|t| t.0 == o).map_or(0, |t| t.1);
    let (quests_completed, challenges_completed, extras_completed, ultra_completed) =
        lifetime_counts(conn, uid).await?;
    let timed: Vec<(OffsetDateTime, OffsetDateTime, i32)> = sqlx::query_as(
        "SELECT started_at, ended_at, amount FROM log_entries WHERE user_id = $1 AND quest_date = $2 AND kind = 'objective'
         AND target_ref = 'pushups' AND started_at IS NOT NULL AND ended_at IS NOT NULL AND deleted_at IS NULL",
    )
    .bind(uid)
    .bind(row.date)
    .fetch_all(&mut *conn)
    .await?;
    let timed: Vec<TimedSet> = timed
        .into_iter()
        .map(|(s, e, a)| TimedSet { started_at: jts(s), ended_at: jts(e), reps: a.max(0) as u32 })
        .collect();
    let fast100 = metrics::fastest_n(&timed, 100).is_some_and(|s| s < 300.0);

    let (run_5k, run_10k, plank_300, penalty_survived): (bool, bool, bool, bool) = sqlx::query_as(
        "SELECT
           EXISTS (SELECT 1 FROM log_entries WHERE user_id = $1 AND kind = 'objective' AND target_ref = 'run' AND deleted_at IS NULL
                   AND amount >= 5000 AND started_at IS NOT NULL AND ended_at > started_at
                   AND extract(epoch FROM ended_at - started_at) <= 1500),
           EXISTS (SELECT 1 FROM log_entries WHERE user_id = $1 AND kind = 'objective' AND target_ref = 'run' AND deleted_at IS NULL
                   AND amount >= 10000 AND started_at IS NOT NULL AND ended_at > started_at
                   AND extract(epoch FROM ended_at - started_at) <= 3000),
           EXISTS (SELECT 1 FROM log_entries WHERE user_id = $1 AND kind IN ('extra', 'challenge') AND target_ref = 'plank'
                   AND deleted_at IS NULL AND amount >= 300),
           EXISTS (SELECT 1 FROM quest_days WHERE user_id = $1 AND status = 'completed' AND penalty_slug IS NOT NULL)",
    )
    .bind(uid)
    .fetch_one(&mut *conn)
    .await?;

    // Time of day and context of the day being finalized.
    let (mut early_bird, mut night_owl, mut comeback) = (false, false, false);
    if completed {
        let prev: Option<(String,)> = sqlx::query_as("SELECT status FROM quest_days WHERE user_id = $1 AND date = $2")
            .bind(uid)
            .bind(row.date.previous_day().unwrap_or(row.date))
            .fetch_optional(&mut *conn)
            .await?;
        comeback = prev.is_some_and(|(s,)| s == "failed");

        let mut reqs: Vec<(String, u32)> = row
            .objectives()
            .iter()
            .filter(|o| o.active)
            .map(|o| (format!("objective:{}", o.objective.as_str()), o.target))
            .collect();
        if let (Some(slug), Some(t)) = (&row.penalty_slug, row.penalty_target) {
            reqs.push((format!("penalty:{slug}"), t.max(0) as u32));
        }
        let logs: Vec<(String, String, i32, OffsetDateTime)> = sqlx::query_as(
            "SELECT kind, target_ref, amount, occurred_at FROM log_entries WHERE user_id = $1 AND quest_date = $2 AND deleted_at IS NULL
             ORDER BY occurred_at",
        )
        .bind(uid)
        .bind(row.date)
        .fetch_all(&mut *conn)
        .await?;
        let entries: Vec<(String, u32, i64)> =
            logs.into_iter().map(|(k, r, a, at)| (format!("{k}:{r}"), a.max(0) as u32, at.unix_timestamp())).collect();
        if let Some(at) = achievements::completion_instant(&reqs, &entries)
            && let Ok(ts) = jiff::Timestamp::from_second(at)
        {
            let hour = ts.to_zoned(ctx.tz()).hour();
            early_bird = achievements::is_early_bird(hour, ctx.rh());
            night_owl = achievements::is_night_owl(hour, ctx.rh());
        }
    }

    let facts = Facts {
        quests_completed,
        streak_best: i64::from(p.streak_best),
        level,
        best_rank: Rank::parse(&p.best_rank),
        full_quest_days: i64::from(p.full_quest_days),
        pushups: total("pushups"),
        situps: total("situps"),
        squats: total("squats"),
        run_m: total("run"),
        fast100_pushups: fast100,
        run_5k_sub25: run_5k,
        run_10k_sub50: run_10k,
        plank_300,
        extras_completed,
        ultra_completed,
        challenges_completed,
        penalty_survived,
        early_bird,
        night_owl,
        comeback,
    };
    for slug in achievements::earned(&facts) {
        let new = sqlx::query("INSERT INTO achievements (user_id, slug) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(uid)
            .bind(slug)
            .execute(&mut *conn)
            .await?
            .rows_affected()
            > 0;
        if new && let Some(a) = ACHIEVEMENTS.iter().find(|a| a.slug == slug) {
            event(conn, uid, "achievement", &format!("Title earned: {}", a.name), a.description).await?;
            sqlx::query("UPDATE player SET title = $2 WHERE user_id = $1")
                .bind(uid)
                .bind(a.name)
                .execute(&mut *conn)
                .await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn obj(o: Objective, target: u32) -> DayObjective {
        DayObjective {
            objective: o,
            tier: 0,
            value: target,
            target,
            sets: vec![target],
            active: true,
            locked_until_day: None,
            disabled: false,
        }
    }

    /// Two objectives (20 push-ups, 1000 m), one extra (60 s plank), optionally ultra.
    fn row(ultra: bool) -> DayRow {
        let at = OffsetDateTime::UNIX_EPOCH;
        DayRow {
            date: at.date(),
            status: "open".into(),
            starts_at: at,
            ends_at: at,
            finalize_after: at,
            awakening_day: None,
            prescription: serde_json::to_value(vec![obj(Objective::Pushups, 20), obj(Objective::Run, 1000)]).unwrap(),
            challenge_slug: None,
            challenge_target: None,
            rerolls_used: 0,
            penalty_slug: None,
            penalty_target: None,
            feedback: None,
            xp_awarded: 0,
            finalized_at: None,
            extras: serde_json::json!([{"slug": "plank", "target": 60}]),
            ultra,
            ultra_complete: false,
        }
    }

    fn done(entries: &[(&str, &str, i64)]) -> HashMap<(String, String), i64> {
        entries.iter().map(|(k, t, n)| ((k.to_string(), t.to_string()), *n)).collect()
    }

    #[test]
    fn complete_day_with_extra_and_streak() {
        let d = done(&[("objective", "pushups", 40), ("objective", "run", 1000), ("extra", "plank", 60)]);
        let o = day_outcome(&row(false), &d, 7, PenaltyMode::Standard, 0);
        assert!(o.completed && !o.ultra_done);
        // 2 x 25 + overflow 20 reps / 10 = 52, x1.02 streak = 53; + 12 for a 60 s extra.
        assert_eq!(o.xp, 53 + 12);
    }

    #[test]
    fn ultra_doubles_and_mode_scales() {
        let d = done(&[("objective", "pushups", 40), ("objective", "run", 2000)]);
        let o = day_outcome(&row(true), &d, 0, PenaltyMode::Standard, 0);
        assert!(o.ultra_done);
        assert_eq!(o.xp, 150);
        assert_eq!(day_outcome(&row(true), &d, 0, PenaltyMode::Hardcore, 0).xp, 225);
        assert_eq!(day_outcome(&row(true), &d, 0, PenaltyMode::Gentle, 0).xp, 120);
    }

    #[test]
    fn incomplete_day_and_hardcore_loss() {
        let d = done(&[("objective", "pushups", 25)]);
        assert_eq!(day_outcome(&row(false), &d, 14, PenaltyMode::Standard, 0).xp, 25);
        // 1000 xp: level floor is below, so the full loss applies: 25 x 1.5 = 38 - 150.
        let floor = player::level_for(1000).floor as i64;
        let hc = day_outcome(&row(false), &d, 14, PenaltyMode::Hardcore, 1000);
        assert_eq!(hc.xp, (1000 + 38 - 150).max(floor) - 1000);
        assert!(hc.xp < 0);
    }

    #[test]
    fn rest_day_awards_extras_only() {
        let mut r = row(false);
        r.status = "rest".into();
        let d = done(&[("objective", "pushups", 40), ("extra", "plank", 90)]);
        assert_eq!(day_outcome(&r, &d, 0, PenaltyMode::Standard, 0).xp, 12);
    }

    #[test]
    fn double_down_pays_triple_only_when_held_all_the_way() {
        let mut r = row(false);
        r.status = "rest".into();
        r.extras = serde_json::json!([{"slug": "plank", "target": 60, "offer": true, "doubled": true}]);
        let xp = |secs| day_outcome(&r, &done(&[("extra", "plank", secs)]), 0, PenaltyMode::Standard, 0).xp;
        assert_eq!(xp(30), 0);
        assert_eq!(xp(90), 12);
        assert_eq!(xp(120), 36);
        // Old snapshots without the new fields still read.
        let old: DayExtra = serde_json::from_value(serde_json::json!({"slug": "plank", "target": 60})).unwrap();
        assert_eq!((old.offer, old.doubled, old.goal()), (false, false, 60));
    }

    #[test]
    fn weeks_start_on_monday() {
        let day = |d| Date::from_calendar_date(2026, time::Month::March, d).unwrap();
        assert_eq!(weekday(day(5)), 3); // Thursday
        assert_eq!(week_start(day(5)), day(2));
        assert_eq!(week_start(day(2)), day(2));
        assert_eq!(week_start(day(1)), Date::from_calendar_date(2026, time::Month::February, 23).unwrap());
    }
}
