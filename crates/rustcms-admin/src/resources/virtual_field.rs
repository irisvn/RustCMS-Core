//! Virtual fields (ADR 0046): a field of a record's form that has no column,
//! drawn by an extension (`registerField`) and stored by the application in
//! its own tables, inside the record's save.
//!
//! The application writes a [`VirtualField`] handler (`load`, `validate`,
//! `save`, `delete`) and declares it with [`Virtual::of`] in
//! [`Resource::virtual_fields`]; the form
//! places it with [`VirtualInput`](crate::VirtualInput). The engine calls the
//! handler at fixed points of the save pipeline: `validate` once the record,
//! its links and its rows are written (against the record as written, column
//! defaults included), then `save`, before the media check and `after_save`,
//! all in one transaction.

use std::marker::PhantomData;
use std::sync::Arc;

use async_trait::async_trait;
use rustcms_core::{AppResult, ValidationErrors};
use sea_orm::{DatabaseTransaction, EntityTrait};
use serde_json::Value;

use crate::Data;
use crate::context::Ctx;
use crate::resource::Resource;

/// The model of a resource's entity.
pub type ModelOf<R> = <<R as Resource>::Entity as EntityTrait>::Model;

/// Access rule of a virtual field (same meaning as a field's).
pub(crate) type Rule = Arc<dyn Fn(&Ctx) -> bool + Send + Sync>;

/// How a virtual field's `validate` reports, so the core keeps its own rules:
/// errors by sub-path under the field (`options.1.image` →
/// `answers.options.1.image`), rich text through the core's parser, media
/// through the core's reference check (visibility, type, size), all once per
/// write with the record's.
pub struct Checker {
    field: String,
    nodes: Option<Arc<crate::rich_text::AppNodes>>,
    accepted: Vec<String>,
    errors: ValidationErrors,
    media: Vec<crate::engine::repeater::MediaReference>,
}

impl Checker {
    pub(crate) fn new(field: &str, nodes: Option<Arc<crate::rich_text::AppNodes>>, accepted: &[String]) -> Self {
        Self {
            field: field.to_owned(),
            nodes,
            accepted: accepted.to_vec(),
            errors: ValidationErrors::new(),
            media: Vec::new(),
        }
    }

    fn at(&self, path: &str) -> String {
        if path.is_empty() { self.field.clone() } else { format!("{}.{path}", self.field) }
    }

    /// An error under the field (`path` empty) or one of its parts.
    pub fn error(&mut self, path: &str, message: impl Into<String>) {
        let key = self.at(path);
        self.errors.add(key, message);
    }

    /// Whether an error was reported.
    pub fn has_errors(&self) -> bool {
        !self.errors.is_empty()
    }

    /// Checks a rich text document at `path` with the core's parser and the
    /// field's `rich_nodes` (closed schema, bounds, ADR 0008/0042/0045).
    /// Returns the document to store (application nodes' defaults filled in,
    /// in the lowest version it needs), or `None` after reporting why it is
    /// refused; its images join the write's media check. `null` is `None`
    /// without an error (the application decides whether it is required).
    pub fn rich_text(&mut self, path: &str, value: &Value) -> Option<Value> {
        if value.is_null() {
            return None;
        }
        let accepts = self
            .nodes
            .as_deref()
            .filter(|_| !self.accepted.is_empty())
            .map(|nodes| crate::rich_text::Accepts { nodes, only: Some(&self.accepted) });
        match crate::rich_text::parse_needed(value, accepts) {
            Ok((doc, needed)) => {
                let mut stored = value.clone();
                if let Some(accepts) = accepts {
                    accepts.nodes.fill(&mut stored);
                }
                crate::rich_text::lower_version(&mut stored, needed);
                let ids = crate::rich_text::media_ids(&doc);
                if !ids.is_empty() {
                    self.media.push((self.at(path), crate::field::MediaRule::images(), ids));
                }
                Some(stored)
            }
            Err(e) => {
                self.error(path, e.0);
                None
            }
        }
    }

    /// Media files at `path` (one or several), checked with the record's at
    /// the end of the write: the user may see them, and each is of an
    /// `accept`ed type (`image/*`; empty: any) and at most `max_size` bytes.
    pub fn media(&mut self, path: &str, ids: &[uuid::Uuid], accept: &[&str], max_size: Option<u64>) {
        if ids.is_empty() {
            return;
        }
        let rule = crate::field::MediaRule {
            multiple: ids.len() > 1,
            max_items: ids.len(),
            accept: accept.iter().map(|a| (*a).to_owned()).collect(),
            max_size,
        };
        self.media.push((self.at(path), rule, ids.to_vec()));
    }

    /// The reported errors and the media to check.
    pub(crate) fn finish(self) -> (ValidationErrors, Vec<crate::engine::repeater::MediaReference>) {
        (self.errors, self.media)
    }
}

/// A virtual field's handler: what the application reads, checks, writes and
/// deletes. Every method runs with the user's context; `validate`, `save` and
/// `delete` run in the record's transaction, under its lock.
#[async_trait]
pub trait VirtualField: Send + Sync + 'static {
    /// The resource whose form holds the field.
    type Resource: Resource;

    /// Input name (`[a-z][a-z0-9_]*`), unique among the resource's fields,
    /// relations and inputs.
    const NAME: &'static str;

    /// The extension's field (`registerField("vendor/name", …)`).
    const WIDGET: &'static str;

    /// Fields of the resource (its columns, checked at boot) whose change
    /// re-checks the stored value when the field is not sent (ADR 0046,
    /// "Saving").
    const DEPENDS_ON: &'static [&'static str] = &[];

    /// The value the form opens with, read from the application's tables
    /// (in a transaction: the write's, under the record's lock, when a save
    /// re-checks the stored value).
    async fn load(ctx: &Ctx, txn: &DatabaseTransaction, record: &ModelOf<Self::Resource>) -> AppResult<Value>;

    /// The value the create form starts with.
    fn initial(_ctx: &Ctx) -> Value {
        Value::Null
    }

    /// Checks `value` against the record as this save wrote it (`written`:
    /// every column, hooks applied, column defaults filled in) and as it was
    /// before (`stored`, `None` on create), reporting through `check`. Returns
    /// the value `save` receives. Ids the value sends back for rows `save`
    /// stored must be matched against rows of this record: anything else is
    /// reported (`check.error`). It only reads (no row locks): `save` writes.
    async fn validate(
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        value: Value,
        written: &Data,
        stored: Option<&ModelOf<Self::Resource>>,
        check: &mut Checker,
    ) -> AppResult<Value>;

    /// Writes the value `validate` returned (insert, update, delete) to the
    /// application's own tables keyed by the record, never to a registered
    /// resource.
    async fn save(
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        record: &ModelOf<Self::Resource>,
        value: Value,
    ) -> AppResult<()>;

    /// The record is deleted for good: removes what `save` stored, before the
    /// record's row. Default: nothing (the application's foreign keys cascade).
    async fn delete(_ctx: &Ctx, _txn: &DatabaseTransaction, _record: &ModelOf<Self::Resource>) -> AppResult<()> {
        Ok(())
    }
}

/// The handler of a virtual field, as the engine calls it (one resource).
#[async_trait]
pub(crate) trait VirtualHandler<R: Resource>: Send + Sync {
    fn widget(&self) -> &'static str;
    fn depends_on(&self) -> &'static [&'static str];
    async fn load(&self, ctx: &Ctx, txn: &DatabaseTransaction, record: &ModelOf<R>) -> AppResult<Value>;
    fn initial(&self, ctx: &Ctx) -> Value;
    async fn validate(
        &self,
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        value: Value,
        written: &Data,
        stored: Option<&ModelOf<R>>,
        check: &mut Checker,
    ) -> AppResult<Value>;
    async fn save(&self, ctx: &Ctx, txn: &DatabaseTransaction, record: &ModelOf<R>, value: Value) -> AppResult<()>;
    async fn delete(&self, ctx: &Ctx, txn: &DatabaseTransaction, record: &ModelOf<R>) -> AppResult<()>;
}

struct Handler<H>(PhantomData<fn() -> H>);

#[async_trait]
impl<H: VirtualField> VirtualHandler<H::Resource> for Handler<H> {
    fn widget(&self) -> &'static str {
        H::WIDGET
    }
    fn depends_on(&self) -> &'static [&'static str] {
        H::DEPENDS_ON
    }
    async fn load(&self, ctx: &Ctx, txn: &DatabaseTransaction, record: &ModelOf<H::Resource>) -> AppResult<Value> {
        H::load(ctx, txn, record).await
    }
    fn initial(&self, ctx: &Ctx) -> Value {
        H::initial(ctx)
    }
    async fn validate(
        &self,
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        value: Value,
        written: &Data,
        stored: Option<&ModelOf<H::Resource>>,
        check: &mut Checker,
    ) -> AppResult<Value> {
        H::validate(ctx, txn, value, written, stored, check).await
    }
    async fn save(
        &self,
        ctx: &Ctx,
        txn: &DatabaseTransaction,
        record: &ModelOf<H::Resource>,
        value: Value,
    ) -> AppResult<()> {
        H::save(ctx, txn, record, value).await
    }
    async fn delete(&self, ctx: &Ctx, txn: &DatabaseTransaction, record: &ModelOf<H::Resource>) -> AppResult<()> {
        H::delete(ctx, txn, record).await
    }
}

/// A virtual field of a resource: its handler and its access rules.
///
/// ```ignore
/// fn virtual_fields() -> Vec<Virtual<Self>> {
///     vec![Virtual::of::<Answers>().label("Answers").rich_nodes(["app.math"]).collection("questions")]
/// }
/// ```
pub struct Virtual<R: Resource> {
    pub(crate) name: &'static str,
    pub(crate) handler: Arc<dyn VirtualHandler<R>>,
    pub(crate) label: Option<String>,
    pub(crate) readable: Option<Rule>,
    pub(crate) creatable: Option<Rule>,
    pub(crate) updatable: Option<Rule>,
    pub(crate) required: bool,
    pub(crate) audit_redact: bool,
    pub(crate) rich_nodes: Vec<String>,
    pub(crate) collection: Option<String>,
}

impl<R: Resource> Virtual<R> {
    /// The virtual field handled by `H`.
    pub fn of<H: VirtualField<Resource = R>>() -> Self {
        Self {
            name: H::NAME,
            handler: Arc::new(Handler::<H>(PhantomData)),
            label: None,
            readable: None,
            creatable: None,
            updatable: None,
            required: false,
            audit_redact: false,
            rich_nodes: Vec::new(),
            collection: None,
        }
    }

    /// Label (default: the name, humanized).
    pub fn label(mut self, label: impl Into<String>) -> Self {
        self.label = Some(label.into());
        self
    }

    /// Who may read it (default: everyone who may view the record).
    pub fn readable(mut self, rule: impl Fn(&Ctx) -> bool + Send + Sync + 'static) -> Self {
        self.readable = Some(Arc::new(rule));
        self
    }

    /// Who may send it on create (default: everyone who may create).
    pub fn creatable(mut self, rule: impl Fn(&Ctx) -> bool + Send + Sync + 'static) -> Self {
        self.creatable = Some(Arc::new(rule));
        self
    }

    /// Who may send it on update (default: everyone who may update).
    pub fn updatable(mut self, rule: impl Fn(&Ctx) -> bool + Send + Sync + 'static) -> Self {
        self.updatable = Some(Arc::new(rule));
        self
    }

    /// A value that is not `null` is required while the field is shown.
    pub fn required(mut self) -> Self {
        self.required = true;
        self
    }

    /// Never logs a digest of the value (`[redacted]`); a `readable` rule does too.
    pub fn audit_redact(mut self) -> Self {
        self.audit_redact = true;
        self
    }

    /// Application nodes (`app.*`) its rich text may hold (declared with
    /// `AdminProvider::rich_text_node`): the widget's editor and
    /// `Checker::rich_text` take exactly these.
    pub fn rich_nodes<I: IntoIterator<Item = S>, S: Into<String>>(mut self, nodes: I) -> Self {
        self.rich_nodes = nodes.into_iter().map(Into::into).collect();
        self
    }

    /// The media collection its files go to (a declared collection).
    pub fn collection(mut self, name: impl Into<String>) -> Self {
        self.collection = Some(name.into());
        self
    }

    /// Whether the user may read it.
    pub(crate) fn can_read(&self, ctx: &Ctx) -> bool {
        self.readable.as_ref().is_none_or(|rule| rule(ctx))
    }

    /// Whether the user may send it in a write of `op`.
    pub(crate) fn can_write(&self, op: crate::field::Operation, ctx: &Ctx) -> bool {
        let rule = match op {
            crate::field::Operation::Create => &self.creatable,
            crate::field::Operation::Update => &self.updatable,
        };
        self.can_read(ctx) && rule.as_ref().is_none_or(|rule| rule(ctx))
    }
}
