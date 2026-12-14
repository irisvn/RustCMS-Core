//! `TableFilter::default` and `presets`: what the schema carries for each
//! filter type, and declarations that cannot hold refuse to boot.

mod support;

use std::sync::Arc;

use rustcms_admin::*;
use rustcms_core::Principal;
use rustcms_testing::{TestDb, db_test};
use serde_json::json;
use support::PrincipalExt;

pub mod note {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "default_notes")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i32,
        pub title: String,
        pub kind: Option<String>,
        pub status: String,
        pub owner_id: Option<i32>,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

fn fields() -> Vec<Field> {
    use note::Column as C;
    vec![
        Field::column(C::Title).required().filterable(),
        Field::column(C::Kind).filterable(),
        Field::column(C::Status).filterable(),
        Field::column(C::OwnerId).filterable().belongs_to("default_notes"),
    ]
}

macro_rules! resource {
    ($name:ident, $filters:expr) => {
        pub struct $name;

        impl Resource for $name {
            type Entity = note::Entity;
            const SLUG: &'static str = "default_notes";

            fn meta() -> ResourceMeta {
                ResourceMeta::new("Note").title("title")
            }

            fn fields() -> Vec<Field> {
                fields()
            }

            fn table() -> Table {
                Table::new().columns(vec![TextColumn::make("title")]).filters($filters)
            }
        }
    };
}

resource!(
    Notes,
    vec![
        SelectFilter::make("kind").options([("bug", "Bug"), ("idea", "Idea")]).none("No kind").default(["~none"]),
        TernaryFilter::make("title").default(false),
        DateRangeFilter::make("status").default(DateRange::this_year()),
    ]
);

resource!(
    Presets,
    vec![
        DateRangeFilter::make("kind").presets([
            DateRange::last_days(14).label("Two weeks"),
            DateRange::between(
                chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
                chrono::NaiveDate::from_ymd_opt(2026, 3, 31).unwrap()
            ),
        ]),
        DateRangeFilter::make("status").presets([]),
    ]
);

async fn filter_schemas(db: &TestDb, registry: Arc<Registry>) -> serde_json::Value {
    let notes = registry.get("default_notes").unwrap();
    let principal = Principal { id: "1".into(), guard: "admin".into(), ..Default::default() };
    let ctx = Ctx::new(
        db.conn().clone(),
        principal.with(&["default_notes.view_any", "default_notes.view"]),
        registry.clone(),
    );
    let schema = serde_json::to_value(notes.schema(&ctx, SchemaOperation::View, None).await.unwrap()).unwrap();
    schema["table"]["filters"].clone()
}

db_test!(the_schema_carries_defaults_and_presets, |db: TestDb| async move {
    let filters = filter_schemas(&db, Registry::new().register::<Notes>().finish()).await;
    assert_eq!(filters[0]["default"], json!({ "in": ["~none"] }));
    assert!(filters[0].get("presets").is_none());
    assert_eq!(filters[1]["default"], json!({ "eq": false }));
    assert_eq!(filters[2]["default"], json!({ "range": { "relative": "this_year" } }));
    // Without `.presets(..)`, the standard ones.
    assert_eq!(
        filters[2]["presets"],
        json!([
            { "relative": "today" },
            { "relative": "last_days", "days": 7 },
            { "relative": "last_days", "days": 30 },
            { "relative": "this_month" },
            { "relative": "this_year" },
        ])
    );

    let filters = filter_schemas(&db, Registry::new().register::<Presets>().finish()).await;
    assert!(filters[0].get("default").is_none());
    assert_eq!(
        filters[0]["presets"],
        json!([
            { "label": "Two weeks", "relative": "last_days", "days": 14 },
            { "from": "2026-01-01", "until": "2026-03-31" },
        ])
    );
    // `.presets([])`: none.
    assert!(filters[1].get("presets").is_none());
});

resource!(NotAnOption, vec![SelectFilter::make("kind").options([("bug", "Bug")]).default(["idea"])]);
resource!(
    TwoValues,
    vec![SelectFilter::make("kind").options([("bug", "Bug"), ("idea", "Idea")]).default(["bug", "idea"])]
);
resource!(WithAComma, vec![SelectFilter::make("kind").options([("a,b", "Both")]).default(["a,b"])]);
resource!(NoneWithoutOption, vec![SelectFilter::make("kind").options([("bug", "Bug")]).default(["~none"])]);
resource!(OnARelation, vec![SelectFilter::make("owner_id").default(["1"])]);
resource!(WrongType, vec![DateRangeFilter::make("status").default(true)]);
resource!(PresetsOnASelect, vec![SelectFilter::make("kind").options([("bug", "Bug")]).presets([DateRange::today()])]);

#[test]
#[should_panic(expected = "default `idea` of filter `kind` is not one of its options")]
fn a_select_default_is_one_of_its_options() {
    Registry::new().register::<NotAnOption>();
}

#[test]
#[should_panic(expected = "filter `kind` starts at one option (without a comma), not [\"bug\", \"idea\"]")]
fn a_select_default_is_one_option() {
    Registry::new().register::<TwoValues>();
}

#[test]
#[should_panic(expected = "filter `kind` starts at one option (without a comma)")]
fn a_select_default_has_no_comma() {
    Registry::new().register::<WithAComma>();
}

#[test]
#[should_panic(expected = "default `~none` of filter `kind` is not one of its options")]
fn none_as_default_needs_the_none_option() {
    Registry::new().register::<NoneWithoutOption>();
}

#[test]
#[should_panic(expected = "filter `owner_id` picks records and takes no default")]
fn a_belongs_to_filter_takes_no_default() {
    Registry::new().register::<OnARelation>();
}

#[test]
#[should_panic(expected = "filter `status` (DateRange) cannot start at Bool(true)")]
fn a_default_suits_the_filter_type() {
    Registry::new().register::<WrongType>();
}

#[test]
#[should_panic(expected = "filter `kind` has presets but is not a date range filter")]
fn presets_belong_to_date_range_filters() {
    Registry::new().register::<PresetsOnASelect>();
}

#[test]
#[should_panic(expected = "DateRange::last_days needs at least one day")]
fn last_days_needs_a_day() {
    let _ = DateRange::last_days(0);
}

#[test]
#[should_panic(expected = "DateRange::between: 2026-02-01 is after 2026-01-01")]
fn between_is_ordered() {
    let date = |m| chrono::NaiveDate::from_ymd_opt(2026, m, 1).unwrap();
    let _ = DateRange::between(date(2), date(1));
}

#[test]
fn missing_translations_list_preset_labels() {
    use rustcms_core::i18n::Translator;
    let mut translator = Translator::default();
    translator.add("vi", "").unwrap();
    let panel = AdminPanel {
        brand: "x".into(),
        registry: Registry::new().register::<Presets>().finish(),
        translator: Arc::new(translator),
        settings: Default::default(),
        custom: Arc::new(custom::CustomPanel::empty("/admin")),
        dashboard: Default::default(),
    };
    let missing = panel.missing_translations("vi", &[]);
    assert!(missing.contains(&"Two weeks".to_owned()), "{missing:?}");
}

#[test]
#[should_panic(expected = "is not a year from 0 to 9999")]
fn fixed_days_are_written_with_four_digits() {
    let _ = DateRange::from(chrono::NaiveDate::from_ymd_opt(10000, 1, 1).unwrap());
}

#[test]
#[should_panic(expected = "DateRange::last_days covers at most 36600 days")]
fn last_days_is_bounded() {
    let _ = DateRange::last_days(36_601);
}
