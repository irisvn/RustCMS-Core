# Architecture

How rustcms is organised, for contributors and for application developers who
want to know where a behaviour comes from. Decisions and their reasons are in
the [decision records](adr/).

## Crates

```text
rustcms             the crate applications depend on: re-exports, prelude
 ├─ rustcms-core    application, config, HTTP stack, database, console, storage, errors
 ├─ rustcms-auth    guards, sessions, tokens, roles and permissions      (uses core)
 ├─ rustcms-admin   the admin engine (resources → JSON schema) + the SPA  (uses core, auth)
 └─ rustcms-migration  the framework's migrations and schema helpers
rustcms-testing     TestApp, TestDb, db_test!, factories, clients
rustcms-cli         `rustcms new`, `make:*`
admin-ui/           the React SPA, built into rustcms-admin/assets
examples/demo       a blog, laid out as `rustcms new` generates (ADR 0017)
examples/lms        a small LMS back office (seats under a lock, instructor scopes, a job)
```

Dependencies go one way: `rustcms-auth` uses `rustcms-core`, `rustcms-admin`
uses both, and `rustcms` re-exports all three. Lower-level crates never depend
on the admin engine, so it can change without touching them.

| Laravel / Filament | rustcms |
|---|---|
| `Illuminate\Foundation`, service providers, container | `rustcms_core::app` (`AppBuilder`, `ServiceProvider`, `Inject`) |
| `Illuminate\Http`, middleware | `rustcms_core::http` |
| `Illuminate\Database`, migrations, seeders, factories | `rustcms_core::db`, `rustcms_core::database`, `rustcms-migration` |
| `Illuminate\Console`, artisan | `rustcms_core::console`, `AppCommand`, `rustcms-cli` |
| `Illuminate\Filesystem` | `rustcms_core::storage` |
| `Illuminate\Auth`, gates, policies | `rustcms-auth` |
| Filament panel | `rustcms_admin::panel` (`AdminProvider`) |
| Filament resources | `rustcms_admin::resources` |
| `filament/forms`, `filament/tables`, `filament/infolists` | `rustcms_admin::forms`, `rustcms_admin::tables`, `rustcms_admin::infolists` |
| Livewire rendering | `rustcms_admin::contract` (JSON) + `admin-ui` |

## Modules by role

### rustcms-admin

| Module | Role |
|---|---|
| `resources/` | what applications declare: `Resource`, `Field`, `Action`, `Policy`, list `query` types, `links` (belongs-to-many writes: `LinkOp`, `LinkRequest`, `LinkOutcome`, `RelationChange`), `virtual_field` (`VirtualField`, `Virtual`, `Checker`, ADR 0046) |
| `forms/`, `tables/`, `infolists/` | builders (`TextInput::make`, `Table::new`, `TextEntry::make`, `Computed::make`, …); `ui` re-exports them. `forms/reactions` holds `FormState`, `FormPatch`, `RowId`, `StateRow` (ADR 0043, ADR 0044 part D); `forms/options` the `options_fn` declaration (`OptionsSource`, timeouts; ADR 0044 part E) |
| `panel/` | `AdminProvider` and the SPA shell (assets, extensions) |
| `engine/` | the generic engine: `Registry`/`DynResource`, `Ctx`, wire format, idempotency, `validate` (value checks shared by resources and settings) |
| `engine/adapter/` | `ResourceAdapter<R>`: `input` (acceptance), `references` (checks after hooks), `read`, `write` (transactions, row and parent locks, ADR 0018), `schema`, `operations` (the `DynResource` impl), `audit` (snapshots, redaction, entries), `pivot` + `many` (belongs-to-many: `PivotAdapter`, lists through the pivot, attach/detach/update, ADR 0020; links of `BelongsToManySelect` inputs written with the record, ADR 0035), `action_form` (action forms: admission, canonical data, references), `export` (keys in list order, rows of readable fields, canonical queries), `import` (import fields and key, cell values, static row checks, key matches), `secrets` (encrypted field operations and stale-map checks, ADR 0030), `rows` (relationship repeaters' rows, ADR 0040/0041/0044), `react` (form reactions: state, patch checks, turns and deadline, ADR 0043), `react_rows` (reactions on relationship rows: state rows by tagged id, row patches checked against records read for the user, the row-patch cleaner, ADR 0044 part D), `options` (`options_fn`: boot checks, `form/options`, the save's preflight before `begin` and its locked check, 409 `stale`, ADR 0044 part E), `virtuals` (virtual fields in writes: take, check after the write, save, the `DEPENDS_ON` re-check, audit digests, load within a budget, delete; ADR 0046) |
| `http/` | routes and handlers: `resources`, `relations`, `actions`, `extract` (`AdminCtx`) |
| `contract/` | the DTOs the SPA receives (`ResourceSchema`, …); also reachable as `schema` |
| `features/` | built-in features: `audit` (log viewer, record history), `queue` (System → Queue page, M15d; history 0.8.0), `schedules` (System → Schedules, 0.8.0), `custom/` (theme, `branding` (runtime branding, `AdminBranding` cache, ADR 0033), custom pages and slots: templates + sanitizer, ADR 0019; `subpath` validates raw sub-page paths, ADR 0032), `dashboard/` (widgets, ADR 0024; counts in `engine/adapter/aggregate.rs`), `exports/` and `imports/` (CSV, ADR 0021: `csv` output, `exports`/`export_objects` and `imports`/`import_rows` receipt tables), `media/` (ADR 0008: `upload` (`POST media`, admission, idempotent), `detect` (type from content, allowlist), `download`, `references` (checks on media written by resources and settings), `deletions` + `uploads` (queued deletions, upload intents), `hooks` (`MediaHook`, application code on every change), `prune` (`media:prune`), `resource` (`MediaResource`, `MediaPolicy`)), `rich_text/` (`parse`: v1–v4 grammar and limits, `math`: the formula language and MathML (ADR 0045), `nodes`: application nodes (ADR 0042), `outline`: headings and `slug`, `html`: `to_html`/`to_html_with`/`Html`), `settings/` (settings pages, ADR 0015; `mail` is the Mail page, ADR 0022), `system/` (users and roles) |

### rustcms-auth

| Module | Role |
|---|---|
| `guards/` | `guard` (`Auth`, `MaybeAuth`), `session`, `tokens`, `jwt` (access tokens), `jwt_session` (refresh families), `credentials` (revocation) |
| `catalog` | how the Roles page shows permissions: areas, labels, presets (`PermissionCatalog`, ADR 0034) |
| `rbac/` | `service` (`RbacService`, every change; `begin_as` for writes outside RBAC under its lock), `rules` (no escalation), `resolver` (grants cache keyed by the database generation), `queries` |
| `http/` | the auth routes, `api` (`ApiRoutes`, `Access`, `Throttle`: application JSON routes), `admin_routes` (`AdminRoutes`, ADR 0026) |
| `recovery/` | password resets and invitations: tokens and the jobs that mail them (ADR 0023) |
| `provider`, `state`, `config` | `AuthProvider` (guards, routes, commands, built-in permissions), `AuthState` (shared services), the `[auth]` section |
| `realtime/` | admission and rechecks shared by streams and sockets (`Live`), SSE (`LiveSession`, ADR 0027), `socket` (`LiveSocket`, `AdminSocket`, ADR 0029) |
| `console/` | `make:user`, `role:assign`, … |
| `support/` | password hashing, secret comparison, rate limits, `audit` (sign-in events) |
| `entities/` | the auth tables |

### rustcms-core

Small modules stay at the top: `app`, `config`, `console`, `error`, `key`,
`principal`, `telemetry`, `models`, `i18n` (locale, catalogs, issue codes),
`audit` (entries, diff, bounds, prune; ADR 0014), `settings` (groups, `Secret`,
encrypted storage; ADR 0015), `database` (`Seeder`, `Factory`), `realtime`
(shutdown of streams, server-sent events, the process-local `Hub`; ADR
0027/0028), `template` (the bounded minijinja environment shared by mail and
the panel's custom pages), `jobs` (best-effort Redis leases for periodic work;
runs can overlap) and `redis` (feature `redis`). Directories:

- `http/`: the HTTP stack; `debug` (the local debug page, ADR 0048: `Report` in a 500's extensions, rendered by a middleware only on a debug router for a loopback client; `source` picks the frame and reads source under fixed roots; `page` renders and highlights); `api` (`Pagination`, `Validated`, `ApiPage`) for application JSON APIs; in API mode (`config::AppMode`, ADR 0036) an outer layer refuses the panel's paths (`AppBuilder::panel_path`).
- `queue/`: jobs, workers, commands, `manage` (statuses and single-job actions), `history` (`job_runs` written with terminal transitions); ADR 0016.
- `schedule/`: schedules, slot claims, the scheduler run by `serve`, `runs` (history, Run now, the internal at-most-once job), `schedule:*`; ADR 0031.
- `crypto/`: the keyring, `Encrypted<T>`, registered columns and `key:reencrypt`; ADR 0030.
- `mail/` (feature `mail`): config and policy, templates, transports; ADR 0022.
- `db/`: `connect`, `check` (MySQL setup), `transactions`, `locks` (named locks), `migrations` (`migrate --allow-newer`: migrations of a newer binary after a rollback).
- `storage/`: the `Storage` trait, `local`, `s3`; `sweep_staging` and the `Sweeper` that `serve` and `queue:work` run (each instance's own staged files).

### admin-ui (the SPA) and the SDK

- `src/lib/`: `host` (the v2 host: modules, versions, `incompatibility`),
  `widgets` (v1/v2 registration, script loading and `ui` levels), `facade`
  (`props.api` and `props.resources`), `paths` (extension, sub-page and
  resource path validation), `realtime`, `toast` (the toast store), `theme` (favicon, the browser's
  color-scheme choice and cross-tab sync), `config` (index config: brand, theme paths allowlist), `title` (`props.title`),
  `wire` (ADR 0003 values kept as strings), `epoch` (session epoch), `leave`
  (deliberate navigation skips the unsaved-changes guard), `open-url`
  (`ActionOutcome.open` checked again), `refresh` (Queue and Schedules auto
  refresh), `rich-text` (stored document ↔ TipTap JSON), `math` (the formula parser, MathML and plain text, kept identical to the server's by `fixtures/math/cases.json`, ADR 0045), `utils`.
- `src/renderers/`: `form`, `table`, `rich-text` + `rich-text-nodes` (TipTap
  editor, no `style` attributes), `media` (media inputs), `media-picker`,
  `media-library` (the Media page), `uploads` (`useUploads`: the shared upload
  queue), `links` (belongs-to-many in record forms, ADR 0035),
  `relation-select`, `secret`, `custom` (extension widgets), `rich-text-math`
  (formulas, ADR 0045), `extension-widgets` (the forms' widgets for v2
  extensions, `ui` 5: `RichEditor`, `MediaField`, `useMediaUpload`), `virtual-field`
  (virtual fields' components, `ui` 6, ADR 0046).
- `src/components/`: `form-parts` (field frame, error line, repeater row and icon button, shared with v2 extensions), `data` (filter form, card footer, pager, load more, notices), `brand` (logo, dark logo and name from the index config), `react-view` (v2 views: epoch, boundary, props), `toast`
  (the region), `ui/` (the kit; `portal`, `tabs`, `menu`, `misc` are `ui` 2).
- `sdk/`: `@rustcms/admin-sdk`, canonical; copied to the CLI template and the
  demo (`just generated`).

### rustcms-cli

`main` (commands, forwarding runtime commands to the application), `scaffold`
(`rustcms new`), `layout` (application paths, module plumbing), `project`,
`naming`, `generate` (`make:model|migration|test|widget`), `make`
(`make:service|job|seeder|factory|settings|command`), `resource`
(`make:resource`, `make:policy`), `api` (`make:api`), `react` (the SDK and the
`resources/admin` setup: `make:page --react`, `make:sdk`), `upgrade`,
`release` (releases on irisvn/RustCMS, ADR 0025), `self_update`, `doctor`,
`guide` (`rustcms docs`), `docs` (`docs:cli`), `agents` (the kit for AI agents
in applications and `rustcms agents`, ADR 0047; templates in `templates/agents`).

### rustcms-testing

`app` (`TestApp`), `db` (`TestDb`, `db_test!`, `create_table`), `factory`,
`client` (`TestClient`: cookies, CSRF, `Origin` or a bearer token through the
real guards), `socket` (`TestSocket` against a real listener), `admin_routes`
(an access table for `AdminRoutes`), `TestS3`.

Grouping modules does not move public items: the paths that existed before
(`rustcms_admin::media`, `rustcms_admin::schema`, `rustcms_auth::session`,
`rustcms_core::db::begin_write`, …) are re-exports, checked by `tests/paths.rs`
in core, auth and admin.

## Patterns

| Pattern | Where |
|---|---|
| Service provider + container | `AppBuilder::provider`, `bind`, `Inject` |
| Declarative resource + builders | `Resource`, `Field::column`, `TextInput::make`, `Form`, `Table` |
| Type erasure + adapter | `ResourceAdapter<R>` implements the object-safe `DynResource`, so a `Registry` holds resources of any entity |
| Registry checked at boot | `Registry::finish` panics on misconfiguration, never per request |
| Schema-driven UI | the server sends `ResourceSchema`; the SPA only renders it |
| Policy and strategy | `Policy`, `Storage` (local, S3), `KeyStrategy` |
| Guards as extractors | `Auth`, `MaybeAuth`, `AdminCtx` |
| Active record | SeaORM entities (no repository layer) |
| Lifecycle hooks | `mutate_before_create`, `after_force_delete`, … in the write transaction |
| Intent / receipt | idempotency receipts, media upload intents and deletion queue |
| Audit in the write's transaction | `audit::record(txn, …)` from the engine, `RbacService`, credentials |

## Applications

`rustcms new` lays an application out like Laravel, inside `src/` (ADR 0017;
guide: Directory structure):

| Laravel | rustcms application |
|---|---|
| `bootstrap/app.php`, `bootstrap/providers.php` | `src/bootstrap/mod.rs` (`build`), `src/bootstrap/providers.rs` |
| `app/Providers` | `src/providers/` (auth, admin panel, app service providers) |
| `app/Filament/Resources/PostResource.php`, `app/Filament/Pages` | `src/admin/resources/post_resource.rs` (`make:resource`), `src/admin/pages/` |
| `app/Models` (+ local scopes) | `src/models` (`make:model`) |
| `app/Services` | `src/services` (`make:service`) |
| `app/Policies` | `src/policies` (`make:policy`) |
| `app/Jobs` | `src/jobs` (`make:job`) |
| `app/Console/Commands` | `src/console` (`make:command`) |
| spatie `app/Settings` | `src/settings` (`make:settings`, with its page) |
| `routes/api.php` | `src/routes/api.rs` |
| `app/Http/{Controllers,Requests,Resources}` | `src/http/{controllers,requests,resources}` (`make:api`) |
| `database/{migrations,seeders,factories}` | `src/database/…` (`make:migration`, `make:seeder`, `make:factory`) |
| `config/*.php` | `config/*.toml` |
| `tests/Feature` | `tests/feature/` (one binary, `make:test`), `tests/support/` |
| Filament custom pages, widgets, assets; `resources/views` | `src/admin/pages/` + `resources/views/admin/` (`make:page`), `src/admin/slots/`, `resources/admin/{js,css}/` (`make:widget`) |

The CLI's `layout.rs` holds these paths and the module plumbing
(`ensure_module`: `mod.rs` + `pub mod` in the parent); every generator
preflights files and anchors before writing.
