//! `ImageColumn`: what the schema carries, and declarations that cannot hold
//! refuse to boot.

mod support;

use rustcms_admin::*;
use rustcms_core::Principal;
use rustcms_testing::{TestDb, db_test};
use serde_json::json;
use support::PrincipalExt;

pub mod note {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "image_notes")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i32,
        pub title: String,
        pub cover: Option<Uuid>,
        pub gallery: Option<Json>,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

fn fields() -> Vec<Field> {
    use note::Column as C;
    vec![
        Field::column(C::Title).required().sortable().searchable(),
        Field::column(C::Cover).media().accept(&["image/*"]).sortable(),
        Field::column(C::Gallery).media_list(8),
    ]
}

macro_rules! resource {
    ($name:ident, $columns:expr) => {
        pub struct $name;

        impl Resource for $name {
            type Entity = note::Entity;
            const SLUG: &'static str = "image_notes";

            fn meta() -> ResourceMeta {
                ResourceMeta::new("Note").title("title")
            }

            fn fields() -> Vec<Field> {
                fields()
            }

            fn form() -> Form {
                Form::new().schema(components![FileUpload::make("cover").preview(false), FileUpload::make("gallery")])
            }

            fn table() -> Table {
                Table::new().columns($columns)
            }
        }
    };
}

resource!(
    Notes,
    vec![TextColumn::make("title"), ImageColumn::make("cover"), ImageColumn::make("gallery").size(64).limit(2)]
);

db_test!(the_schema_carries_size_and_limit, |db: TestDb| async move {
    let registry = Registry::new().register::<Notes>().finish();
    let notes = registry.get("image_notes").unwrap();
    let principal = Principal { id: "1".into(), guard: "admin".into(), ..Default::default() };
    let ctx =
        Ctx::new(db.conn().clone(), principal.with(&["image_notes.view_any", "image_notes.view"]), registry.clone());
    let schema = serde_json::to_value(notes.schema(&ctx, SchemaOperation::View, None).await.unwrap()).unwrap();
    let columns = &schema["table"]["columns"];
    assert_eq!(columns[1]["type"], "image");
    assert_eq!(columns[1]["size"], 40);
    // One file: no limit; a picture is neither sorted nor searched.
    assert!(columns[1].get("limit").is_none());
    assert_eq!(columns[1]["sortable"], false);
    assert_eq!((&columns[2]["size"], &columns[2]["limit"]), (&json!(64), &json!(2)));
    assert_eq!(columns[2]["valueType"], "json");
    // As the form's upload: `preview(false)` keeps the images still.
    assert_eq!(columns[1]["preview"], false);
    assert!(columns[2].get("preview").is_none());
});

resource!(NotMedia, vec![ImageColumn::make("title")]);
resource!(TooSmall, vec![ImageColumn::make("cover").size(8)]);
resource!(TooMany, vec![ImageColumn::make("gallery").limit(11)]);
resource!(SizeOnText, vec![TextColumn::make("title").size(40)]);
resource!(LimitOnOne, vec![ImageColumn::make("cover").limit(2)]);
resource!(CountedImage, vec![ImageColumn::make("lines_count").counts("lines")]);
resource!(WithOptions, vec![ImageColumn::make("cover").options([("a", "A")])]);

#[test]
#[should_panic(expected = "image column `title` needs a media() or media_list() field")]
fn an_image_column_shows_a_media_field() {
    Registry::new().register::<NotMedia>();
}

#[test]
#[should_panic(expected = "image column `cover`: size is 16 to 160 pixels")]
fn size_is_bounded() {
    Registry::new().register::<TooSmall>();
}

#[test]
#[should_panic(expected = "image column `gallery`: limit is 1 to 10 images")]
fn limit_is_bounded() {
    Registry::new().register::<TooMany>();
}

#[test]
#[should_panic(expected = "column `title`: size() and limit() need an image column")]
fn size_needs_an_image_column() {
    Registry::new().register::<SizeOnText>();
}

#[test]
#[should_panic(expected = "image column `cover` takes no count, cell, options, raw, color or date format")]
fn an_image_column_takes_no_options() {
    Registry::new().register::<WithOptions>();
}

#[test]
#[should_panic(expected = "image column `cover`: limit() needs a media_list() field")]
fn limit_needs_a_list() {
    Registry::new().register::<LimitOnOne>();
}

#[test]
#[should_panic(expected = "count column `lines_count` is not an image column")]
fn a_count_is_not_an_image_column() {
    Registry::new().register::<CountedImage>();
}

/// The cover is hidden from everyone by a field rule.
pub struct HiddenCover;

impl Resource for HiddenCover {
    type Entity = note::Entity;
    const SLUG: &'static str = "image_notes";

    fn meta() -> ResourceMeta {
        ResourceMeta::new("Note").title("title")
    }

    fn fields() -> Vec<Field> {
        use note::Column as C;
        vec![
            Field::column(C::Title).required(),
            Field::column(C::Cover).media().filterable().readable(|_| false),
            Field::column(C::Gallery).media_list(8),
        ]
    }

    fn table() -> Table {
        Table::new()
            .columns(vec![TextColumn::make("title"), ImageColumn::make("cover"), ImageColumn::make("gallery")])
            .filters(vec![
                SelectFilter::make("cover")
                    .options([("00000000-0000-0000-0000-000000000000", "None")])
                    .default(["00000000-0000-0000-0000-000000000000"]),
            ])
    }
}

db_test!(an_unreadable_field_has_no_image_column_or_default, |db: TestDb| async move {
    let registry = Registry::new().register::<HiddenCover>().finish();
    let notes = registry.get("image_notes").unwrap();
    let principal = Principal { id: "1".into(), guard: "admin".into(), ..Default::default() };
    let ctx =
        Ctx::new(db.conn().clone(), principal.with(&["image_notes.view_any", "image_notes.view"]), registry.clone());
    let schema = serde_json::to_value(notes.schema(&ctx, SchemaOperation::View, None).await.unwrap()).unwrap();
    let columns: Vec<&str> =
        schema["table"]["columns"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
    assert_eq!(columns, ["title", "gallery"], "{schema}");
    assert_eq!(schema["table"]["filters"], json!([]), "{schema}");
});
