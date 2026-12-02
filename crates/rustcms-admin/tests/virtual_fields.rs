//! Virtual fields (ADR 0046): a form's field without a column, drawn by an
//! extension and stored by the application. Part A: declaring them, their
//! schema, and the declarations that refuse to boot.

mod support;

use rustcms_admin::rich_text::{Attr, RichTextNode};
use rustcms_admin::*;
use rustcms_core::AppResult;
use rustcms_testing::{TestDb, db_test};
use sea_orm::DatabaseTransaction;
use serde_json::{Value, json};
use support::{PrincipalExt, admin};

pub mod question {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "questions")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i32,
        pub title: String,
        /// `single` unless sent (a column default the record's checks see).
        #[sea_orm(default_value = "single")]
        pub kind: String,
        pub rows: Option<Json>,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// The application's own table: the answers of a question (no resource).
pub mod answer {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "answers")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i32,
        pub question_id: i32,
        pub position: i32,
        pub text: String,
        pub correct: bool,
        pub note: Option<Json>,
        /// A media file (images only for an `image` question).
        pub file: Option<Uuid>,
    }

    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// The answers of a question: `[{id?, text, correct, note?}]`, in order. A
/// `single` question has exactly one correct answer.
struct Answers;

#[async_trait::async_trait]
impl VirtualField for Answers {
    type Resource = Questions;
    const NAME: &'static str = "answers";
    const WIDGET: &'static str = "acme/answers";
    const DEPENDS_ON: &'static [&'static str] = &["kind"];

    async fn load(_ctx: &Ctx, txn: &DatabaseTransaction, record: &question::Model) -> AppResult<Value> {
        use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder};
        if record.title == "unloadable" {
            return Err(rustcms_core::AppError::internal("cannot load"));
        }
        // A record whose field must never be loaded (relation lists, the history).
        assert_ne!(record.title, "never loaded", "a check of a read loaded the virtual field");
        let rows = answer::Entity::find()
            .filter(answer::Column::QuestionId.eq(record.id))
            .order_by_asc(answer::Column::Position)
            .all(txn)
            .await?;
        Ok(Value::Array(
            rows.into_iter()
                .map(|a| {
                    let mut row = json!({"id": a.id, "text": a.text, "correct": a.correct});
                    if let Some(note) = a.note {
                        row["note"] = note;
                    }
                    if let Some(file) = a.file {
                        row["file"] = json!(file);
                    }
                    row
                })
                .collect(),
        ))
    }

    fn initial(_ctx: &Ctx) -> Value {
        json!([{"text": "", "correct": false}])
    }

    async fn validate(
        _ctx: &Ctx,
        txn: &DatabaseTransaction,
        value: Value,
        written: &Data,
        stored: Option<&question::Model>,
        check: &mut Checker,
    ) -> AppResult<Value> {
        use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
        let Value::Array(items) = value else {
            check.error("", "must be a list");
            return Ok(Value::Null);
        };
        // Ids name answers of this question only.
        let own: Vec<i32> = match stored {
            Some(q) => answer::Entity::find()
                .filter(answer::Column::QuestionId.eq(q.id))
                .all(txn)
                .await?
                .into_iter()
                .map(|a| a.id)
                .collect(),
            None => Vec::new(),
        };
        let mut out = Vec::new();
        let mut correct = 0;
        for (i, item) in items.into_iter().enumerate() {
            let text = item["text"].as_str().unwrap_or_default();
            if text.trim().is_empty() {
                check.error(&format!("{i}.text"), "is required");
            }
            if let Some(id) = item.get("id").filter(|id| !id.is_null())
                && !id.as_i64().is_some_and(|id| own.contains(&(id as i32)))
            {
                check.error(&format!("{i}.id"), "is not an answer of this question");
            }
            if item["correct"] == json!(true) {
                correct += 1;
            }
            let mut row = json!({"id": item.get("id").cloned().unwrap_or(Value::Null), "text": text, "correct": item["correct"] == json!(true)});
            if let Some(note) = item.get("note").filter(|n| !n.is_null()) {
                row["note"] = check.rich_text(&format!("{i}.note"), note).unwrap_or(Value::Null);
            }
            if let Some(file) = item.get("file").and_then(Value::as_str).and_then(|f| f.parse::<uuid::Uuid>().ok()) {
                // What files the question takes depends on its kind.
                let accept: &[&str] = if written.get("kind") == Some(&json!("image")) { &["image/*"] } else { &[] };
                check.media(&format!("{i}.file"), &[file], accept, None);
                row["file"] = json!(file);
            }
            out.push(row);
        }
        if written.get("kind") == Some(&json!("single")) && correct != 1 {
            check.error("", "needs exactly one correct answer");
        }
        Ok(Value::Array(out))
    }

    async fn save(_ctx: &Ctx, txn: &DatabaseTransaction, record: &question::Model, value: Value) -> AppResult<()> {
        use sea_orm::{ActiveModelTrait, ActiveValue::Set, ColumnTrait, EntityTrait, QueryFilter};
        let items = value.as_array().cloned().unwrap_or_default();
        if items.iter().any(|i| i["text"] == json!("boom")) {
            return Err(rustcms_core::AppError::internal("the save failed"));
        }
        let kept: Vec<i32> = items.iter().filter_map(|i| i["id"].as_i64().map(|id| id as i32)).collect();
        answer::Entity::delete_many()
            .filter(answer::Column::QuestionId.eq(record.id))
            .filter(answer::Column::Id.is_not_in(kept))
            .exec(txn)
            .await?;
        for (position, item) in items.iter().enumerate() {
            let note = item.get("note").filter(|n| !n.is_null()).cloned();
            let mut row = answer::ActiveModel {
                question_id: Set(record.id),
                position: Set(position as i32),
                text: Set(item["text"].as_str().unwrap_or_default().to_owned()),
                correct: Set(item["correct"] == json!(true)),
                note: Set(note),
                file: Set(item["file"].as_str().and_then(|f| f.parse().ok())),
                ..Default::default()
            };
            match item["id"].as_i64() {
                Some(id) => {
                    row.id = Set(id as i32);
                    row.update(txn).await?;
                }
                None => {
                    row.insert(txn).await?;
                }
            }
        }
        Ok(())
    }

    async fn delete(_ctx: &Ctx, txn: &DatabaseTransaction, record: &question::Model) -> AppResult<()> {
        use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
        answer::Entity::delete_many().filter(answer::Column::QuestionId.eq(record.id)).exec(txn).await?;
        Ok(())
    }
}

struct Questions;

#[async_trait::async_trait]
impl Resource for Questions {
    type Entity = question::Entity;
    const SLUG: &'static str = "questions";

    fn meta() -> ResourceMeta {
        ResourceMeta::new("Question")
    }

    fn fields() -> Vec<Field> {
        vec![Field::column(question::Column::Title).required(), Field::column(question::Column::Kind)]
    }

    fn form() -> Form {
        Form::new().schema(components![
            TextInput::make("title"),
            TextInput::make("kind"),
            // Open questions have no answers.
            VirtualInput::make("answers").help("One per line").column_span(2).shown_when(when("kind").ne("open")),
        ])
    }

    fn virtual_fields() -> Vec<Virtual<Self>> {
        vec![
            Virtual::of::<Answers>()
                .label("Answers")
                .required()
                .rich_nodes(["app.blank"])
                .collection("questions")
                .updatable(|ctx| ctx.can("questions.answers")),
        ]
    }

    /// A hook that changes the kind (as an application's own rule might).
    async fn mutate_before_update(
        _ctx: &Ctx,
        _txn: &DatabaseTransaction,
        _record: &question::Model,
        mut data: Data,
    ) -> AppResult<Data> {
        if data.get("title") == Some(&json!("make it single")) {
            data.insert("kind".into(), json!("single"));
        }
        Ok(data)
    }

    async fn after_save(_ctx: &Ctx, _txn: &DatabaseTransaction, record: &question::Model) -> AppResult<()> {
        if record.title == "fail after" {
            return Err(rustcms_core::AppError::internal("after_save failed"));
        }
        Ok(())
    }
}

fn registry() -> std::sync::Arc<Registry> {
    Registry::new()
        .media_collection("questions", "Questions")
        .rich_text_node(RichTextNode::inline_atom("app.blank").label("Blank").attr("n", Attr::integer()))
        .register::<Questions>()
        .finish()
}

/// The input named `name` in a schema's form.
fn input<'a>(schema: &'a Value, name: &str) -> Option<&'a Value> {
    schema["form"]["components"].as_array()?.iter().find(|c| c["name"] == json!(name))
}

db_test!(virtual_fields_are_inputs_of_their_own_kind, |db: TestDb| async move {
    let registry = registry();
    let ctx = Ctx::new(db.conn().clone(), admin(), registry.clone());
    let questions = registry.get("questions").unwrap().clone();

    let create = serde_json::to_value(questions.schema(&ctx, SchemaOperation::Create, None).await.unwrap()).unwrap();
    assert_eq!(create["vocabularyVersion"], json!(28));
    let answers = input(&create, "answers").expect("the virtual field is in the create form");
    assert_eq!(answers["type"], json!("virtual"));
    assert_eq!(answers["widget"], json!("acme/answers"));
    assert_eq!(answers["label"], json!("Answers"));
    assert_eq!(answers["help"], json!("One per line"));
    assert_eq!(answers["columnSpan"], json!(2));
    assert_eq!(answers["valueType"], json!("json"));
    assert_eq!(answers["rules"], json!([{"rule": "required"}]));
    // The create form starts from `initial`.
    assert_eq!(answers["default"], json!([{"text": "", "correct": false}]));
    // Its editor takes exactly the declared nodes; uploads go to its collection.
    assert_eq!(answers["richNodes"][0]["name"], json!("app.blank"));
    assert_eq!(answers["collection"], json!("questions"));
    assert_eq!(answers["disabled"], json!(false));

    let view = serde_json::to_value(questions.schema(&ctx, SchemaOperation::View, None).await.unwrap()).unwrap();
    let shown = view["form"]["components"].as_array().unwrap().iter().find(|c| c["name"] == json!("answers"));
    if let Some(shown) = shown {
        assert_eq!(shown["disabled"], json!(true));
        assert!(shown.get("default").is_none());
        // Never an upload target where it cannot change.
        assert!(shown.get("collection").is_none());
    }
});

db_test!(virtual_fields_follow_their_own_rules, |db: TestDb| async move {
    let registry = registry();
    // Everyone may view and create; updating it needs `questions.answers`.
    let editor = rustcms_core::Principal { id: "7".into(), guard: "admin".into(), ..Default::default() }.with(&[
        "questions.view_any",
        "questions.view",
        "questions.create",
        "questions.update",
    ]);
    let ctx = Ctx::new(db.conn().clone(), editor, registry.clone());
    let questions = registry.get("questions").unwrap().clone();
    let create = serde_json::to_value(questions.schema(&ctx, SchemaOperation::Create, None).await.unwrap()).unwrap();
    assert_eq!(input(&create, "answers").unwrap()["disabled"], json!(false));
    let edit = serde_json::to_value(questions.schema(&ctx, SchemaOperation::Edit, None).await.unwrap()).unwrap();
    let answers = input(&edit, "answers").expect("readable: shown");
    assert_eq!(answers["disabled"], json!(true));
    // Disabled: not required, no upload target.
    assert_eq!(answers["rules"], json!([]));
    assert!(answers.get("collection").is_none());
    assert!(answers.get("default").is_none());
});

/// A resource on `question` whose form and virtual fields are given.
macro_rules! bad {
    ($name:ident, $expected:literal, form: $form:expr, virtuals: $virtuals:expr) => {
        struct Bad;
        impl Resource for Bad {
            type Entity = question::Entity;
            const SLUG: &'static str = "bad";
            fn meta() -> ResourceMeta {
                ResourceMeta::new("Bad")
            }
            fn fields() -> Vec<Field> {
                vec![
                    Field::column(question::Column::Title),
                    Field::column(question::Column::Kind),
                    Field::column(question::Column::Rows),
                ]
            }
            fn form() -> Form {
                $form
            }
            fn virtual_fields() -> Vec<Virtual<Self>> {
                $virtuals
            }
        }

        #[test]
        #[should_panic(expected = $expected)]
        fn $name() {
            Registry::new()
                .media_collection("questions", "Questions")
                .rich_text_node(RichTextNode::inline_atom("app.blank").attr("n", Attr::integer()))
                .register::<Bad>()
                .finish();
        }
    };
}

/// A handler for `Bad` with a given name, widget and dependencies.
macro_rules! handler {
    ($ty:ident, $name:literal, $widget:literal, [$($dep:literal),*]) => {
        struct $ty;
        #[async_trait::async_trait]
        impl VirtualField for $ty {
            type Resource = Bad;
            const NAME: &'static str = $name;
            const WIDGET: &'static str = $widget;
            const DEPENDS_ON: &'static [&'static str] = &[$($dep),*];
            async fn load(_: &Ctx, _: &DatabaseTransaction, _: &question::Model) -> AppResult<Value> {
                Ok(Value::Null)
            }
            async fn validate(
                _: &Ctx, _: &DatabaseTransaction, value: Value, _: &Data, _: Option<&question::Model>, _: &mut Checker,
            ) -> AppResult<Value> {
                Ok(value)
            }
            async fn save(_: &Ctx, _: &DatabaseTransaction, _: &question::Model, _: Value) -> AppResult<()> {
                Ok(())
            }
        }
    };
}

mod boot {
    use super::*;

    mod clash_with_field {
        use super::*;
        handler!(V, "title", "acme/v", []);
        bad!(refused, "shares its name with a field", form: Form::new(), virtuals: vec![Virtual::of::<V>()]);
    }

    mod bad_name {
        use super::*;
        handler!(V, "Answers", "acme/v", []);
        bad!(refused, "needs a name of `[a-z][a-z0-9_]*`", form: Form::new(), virtuals: vec![Virtual::of::<V>()]);
    }

    mod twice {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(refused, "declared twice", form: Form::new(), virtuals: vec![Virtual::of::<V>(), Virtual::of::<V>()]);
    }

    mod bad_widget {
        use super::*;
        handler!(V, "answers", "Answers", []);
        bad!(refused, "invalid widget `Answers`", form: Form::new(), virtuals: vec![Virtual::of::<V>()]);
    }

    mod depends_on_unknown {
        use super::*;
        handler!(V, "answers", "acme/v", ["type"]);
        bad!(refused, "depends on `type`, which is not a field", form: Form::new(), virtuals: vec![Virtual::of::<V>()]);
    }

    mod unknown_input {
        use super::*;
        bad!(
            refused,
            "VirtualInput `answers` is not a virtual field",
            form: Form::new().schema(components![TextInput::make("title"), VirtualInput::make("answers")]),
            virtuals: Vec::new()
        );
    }

    mod placed_twice {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "VirtualInput `answers` appears twice",
            form: Form::new().schema(components![VirtualInput::make("answers"), VirtualInput::make("answers")]),
            virtuals: vec![Virtual::of::<V>()]
        );
    }

    mod placed_as_a_column_input {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "names a virtual field: place it with `VirtualInput::make`",
            form: Form::new().schema(components![TextInput::make("answers")]),
            virtuals: vec![Virtual::of::<V>()]
        );
    }

    mod with_options {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "VirtualInput `answers` takes no options",
            form: Form::new().schema(components![VirtualInput::make("answers").options([("a", "A")])]),
            virtuals: vec![Virtual::of::<V>()]
        );
    }

    mod not_placed {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "virtual field `answers` is not in the form",
            form: Form::new().schema(components![TextInput::make("title")]),
            virtuals: vec![Virtual::of::<V>()]
        );
    }

    mod required_on_the_input {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "VirtualInput `answers` takes no options",
            form: Form::new().schema(components![VirtualInput::make("answers").required()]),
            virtuals: vec![Virtual::of::<V>()]
        );
    }

    mod undeclared_node {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "accepts the rich text node `app.unknown`, which is not declared",
            form: Form::new(),
            virtuals: vec![Virtual::of::<V>().rich_nodes(["app.unknown"])]
        );
    }

    mod undeclared_collection {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "uses the media collection `nope`, which is not declared",
            form: Form::new(),
            virtuals: vec![Virtual::of::<V>().collection("nope")]
        );
    }

    mod in_a_row {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "virtual fields cannot be in a row",
            form: Form::new().schema(components![VirtualInput::make("answers"),
                Repeater::make("rows").schema(components![VirtualInput::make("answers")])]),
            virtuals: vec![Virtual::of::<V>()]
        );
    }

    mod condition_on_it {
        use super::*;
        handler!(V, "answers", "acme/v", []);
        bad!(
            refused,
            "the condition of `title` names `answers`, whose value conditions cannot read",
            form: Form::new().schema(components![
                VirtualInput::make("answers"),
                TextInput::make("title").shown_when(when("answers").filled()),
            ]),
            virtuals: vec![Virtual::of::<V>()]
        );
    }
}

/// A generated form places the virtual fields at its end.
mod generated {
    use super::*;

    struct Plain;
    struct PlainAnswers;

    #[async_trait::async_trait]
    impl VirtualField for PlainAnswers {
        type Resource = Plain;
        const NAME: &'static str = "answers";
        const WIDGET: &'static str = "acme/answers";
        async fn load(_: &Ctx, _: &DatabaseTransaction, _: &question::Model) -> AppResult<Value> {
            Ok(Value::Null)
        }
        async fn validate(
            _: &Ctx,
            _: &DatabaseTransaction,
            value: Value,
            _: &Data,
            _: Option<&question::Model>,
            _: &mut Checker,
        ) -> AppResult<Value> {
            Ok(value)
        }
        async fn save(_: &Ctx, _: &DatabaseTransaction, _: &question::Model, _: Value) -> AppResult<()> {
            Ok(())
        }
    }

    impl Resource for Plain {
        type Entity = question::Entity;
        const SLUG: &'static str = "plain";
        fn meta() -> ResourceMeta {
            ResourceMeta::new("Plain")
        }
        fn fields() -> Vec<Field> {
            vec![Field::column(question::Column::Title)]
        }
        fn virtual_fields() -> Vec<Virtual<Self>> {
            vec![Virtual::of::<PlainAnswers>()]
        }
    }

    db_test!(a_generated_view_page_draws_them_with_a_custom_entry, |db: TestDb| async move {
        let registry = Registry::new().register::<Plain>().finish();
        let ctx = Ctx::new(db.conn().clone(), admin(), registry.clone());
        let plain = registry.get("plain").unwrap().clone();
        let backend = db.conn().get_database_backend();
        rustcms_testing::create_table(
            db.conn(),
            &sea_orm::Schema::new(backend).create_table_from_entity(question::Entity),
        )
        .await;
        rustcms_testing::create_table(
            db.conn(),
            &sea_orm::Schema::new(backend)
                .create_table_from_entity(rustcms_core::models::audit_log::Entity)
                .if_not_exists()
                .to_owned(),
        )
        .await;
        // A record's view page (lists ask for `view` without one).
        use sea_orm::{ActiveModelTrait, ActiveValue::Set};
        let record = question::ActiveModel {
            title: Set("Q".into()),
            kind: Set("multi".into()),
            rows: Set(None),
            ..Default::default()
        }
        .insert(db.conn())
        .await
        .unwrap();
        let key = record.id.to_string();
        let schema =
            serde_json::to_value(plain.schema(&ctx, SchemaOperation::View, Some(&key)).await.unwrap()).unwrap();
        let entry = schema["infolist"]["components"]
            .as_array()
            .unwrap_or_else(|| panic!("{:?}", schema.as_object().unwrap().keys().collect::<Vec<_>>()))
            .iter()
            .find(|c| c["name"] == json!("answers"))
            .unwrap();
        assert_eq!(entry["type"], json!("custom_entry"));
        assert_eq!(entry["widget"], json!("acme/answers"));
    });

    db_test!(virtual_fields_end_a_generated_form, |db: TestDb| async move {
        let registry = Registry::new().register::<Plain>().finish();
        let ctx = Ctx::new(db.conn().clone(), admin(), registry.clone());
        let plain = registry.get("plain").unwrap().clone();
        let schema = serde_json::to_value(plain.schema(&ctx, SchemaOperation::Create, None).await.unwrap()).unwrap();
        let names: Vec<&Value> = schema["form"]["components"].as_array().unwrap().iter().map(|c| &c["name"]).collect();
        assert_eq!(names, [&json!("title"), &json!("answers")]);
        // Without a label: the name, humanized.
        assert_eq!(input(&schema, "answers").unwrap()["label"], json!("Answers"));
    });
}

// Part C: the save pipeline.

/// The questions resource on `db`, with its tables.
async fn questions(db: &TestDb) -> (Ctx, std::sync::Arc<dyn DynResource>) {
    use sea_orm::Schema;
    let backend = db.conn().get_database_backend();
    let schema = Schema::new(backend);
    rustcms_testing::create_table(db.conn(), &schema.create_table_from_entity(question::Entity)).await;
    rustcms_testing::create_table(db.conn(), &schema.create_table_from_entity(answer::Entity)).await;
    rustcms_testing::create_table(db.conn(), &schema.create_table_from_entity(rustcms_admin::media::entity::Entity))
        .await;
    rustcms_testing::create_table(
        db.conn(),
        &schema.create_table_from_entity(rustcms_core::models::audit_log::Entity).if_not_exists().to_owned(),
    )
    .await;
    let registry = registry();
    let ctx = Ctx::new(db.conn().clone(), admin(), registry.clone());
    (ctx, registry.get("questions").unwrap().clone())
}

fn data(value: Value) -> Data {
    value.as_object().expect("object").clone()
}

/// The stored answers of question `id`: `(text, correct)` in order.
async fn stored(db: &TestDb, id: &str) -> Vec<(String, bool)> {
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder};
    answer::Entity::find()
        .filter(answer::Column::QuestionId.eq(id.parse::<i32>().unwrap()))
        .order_by_asc(answer::Column::Position)
        .all(db.conn())
        .await
        .unwrap()
        .into_iter()
        .map(|a| (a.text, a.correct))
        .collect()
}

/// Ids of question `id`'s stored answers, in order.
async fn ids(db: &TestDb, id: &str) -> Vec<i32> {
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder};
    answer::Entity::find()
        .filter(answer::Column::QuestionId.eq(id.parse::<i32>().unwrap()))
        .order_by_asc(answer::Column::Position)
        .all(db.conn())
        .await
        .unwrap()
        .into_iter()
        .map(|a| a.id)
        .collect()
}

fn errors(err: rustcms_core::AppError) -> Vec<(String, Vec<String>)> {
    match err {
        rustcms_core::AppError::Validation(v) => v.errors.into_iter().collect(),
        other => panic!("expected a validation error, got {other:?}"),
    }
}

fn pair(path: &str, message: &str) -> (String, Vec<String>) {
    (path.to_owned(), vec![message.to_owned()])
}

db_test!(a_record_and_its_virtual_field_are_saved_together, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(
            &ctx,
            data(json!({"title": "Q", "kind": "single", "answers": [
                {"text": "A", "correct": true},
                {"text": "B", "correct": false},
            ]})),
        )
        .await
        .unwrap();
    assert_eq!(stored(&db, &q.key).await, [("A".to_owned(), true), ("B".to_owned(), false)]);

    // Edited, removed and added in one save: ids name the rows kept.
    let [a, _b] = ids(&db, &q.key).await[..] else { panic!() };
    questions
        .update(
            &ctx,
            &q.key,
            data(json!({"answers": [{"id": a, "text": "A2", "correct": true}, {"text": "C", "correct": false}]})),
        )
        .await
        .unwrap();
    assert_eq!(stored(&db, &q.key).await, [("A2".to_owned(), true), ("C".to_owned(), false)]);
    assert_eq!(ids(&db, &q.key).await[0], a);

    // Not sent: left as it is.
    questions.update(&ctx, &q.key, data(json!({"title": "Q2"}))).await.unwrap();
    assert_eq!(stored(&db, &q.key).await.len(), 2);
});

db_test!(a_virtual_field_is_checked_after_the_hooks_with_errors_by_path, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    // Errors under the field's parts; nothing written.
    let err = questions
        .create(
            &ctx,
            data(json!({"title": "Q", "kind": "single", "answers": [
                {"text": "A", "correct": true},
                {"text": " ", "correct": true},
            ]})),
        )
        .await
        .unwrap_err();
    assert_eq!(
        errors(err),
        [pair("answers", "needs exactly one correct answer"), pair("answers.1.text", "is required")]
    );
    use sea_orm::{EntityTrait, PaginatorTrait};
    assert_eq!(question::Entity::find().count(db.conn()).await.unwrap(), 0);
    // Required: sent `null`, or left out on create.
    let err = questions.create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": null}))).await.unwrap_err();
    assert_eq!(errors(err), [pair("answers", "is required")]);
    let err = questions.create(&ctx, data(json!({"title": "Q", "kind": "multi"}))).await.unwrap_err();
    assert_eq!(errors(err), [pair("answers", "is required")]);
    // Hidden by the conditions (an open question): dropped, not required.
    let open = questions
        .create(&ctx, data(json!({"title": "Open", "kind": "open", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    assert!(stored(&db, &open.key).await.is_empty());
});

db_test!(ids_in_the_value_name_rows_of_this_record_only, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let one = questions
        .create(&ctx, data(json!({"title": "One", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    let two = questions
        .create(&ctx, data(json!({"title": "Two", "kind": "multi", "answers": [{"text": "X", "correct": true}]})))
        .await
        .unwrap();
    let theirs = ids(&db, &two.key).await[0];
    let err = questions
        .update(&ctx, &one.key, data(json!({"answers": [{"id": theirs, "text": "stolen", "correct": true}]})))
        .await
        .unwrap_err();
    assert_eq!(errors(err), [pair("answers.0.id", "is not an answer of this question")]);
    assert_eq!(stored(&db, &two.key).await, [("X".to_owned(), true)]);
});

db_test!(a_dependency_change_rechecks_the_stored_value, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(
            &ctx,
            data(json!({"title": "Q", "kind": "multi", "answers": [
                {"text": "A", "correct": true},
                {"text": "B", "correct": true},
            ]})),
        )
        .await
        .unwrap();
    // Two correct answers no longer fit a `single` question: one generic error.
    let err = questions.update(&ctx, &q.key, data(json!({"kind": "single"}))).await.unwrap_err();
    assert_eq!(errors(err), [pair("answers", "no longer fits this record: edit it")]);
    // Sent with the change: checked as sent.
    let [a, b] = ids(&db, &q.key).await[..] else { panic!() };
    questions
        .update(
            &ctx,
            &q.key,
            data(json!({"kind": "single", "answers": [
                {"id": a, "text": "A", "correct": true},
                {"id": b, "text": "B", "correct": false},
            ]})),
        )
        .await
        .unwrap();
    // Shown again (open → multi) and empty: required.
    questions.update(&ctx, &q.key, data(json!({"kind": "open", "answers": []}))).await.unwrap();
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    answer::Entity::delete_many()
        .filter(answer::Column::QuestionId.eq(q.key.parse::<i32>().unwrap()))
        .exec(db.conn())
        .await
        .unwrap();
    questions.update(&ctx, &q.key, data(json!({"kind": "multi"}))).await.unwrap();
});

db_test!(any_failure_rolls_the_whole_save_back, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    // The handler's save fails: the record's change goes too.
    questions
        .update(&ctx, &q.key, data(json!({"title": "changed", "answers": [{"text": "boom", "correct": true}]})))
        .await
        .unwrap_err();
    let row = questions.find(&ctx, &q.key).await.unwrap();
    assert_eq!(row.data["title"], json!("Q"));
    assert_eq!(stored(&db, &q.key).await, [("A".to_owned(), true)]);
    // `after_save` fails: the virtual field's writes go too.
    questions
        .update(&ctx, &q.key, data(json!({"title": "fail after", "answers": [{"text": "Z", "correct": true}]})))
        .await
        .unwrap_err();
    assert_eq!(stored(&db, &q.key).await, [("A".to_owned(), true)]);
});

db_test!(rich_text_in_the_value_goes_through_the_core, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let doc = json!({"type": "doc", "version": 3, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x"}]}]});
    let q = questions
        .create(
            &ctx,
            data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true, "note": doc}]})),
        )
        .await
        .unwrap();
    // Stored in the lowest version it needs.
    use sea_orm::EntityTrait;
    let note = answer::Entity::find().one(db.conn()).await.unwrap().unwrap().note.unwrap();
    assert_eq!(note["version"], json!(1));
    // A node the field does not accept: refused under its path.
    let bad =
        json!({"type": "doc", "version": 3, "content": [{"type": "paragraph", "content": [{"type": "app.other"}]}]});
    let err = questions
        .update(&ctx, &q.key, data(json!({"answers": [{"text": "A", "correct": true, "note": bad}]})))
        .await
        .unwrap_err();
    assert_eq!(errors(err)[0].0, "answers.0.note");
});

db_test!(who_may_write_it_is_its_own_rule, |db: TestDb| async move {
    let (admin_ctx, questions) = questions(&db).await;
    let q = questions
        .create(&admin_ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    // May update questions, not their answers (`questions.answers`).
    let editor = rustcms_core::Principal { id: "7".into(), guard: "admin".into(), ..Default::default() }.with(&[
        "questions.view_any",
        "questions.view",
        "questions.update",
    ]);
    let ctx = Ctx::new(db.conn().clone(), editor, admin_ctx.registry.clone());
    let err = questions.update(&ctx, &q.key, data(json!({"answers": []}))).await.unwrap_err();
    assert_eq!(errors(err), [pair("answers", "is not allowed")]);
    questions.update(&ctx, &q.key, data(json!({"title": "Q2"}))).await.unwrap();
});

db_test!(deleting_the_record_deletes_what_the_field_stored, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    questions.delete(&ctx, &q.key).await.unwrap();
    assert!(stored(&db, &q.key).await.is_empty());
});

// Part D: reading.

db_test!(one_record_carries_its_virtual_fields_lists_do_not, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let created = questions
        .create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    // The response after the write: loaded, as the form reopens with it.
    let a = ids(&db, &created.key).await[0];
    assert_eq!(created.data["answers"], json!([{"id": a, "text": "A", "correct": true}]));
    assert!(created.unloaded.is_empty());
    let found = questions.find(&ctx, &created.key).await.unwrap();
    assert_eq!(found.data["answers"], created.data["answers"]);
    // Lists never load them.
    let page = questions.list(&ctx, &ListQuery::default()).await.unwrap();
    assert!(page.data[0].data.get("answers").is_none());
});

db_test!(the_checks_of_a_read_load_nothing, |db: TestDb| async move {
    use sea_orm::{ActiveModelTrait, ActiveValue::Set};
    let (ctx, questions) = questions(&db).await;
    let created = questions
        .create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    let id = created.key.parse::<i32>().unwrap();
    question::ActiveModel { id: Set(id), title: Set("never loaded".into()), ..Default::default() }
        .update(db.conn())
        .await
        .unwrap();
    // A relation list or link checks the parent as a read does, without its virtual fields.
    assert_eq!(questions.visible_key(&ctx, &created.key).await.unwrap(), created.key);
    assert_eq!(questions.find_key(&ctx, &created.key).await.unwrap(), created.key);
});

db_test!(a_failing_load_leaves_the_field_out_and_says_so, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let created = questions
        .create(
            &ctx,
            data(json!({"title": "unloadable", "kind": "multi", "answers": [{"text": "A", "correct": true}]})),
        )
        .await
        .unwrap();
    // The write committed; the response says the field was not loaded.
    assert!(created.data.get("answers").is_none());
    assert_eq!(created.unloaded, ["answers"]);
    assert_eq!(stored(&db, &created.key).await.len(), 1);
    let found = questions.find(&ctx, &created.key).await.unwrap();
    assert_eq!(found.unloaded, ["answers"]);
    assert_eq!(serde_json::to_value(&found).unwrap()["unloaded"], json!(["answers"]));
});

// Part E: audit.

/// The audit entries of question `key`: `(event, changes)`, oldest first.
async fn history(db: &TestDb, key: &str) -> Vec<(String, Value)> {
    use rustcms_core::models::audit_log;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder};
    audit_log::Entity::find()
        .filter(audit_log::Column::SubjectType.eq("questions"))
        .filter(audit_log::Column::SubjectKey.eq(key))
        .order_by_asc(audit_log::Column::Id)
        .all(db.conn())
        .await
        .unwrap()
        .into_iter()
        .map(|e| (e.event, e.changes.unwrap_or(Value::Null)))
        .collect()
}

db_test!(a_virtual_field_is_logged_as_size_and_digest_when_it_changes, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(
            &ctx,
            data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "secret answer", "correct": true}]})),
        )
        .await
        .unwrap();
    let a = ids(&db, &q.key).await[0];
    // Sent again unchanged: nothing logged.
    questions
        .update(&ctx, &q.key, data(json!({"answers": [{"id": a, "text": "secret answer", "correct": true}]})))
        .await
        .unwrap();
    // Changed: logged, never its content.
    questions
        .update(&ctx, &q.key, data(json!({"answers": [{"id": a, "text": "other", "correct": true}]})))
        .await
        .unwrap();
    let entries = history(&db, &q.key).await;
    let events: Vec<&str> = entries.iter().map(|(e, _)| e.as_str()).collect();
    assert_eq!(events, ["created", "updated"]);
    let change = &entries[1].1["answers"];
    assert_eq!(change[0]["virtual"], json!(true));
    assert_ne!(change[0]["digest"], change[1]["digest"]);
    assert!(!entries.iter().any(|(_, c)| c.to_string().contains("secret answer") || c.to_string().contains("other")));
});

db_test!(other_writers_lock_the_record_first, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    let txn = sea_orm::TransactionTrait::begin(db.conn()).await.unwrap();
    ctx.lock_record::<Questions>(&txn, &q.key).await.unwrap();
    let missing = ctx.lock_record::<Questions>(&txn, "999").await.unwrap_err();
    assert!(matches!(missing, rustcms_core::AppError::NotFound), "{missing:?}");
    txn.rollback().await.unwrap();
});

db_test!(a_hook_changing_a_dependency_rechecks_the_stored_value, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(
            &ctx,
            data(json!({"title": "Q", "kind": "multi", "answers": [
                {"text": "A", "correct": true},
                {"text": "B", "correct": true},
            ]})),
        )
        .await
        .unwrap();
    // The request does not touch `kind`; the hook does: the stored answers are checked.
    let err = questions.update(&ctx, &q.key, data(json!({"title": "make it single"}))).await.unwrap_err();
    assert_eq!(errors(err), [pair("answers", "no longer fits this record: edit it")]);
});

mod relation_clash {
    use super::*;
    handler!(V, "answers", "acme/v", []);

    struct Bad;
    impl Resource for Bad {
        type Entity = question::Entity;
        const SLUG: &'static str = "bad";
        fn meta() -> ResourceMeta {
            ResourceMeta::new("Bad")
        }
        fn fields() -> Vec<Field> {
            vec![Field::column(question::Column::Title), Field::column(question::Column::Kind)]
        }
        fn relations() -> Vec<Relation> {
            vec![Relation::has_many("answers", "questions", "kind")]
        }
        fn virtual_fields() -> Vec<Virtual<Self>> {
            vec![Virtual::of::<V>()]
        }
    }

    #[test]
    #[should_panic(expected = "virtual field `answers` shares its name with a relation")]
    fn refused() {
        let _ = Registry::new().register::<Bad>();
    }
}

db_test!(only_a_user_who_may_write_it_is_held_to_it, |db: TestDb| async move {
    let (admin_ctx, questions) = questions(&db).await;
    // An open question: no answers (hidden, not required).
    let q = questions.create(&admin_ctx, data(json!({"title": "Q", "kind": "open"}))).await.unwrap();
    // An editor who may not write answers shows them (open → multi): not blocked by `required`.
    let editor = rustcms_core::Principal { id: "7".into(), guard: "admin".into(), ..Default::default() }.with(&[
        "questions.view_any",
        "questions.view",
        "questions.update",
    ]);
    let ctx = Ctx::new(db.conn().clone(), editor, admin_ctx.registry.clone());
    questions.update(&ctx, &q.key, data(json!({"kind": "multi"}))).await.unwrap();
});

db_test!(a_create_is_checked_against_the_columns_defaults, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    // `kind` not sent: the column's default (`single`) is what is written, and checked.
    let err = questions
        .create(
            &ctx,
            data(json!({"title": "Q", "answers": [{"text": "A", "correct": true}, {"text": "B", "correct": true}]})),
        )
        .await
        .unwrap_err();
    assert_eq!(errors(err), [pair("answers", "needs exactly one correct answer")]);
    use sea_orm::{EntityTrait, PaginatorTrait};
    assert_eq!(question::Entity::find().count(db.conn()).await.unwrap(), 0);
    let q =
        questions.create(&ctx, data(json!({"title": "Q", "answers": [{"text": "A", "correct": true}]}))).await.unwrap();
    assert_eq!(q.data["kind"], json!("single"));
});

db_test!(a_change_is_logged_even_when_the_value_before_could_not_be_loaded, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(
            &ctx,
            data(json!({"title": "unloadable", "kind": "multi", "answers": [{"text": "A", "correct": true}]})),
        )
        .await
        .unwrap();
    // Only the virtual field changes, and `load` fails: the save is still logged.
    questions.update(&ctx, &q.key, data(json!({"answers": [{"text": "B", "correct": true}]}))).await.unwrap();
    let entries = history(&db, &q.key).await;
    let events: Vec<&str> = entries.iter().map(|(e, _)| e.as_str()).collect();
    assert_eq!(events, ["created", "updated"]);
    let change = &entries[1].1["answers"];
    assert_eq!(change[0]["unloaded"], json!(true));
    assert!(change[1]["digest"].is_string(), "{change}");
});

db_test!(virtual_fields_contract, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    // The server↔SPA contract of a virtual field (vocabulary 28): its input, a
    // record carrying its value, and one that could not load it.
    let edit = questions.schema(&ctx, SchemaOperation::Edit, Some(&q.key)).await.unwrap();
    let mut record = serde_json::to_value(questions.find(&ctx, &q.key).await.unwrap()).unwrap();
    record["data"]["answers"][0]["id"] = json!(1);
    let unloaded = questions
        .create(
            &ctx,
            data(json!({"title": "unloadable", "kind": "multi", "answers": [{"text": "A", "correct": true}]})),
        )
        .await
        .unwrap();
    if db.backend() == rustcms_testing::Backend::Sqlite {
        support::contract("virtual.schema.edit.json", &serde_json::to_value(&edit).unwrap());
        support::contract("virtual.record.json", &record);
        support::contract("virtual.record-unloaded.json", &serde_json::to_value(&unloaded).unwrap());
    }
});

/// A media row of `mime`, as the library stores it.
async fn media_file(db: &TestDb, mime: &str) -> uuid::Uuid {
    use sea_orm::{ActiveModelTrait, ActiveValue::Set};
    let id = uuid::Uuid::now_v7();
    rustcms_admin::media::entity::ActiveModel {
        id: Set(id),
        disk: Set("local".into()),
        key: Set(format!("media/{id}")),
        name: Set("f".into()),
        mime: Set(mime.into()),
        size: Set(3),
        sha256: Set("0".repeat(64)),
        width: Set(None),
        height: Set(None),
        alt: Set(None),
        collection: Set(None),
        owner_id: Set(1),
        created_at: Set(chrono::Utc::now()),
        deleted_at: Set(None),
    }
    .insert(db.conn())
    .await
    .unwrap();
    id
}

db_test!(a_dependency_change_rechecks_the_stored_files_too, |db: TestDb| async move {
    let (ctx, questions) = questions(&db).await;
    let q = questions
        .create(&ctx, data(json!({"title": "Q", "kind": "multi", "answers": [{"text": "A", "correct": true}]})))
        .await
        .unwrap();
    // A PDF stored with the answer (any file fits a `multi` question).
    let pdf = media_file(&db, "application/pdf").await;
    use sea_orm::{ActiveValue::Set, ColumnTrait, EntityTrait, QueryFilter};
    answer::Entity::update_many()
        .set(answer::ActiveModel { file: Set(Some(pdf)), ..Default::default() })
        .filter(answer::Column::QuestionId.eq(q.key.parse::<i32>().unwrap()))
        .exec(db.conn())
        .await
        .unwrap();
    // An `image` question takes images only: the stored PDF no longer fits.
    let err = questions.update(&ctx, &q.key, data(json!({"kind": "image"}))).await.unwrap_err();
    assert_eq!(errors(err), [pair("answers", "no longer fits this record: edit it")]);
    // An image does.
    let png = media_file(&db, "image/png").await;
    answer::Entity::update_many()
        .set(answer::ActiveModel { file: Set(Some(png)), ..Default::default() })
        .filter(answer::Column::QuestionId.eq(q.key.parse::<i32>().unwrap()))
        .exec(db.conn())
        .await
        .unwrap();
    questions.update(&ctx, &q.key, data(json!({"kind": "image"}))).await.unwrap();
});
