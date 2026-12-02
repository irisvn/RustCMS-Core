# ADR 0046: Virtual fields: a form's own field, drawn by an extension, saved by the application

- Status: accepted (unreleased; vocabulary 28, SDK `ui` 6)
- Date: 2026-12-01
- Amends: ADR 0032 (extensions), ADR 0040/0044 (the save pipeline), ADR 0008 (rich text), ADR 0018/0020/0035/0041 (lock order)

## Context

Some data edited with a record does not fit a column or a repeater: a
question's answers (choices with rich text, images and a correct flag; or
blanks holding their own answers), whose shape and rules depend on another
field (the question's type). Today an application can only put its editor in a
slot of the **view page** (`Placement::RecordAside`), with its own route and
save (two transactions, nothing on the create page), or bend the data into
relationship repeaters, whose interface is the panel's.

Needed:

1. A field **inside the record's form**, drawn by the application's React
   code, that sees the form's values as they are edited.
2. **One save**: the record and the field's data in one transaction; the
   application decides what to insert, update and delete; any error rolls
   everything back.
3. The core's guarantees kept: deny by default, field permissions, hidden
   inputs never written, scope on every path, lock order, the media check,
   rich text validated by the core (ADR 0008), audit, errors under the input
   that caused them.

## Decision

### Declaring

```rust
// The resource declares its virtual fields, with their access rules
// (as `relations()` declares relations); the form places each one.
fn virtual_fields() -> Vec<Virtual<Self>> {
    vec![Virtual::of::<Answers>()
        .label("Answers")
        .rich_nodes(["app.math"])      // what its rich text may hold (the widget's editor and `check.rich_text`)
        .collection("questions")]      // where its images go (the widget's uploads and library)
}

fn form() -> Form {
    Form::new().schema(components![
        SelectInput::make("type"),
        VirtualInput::make("answers"),  // its place; rules and widget come from the declaration (the label too, unless `.label(..)`)
    ])
}

pub struct Answers;

#[async_trait]
impl VirtualField for Answers {
    type Resource = QuestionResource;
    const NAME: &'static str = "answers";
    const WIDGET: &'static str = "rcv/answers";
    /// Fields (columns) whose change re-checks the stored value (below).
    const DEPENDS_ON: &'static [&'static str] = &["type"];

    /// The value the form opens with: read from the application's tables, in a
    /// transaction (the write's, under the record's lock, when a save re-checks
    /// the stored value; a short one of its own for a read).
    async fn load(ctx: &Ctx, txn: &DatabaseTransaction, record: &Model) -> AppResult<Value>;

    /// The value the create form starts with (default: `null`).
    fn initial(ctx: &Ctx) -> Value { Value::Null }

    /// Checks `value` against the record as it will be written (`written`,
    /// hooks applied, every field) and as stored (`stored`, `None` on create).
    /// Errors, rich text and media go through `check`, by sub-path. Returns
    /// the value `save` receives: rich text replaced by what `check.rich_text`
    /// returned (completed, lowest version).
    async fn validate(ctx: &Ctx, txn: &DatabaseTransaction, value: Value, written: &Data,
        stored: Option<&Model>, check: &mut Checker) -> AppResult<Value>;

    /// Writes the value `validate` returned (insert, update, delete), in the
    /// record's transaction, to the application's own tables only (below).
    async fn save(ctx: &Ctx, txn: &DatabaseTransaction, record: &Model, value: Value) -> AppResult<()>;

    /// The record is deleted for good (force delete, or delete without soft
    /// deletes): remove what `save` stored, before the record. Default: nothing
    /// (the application's foreign keys cascade).
    async fn delete(ctx: &Ctx, txn: &DatabaseTransaction, record: &Model) -> AppResult<()> { Ok(()) }
}
```

- Declared like a relation, not as a `Field` (fields are columns): the
  declaration holds `.label`, `.readable(..)`, `.creatable(..)`,
  `.updatable(..)`, `.required()`, `.audit_redact()`; the `VirtualInput` holds
  `.help`, `.column_span`, `shown_when(..)` (a generated form places every
  virtual field at its end); `.rich_nodes([..])` (names declared
  with `AdminProvider::rich_text_node`) and `.collection(..)` (a declared media
  collection) are sent in its schema, so the widget's `RichEditor` and
  `MediaField` take exactly what the server accepts. It is not sortable, filterable,
  searchable, exportable or importable, and has no table column.
- **Checked at boot** (panic with resource and field): a name clashing with a
  column, a relation, a repeater or a link field; a virtual field in a repeater
  row, or a resource with virtual fields as the target of a relationship
  repeater (its rows are written without them); another input's `shown_when`,
  a computed rule's `depends_on`, a computed option, or a form reaction
  triggered by or patching a virtual field (they read and write columns:
  virtual fields stay out of the reactions' `fields`, columns and state);
  `DEPENDS_ON` naming something that is not a field of the resource; an undeclared rich node
  or collection; a malformed `WIDGET` name (`vendor/name`).

### The checker (rich text, media, errors, scope)

`Checker` is how `validate` reports, so the core keeps its own rules:

- `check.error(path, message)`: an error under `answers.<path>`.
- `check.rich_text(path, value) -> Option<Value>`: the core parser
  (the documents' parser with the field's `.rich_nodes`, then lowered to
  the version it needs): closed schema,
  bounds, lowest version (ADR 0008/0042/0045); its images join the media
  check; errors under the path. **Rich text in a virtual value must go
  through it**; `validate` puts what it returns (completed, lowest version)
  in the value it returns, which is what `save` stores.
- `check.media(path, &ids, accept, max_size)`: media references (accepted
  types, size), checked with the record's in `check_references`
  (visibility, types, sizes), counted toward `MAX_MEDIA_PER_WRITE`, errors
  under the path.
- **Scope of ids.** Ids the value sends back for rows `save` stored (an
  answer to update or delete) are input: `validate` (or `save`) must match
  them against rows of this record and refuse others (`check.error`, 422).
  The guide and the trait docs say so; the demo shows it and tests it.

### Saving (create and update)

Within the existing pipeline (`operations.rs`), beside links and repeater
rows:

1. `take_virtuals` (before `accept_input`, which refuses undeclared keys): a
   virtual field the user may not write is refused (422) as a column would be.
2. Column, row and condition checks as today (their errors come first: a
   request with bad columns and a bad virtual value answers in two rounds).
   A virtual field hidden by the conditions is dropped (not validated, not
   saved).
3. Parent locks, `mutate_before_*`; relations checked, links locked, the
   record written, links, repeater rows.
4. **`validate`** of each virtual field to check, with `written` (the record
   as this save wrote it: hooks applied, column defaults and canonical values,
   read back from the written model) and `stored` (the record before the
   write). Checking before the insert missed column defaults: a question whose
   `kind` defaults to `single` was checked without its kind. Errors roll the
   write back like any other. `validate` (and `load`) only read; they take no
   row lock, so the lock order stays the engine's:
   - each sent field;
   - on update, a field **not sent** whose `DEPENDS_ON` inputs differ between
     `written` and `stored` (whoever changed them: the request or a hook), or
     that the conditions shown on `written` show while they hid it on
     `stored`: its `load` value (read under the record's lock) is validated.
     If it no longer fits, the write is refused with **one generic error
     under the field** ("no longer fits this record: edit it"), never its
     sub-path messages (they describe stored data the user may not read).
     Imports run this check too (the row is refused). `required` on a shown
     field means a value that is not `null` (sent, or loaded when newly
     shown).
5. (Step 3 wrote the record.)
6. **`save`** of each sent field, in the transaction, under the record's
   lock.
7. The media check (`check_media`, last): the record's, the rows' and the
   virtual fields' references (from `check`).
8. `after_save`, audit, idempotency receipt, commit. An error at any step
   rolls everything back.

A field not sent is left as it is (`save` not called).

### Locks and what `save` may write

`save` writes **only the application's own tables keyed by the record**
(rows that belong to it), never a registered resource: writing one would
bypass its policy, scope, hooks and audit, which the security invariants
forbid. Data that is a registered resource belongs in a relationship
repeater or a link field.

`save` runs last, after the record, its links and its rows are locked.
Every other writer of those tables (a route, a job) first locks the record
with `ctx.lock_record::<R>(txn, key)`, so all writers take the record before
the tables and never wait on each other in a cycle.

### Deleting

- Every path that deletes the record for good (delete without soft deletes,
  force delete, bulk deletes, `delete_locked`): `delete` runs in the
  transaction, after the record's lock and before the record's row is
  deleted. Trash and restore do not call it (the data stays with the
  trashed record).
- Audit as for the record.

### Reading

- `load` runs **for one record only**: `GET` of a record (edit, view), the
  response of a create or update (`committed_key_envelope`), and an
  idempotent replay; never for lists, exports or tables. After a commit it
  runs with a deadline of its own inside the hydration budget (leaving the
  record's data time to load); an error or that deadline leaves the field out
  with `"unloaded": ["answers"]` in the envelope, and never fails a committed
  write. An envelope with only a key (the whole budget spent) means the client
  reads the record again.
- The panel never sends a field it did not load (an unloaded field cannot be
  erased by a later save).
- Create schemas carry `initial`. A field the user may not read is not
  loaded or sent.
- A `GET` of a record loads within the request's deadline (minus the response
  margin): a hanging `load` leaves its field out instead of failing the page.
  Callers that only need the checks of a read (the record's history,
  relation lists and links through `DynResource::visible_key`, and
  `DynResource::find_key`) load nothing; `ctx.record(slug, key)` and the data
  of slots beside records load it as a `GET` does.

### Audit

- A saved virtual field joins the snapshots the write's `created` or
  `updated` entry compares: `{"virtual": true, "bytes": n, "digest": …}` (an
  HMAC-SHA256 with a key derived from `APP_KEY` for this use only,
  `rustcms/admin/virtual-field-audit/v1`, 128 bits; without a keyring a key of
  the process), from `load` in the
  transaction before `save` (update) and after it. Unchanged: nothing logged
  for it; one save changing columns and virtual fields is one entry.
- A field under `.readable(..)` or `.audit_redact()` is redacted as columns
  are (`audit_redacted`).
- A `load` failing then never fails the write: the value saved stands for it
  (after), else an `unloaded` mark (before). An `unloaded` before differs from
  any after, so the save is logged: a committed change is never missing from
  the log.

### Elsewhere

- **API**: the resource API accepts virtual fields like the form.
- **Imports**: CSV imports never carry virtual fields; `required` is not
  applied to an import row (the application's `after_save` may refuse), and
  `save` is not called.
- **Actions**: write through their handler, as today (no `validate`, no
  re-check, like the hooks); an action that changes a `DEPENDS_ON` input must
  keep the field's data valid itself.
- **Settings pages, action forms**: not supported.

### Panel and SDK (vocabulary bump, `ui` 6)

- `InputSchema` type `virtual` with `widget`; envelopes may carry `unloaded`.
- `registerField(name, { edit, view? })` (SDK v2, `ui` 6), a registry of its
  own (the v1 `registerWidget` names are separate). `edit` renders in the
  form's tree with `{ id, label, value, onChange, values, errors, disabled,
  invalid, describedBy, onBusy, mode, record, richNodes, collection, t,
  locale }` (on view pages `richNodes` is empty and `collection` absent): `values` are the
  form's current values (it re-renders when they change), `errors` the
  server's messages under the field, by sub-path.
- The form marks itself changed on `onChange`, sends the value with the rest
  (only when loaded or on create), waits on `onBusy` (uploads), and shows a
  placeholder for an unregistered widget (the field is then not sent).
- View pages: the field's entry draws `view` when registered, else nothing.

## Consequences

- Applications own the interface and the storage of such data, inside the
  record's save: one form, one save, one transaction.
- The core keeps permissions, conditions, ordering, locks, rich text and media
  checks, and audit. Applications answer for matching ids to the record, for
  locking the record in their other writers, and for actions that change a
  `DEPENDS_ON` input.
- Errors come in two rounds when columns and a virtual field are both wrong.
- A vocabulary and a `ui` level each; schemas and SDK types grow.

## Amendment (implementation)

- **Declared like a relation**: `Resource::virtual_fields()` returns
  `Virtual::of::<H>()` with the access rules; the form places it with
  `VirtualInput::make(name)` (fields are columns throughout the engine).
- **View pages declared with an infolist**: `CustomEntry::make(name, "vendor/name")`
  may name a virtual field; its value comes with the record, drawn by an
  entry registered under that name (`registerEntry`), else by the field's
  `view`.
- `Checker::media(path, ids, accept, max_size)` takes ids and the rule
  directly (the engine's `MediaRule` stays internal).
- The demo's `categories` carry a virtual field (`highlights`, its own table),
  drawn by the React extension; `posts` cannot (a relationship repeater's
  rows).
- Second review: visibility of a virtual field follows the conditions as the
  user's form evaluates them (`apply_conditions`), as for columns; every
  declared field must be placed; `VirtualInput` takes no rules of its own; a
  read-only form draws `view` (else `edit` disabled) and never unmounts the
  field; a view page made from the form draws it as a custom entry of its
  widget (the field's `view`); `values` leave out secrets, passwords and
  write-only inputs; `Ctx::lock_record` needs a `begin_write` transaction.

- Third review (owner's review with Codex): `validate` runs once the record is
  written, against the record read back (column defaults included); an
  `unloaded` value before a save is logged as changed; audit digests use a key
  of their own (not the keyring's revision key); a record's `GET` loads within
  the request deadline and the history route only checks access
  (`find_key`); `values` leave out secrets, passwords and write-only inputs
  inside repeater rows too; `useMediaUpload` never sends a file in another
  session epoch than the one it was asked in. A stored value re-checked
  after a `DEPENDS_ON` change has its files' type and size checked against
  the rules `validate` gives now (read without locks; existence and
  visibility were checked when it was saved); a finished upload reports
  through the media input's latest `onChange`. Kept as decided, now stated in
  the guide: a user who may change a `DEPENDS_ON` input but not the field is
  not held to the re-check (they could not fix it); applications give such
  inputs the field's rule or check in `mutate_before_update`.
