//! The panel's time zone (`AdminProvider::timezone`, ADR 0049): the
//! dashboard counts its days, CSV exports write its offset, the panel's page
//! names it. The database keeps UTC. SQLite, PostgreSQL, MySQL.

mod support;

use axum::http::StatusCode;
use chrono::{DateTime, Duration, FixedOffset, NaiveTime, TimeZone, Utc};
use rustcms_core::{AppBuilder, Config};
use rustcms_testing::{TestDb, db_test};
use sea_orm::{ActiveModelTrait, ActiveValue::Set};
use serde_json::json;

use support::post;

/// Asia/Ho_Chi_Minh: UTC+7 all year (no summer time since 1975).
fn zone() -> FixedOffset {
    FixedOffset::east_opt(7 * 3600).unwrap()
}

fn build(config: Config) -> AppBuilder {
    support::app::build_extended(config, |admin| admin.timezone("Asia/Ho_Chi_Minh"))
}

async fn add_post(app: &rustcms_testing::TestApp, author: i64, title: &str, at: DateTime<Utc>) {
    post::ActiveModel {
        id: Set(uuid::Uuid::now_v7()),
        title: Set(title.into()),
        category_id: Set(None),
        author_id: Set(author),
        price: Set(None),
        published: Set(true),
        published_at: Set(Some(at)),
        secret: Set(String::new()),
    }
    .insert(app.state().db())
    .await
    .unwrap();
}

/// The start of today in the zone, as an instant.
fn zone_midnight() -> DateTime<Utc> {
    let today = Utc::now().with_timezone(&zone()).date_naive();
    zone().from_local_datetime(&today.and_time(NaiveTime::MIN)).single().unwrap().with_timezone(&Utc)
}

db_test!(the_dashboard_counts_days_of_the_zone, |db: TestDb| async move {
    let config = rustcms_testing::test_config(db.url());
    let (app, users) = support::app::setup_built(db, config, build).await;
    // Not across the zone's midnight (17:00 UTC): the test and the server must agree on today.
    let next = zone_midnight() + Duration::days(1) - Utc::now();
    if next < Duration::minutes(3) {
        tokio::time::sleep(next.to_std().unwrap_or_default() + std::time::Duration::from_secs(1)).await;
    }
    let midnight = zone_midnight();
    // Half an hour into today in the zone (the day before in UTC), and half an hour before it.
    add_post(&app, users.admin.id, "Today", midnight + Duration::minutes(30)).await;
    add_post(&app, users.admin.id, "Yesterday", midnight - Duration::minutes(30)).await;
    let admin = app.acting_as(&users.admin).await;
    let chart = admin.get(&app.admin_api("dashboard/widgets/posts_per_day")).await.json();
    let buckets = chart["buckets"].as_array().unwrap();
    let today = Utc::now().with_timezone(&zone()).date_naive();
    assert_eq!(buckets[6]["start"], json!(today.to_string()), "{chart}");
    let counts: Vec<&str> = buckets.iter().map(|b| b["count"].as_str().unwrap()).collect();
    assert_eq!(&counts[5..], ["1", "1"], "{chart}");
});

db_test!(exports_write_instants_with_the_zone_offset, |db: TestDb| async move {
    let config = rustcms_testing::test_config(db.url());
    let (app, users) = support::app::setup_built(db, config, build).await;
    let at = DateTime::parse_from_rfc3339("2026-12-12T17:30:00Z").unwrap().with_timezone(&Utc);
    add_post(&app, users.admin.id, "Late", at).await;
    let admin = app.acting_as(&users.admin).await;
    // The file is named by the zone's date when the server answers: today before or after the request.
    let before = Utc::now().with_timezone(&zone()).date_naive();
    let export = admin.get(&app.admin_api("resources/posts/export")).await;
    export.assert_status(StatusCode::OK);
    let text = export.text();
    assert!(text.contains("2026-12-13T00:30:00+07:00"), "{text}");
    let after = Utc::now().with_timezone(&zone()).date_naive();
    let disposition = export.header("content-disposition").unwrap();
    assert!([before, after].iter().any(|day| disposition.contains(&format!("posts-{day}.csv"))), "{disposition}");
    // The record itself stays in UTC on the wire.
    let list = admin.get(&app.admin_api("resources/posts/records")).await.json();
    let stored = list["data"][0]["data"]["published_at"].as_str().unwrap_or_else(|| panic!("{list}")).to_owned();
    assert_eq!(DateTime::parse_from_rfc3339(&stored).unwrap(), at, "{stored}");
});

db_test!(the_panel_page_names_the_zone, |db: TestDb| async move {
    let config = rustcms_testing::test_config(db.url());
    let (app, _) = support::app::setup_built(db, config, build).await;
    let page = app.get("/admin").await;
    assert!(page.text().contains("&quot;timeZone&quot;:&quot;Asia/Ho_Chi_Minh&quot;"), "{}", page.text());
});
