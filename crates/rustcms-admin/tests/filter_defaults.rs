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
        pub done: bool,
        pub due_on: Option<Date>,
        pub sent_at: Option<DateTimeUtc>,
        pub rank: i32,
        pub starts_on: Option<Date>,
        pub ends_on: Option<Date>,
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
        Field::column(C::Done).filterable(),
        Field::column(C::DueOn).filterable(),
        Field::column(C::SentAt).filterable(),
        Field::column(C::Rank).filterable(),
        Field::column(C::StartsOn).filterable(),
        Field::column(C::EndsOn).filterable(),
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
        TernaryFilter::make("done").default(false),
        DateRangeFilter::make("due_on").default(DateRange::this_year()),
    ]
);

resource!(
    Presets,
    vec![
        DateRangeFilter::make("due_on").presets([
            DateRange::last_days(14).label("Two weeks"),
            DateRange::between(
                chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
                chrono::NaiveDate::from_ymd_opt(2026, 3, 31).unwrap()
            ),
        ]),
        DateRangeFilter::make("sent_at").presets([]),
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
resource!(EmptyOption, vec![SelectFilter::make("kind").options([("", "Empty")]).default([""])]);
resource!(PaddedOption, vec![SelectFilter::make("kind").options([(" bug", "Bug")]).default([" bug"])]);
resource!(NotANumber, vec![SelectFilter::make("rank").options([("high", "High")]).default(["high"])]);
resource!(TernaryOnText, vec![TernaryFilter::make("status").default(true)]);
resource!(RangeOnText, vec![DateRangeFilter::make("status").default(DateRange::today())]);
resource!(PresetsOnText, vec![DateRangeFilter::make("status").presets([DateRange::today()])]);
resource!(
    TooManyDefaults,
    vec![
        DateRangeFilter::make("due_on").default(DateRange::this_year()),
        DateRangeFilter::make("sent_at").default(DateRange::this_year()),
        DateRangeFilter::make("starts_on").default(DateRange::today()),
        DateRangeFilter::make("ends_on").default(DateRange::this_week()),
        TernaryFilter::make("done").default(true),
        SelectFilter::make("status").options([("open", "Open")]).default(["open"]),
        SelectFilter::make("kind").options([("bug", "Bug")]).default(["bug"]),
    ]
);
// The same field twice: the panel sends its keys once.
resource!(
    SameFieldTwice,
    vec![
        DateRangeFilter::make("due_on").default(DateRange::this_year()),
        DateRangeFilter::make("due_on").default(DateRange::today()),
        DateRangeFilter::make("sent_at").default(DateRange::this_year()),
        DateRangeFilter::make("sent_at").default(DateRange::today()),
        DateRangeFilter::make("starts_on").default(DateRange::today()),
        DateRangeFilter::make("ends_on").default(DateRange::this_week()),
    ]
);
// One field in a select and a ternary filter: `in` and `eq`, two conditions.
resource!(
    InAndEq,
    vec![
        SelectFilter::make("done").options([("true", "Done")]).default(["true"]),
        TernaryFilter::make("done").default(true),
        DateRangeFilter::make("due_on").default(DateRange::this_year()),
        DateRangeFilter::make("sent_at").default(DateRange::this_year()),
        DateRangeFilter::make("starts_on").default(DateRange::today()),
        DateRangeFilter::make("ends_on").default(DateRange::this_week()),
        SelectFilter::make("kind").options([("bug", "Bug")]).default(["bug"]),
    ]
);
// Integers have no quick ranges.
resource!(RangeOnANumber, vec![DateRangeFilter::make("rank")]);
resource!(PresetsOnASelect, vec![SelectFilter::make("kind").options([("bug", "Bug")]).presets([DateRange::today()])]);

#[test]
#[should_panic(expected = "default `idea` of filter `kind` is not one of its options")]
fn a_select_default_is_one_of_its_options() {
    Registry::new().register::<NotAnOption>();
}

#[test]
#[should_panic(
    expected = "filter `kind` starts at one option (without a comma, not empty or padded), not [\"bug\", \"idea\"]"
)]
fn a_select_default_is_one_option() {
    Registry::new().register::<TwoValues>();
}

#[test]
#[should_panic(expected = "filter `kind` starts at one option (without a comma, not empty or padded)")]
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
#[should_panic(expected = "filter `kind` starts at one option (without a comma, not empty or padded)")]
fn a_select_default_is_not_empty() {
    Registry::new().register::<EmptyOption>();
}

#[test]
#[should_panic(expected = "filter `kind` starts at one option (without a comma, not empty or padded)")]
fn a_select_default_is_not_padded() {
    Registry::new().register::<PaddedOption>();
}

#[test]
#[should_panic(expected = "default `high` of filter `rank` is not a value of its column")]
fn a_select_default_is_a_value_of_its_column() {
    Registry::new().register::<NotANumber>();
}

#[test]
#[should_panic(expected = "filter `status` starts at yes or no but its column is not a boolean")]
fn a_ternary_default_needs_a_boolean_column() {
    Registry::new().register::<TernaryOnText>();
}

#[test]
#[should_panic(expected = "filter `status` starts at a range but its column is not a date or date-time")]
fn a_range_default_needs_a_date_column() {
    Registry::new().register::<RangeOnText>();
}

#[test]
#[should_panic(expected = "filter `status` has presets but its column is not a date or date-time")]
fn presets_need_a_date_column() {
    Registry::new().register::<PresetsOnText>();
}

#[test]
#[should_panic(expected = "filter defaults make 11 conditions, more than the 10 a list request takes")]
fn defaults_fit_in_one_request() {
    Registry::new().register::<TooManyDefaults>();
}

#[test]
#[should_panic(expected = "filter defaults make 11 conditions")]
fn in_and_eq_on_one_field_are_two_conditions() {
    Registry::new().register::<InAndEq>();
}

#[test]
fn a_field_twice_counts_its_conditions_once() {
    Registry::new().register::<SameFieldTwice>();
}

db_test!(only_date_columns_get_quick_ranges, |db: TestDb| async move {
    let filters = filter_schemas(&db, Registry::new().register::<RangeOnANumber>().finish()).await;
    assert!(filters[0].get("presets").is_none(), "{filters}");
});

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
