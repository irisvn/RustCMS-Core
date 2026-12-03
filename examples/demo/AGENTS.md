# demo: notes for AI agents

Your project's own notes go above or below the RustCMS block. `rustcms agents`
refreshes only what is between the two markers, and keeps the block as it is
if you edited it.

<!-- rustcms:agents:begin v0.17.0 -->
## RustCMS 0.17.0

This is a [RustCMS](https://github.com/irisvn/RustCMS-Core) application: a
Rust framework for admin panels and headless CMS backends, laid out like a
Laravel application. Read the guide of **this** version before writing code:

- Guide: https://irisvn.github.io/RustCMS/dev/
- As Markdown, for agents: https://irisvn.github.io/RustCMS/dev/llms.txt (index), one page at
  `https://irisvn.github.io/RustCMS/dev/md/<page>.md`, everything in https://irisvn.github.io/RustCMS/dev/llms-full.txt
- This application builds RustCMS from a branch or a local checkout: the guide
  above describes `main` and may differ from your code. The source is the truth.

### Commands

```sh
rustcms serve            # the server; the admin panel at /admin
rustcms serve --watch    # rebuild and restart on changes
rustcms migrate          # run pending migrations
rustcms db:seed          # run src/database/seeders
rustcms route:list       # every route with its access
cargo test               # tests on SQLite; RUSTCMS_TEST_PG / RUSTCMS_TEST_MYSQL add PostgreSQL / MySQL
rustcms docs:cli         # every command with its options
```

Generate code instead of writing it from scratch: the generators follow the
layout below and register what they create (providers, `mod.rs`, routes),
except a policy: attach it to its resource yourself (`fn policy()`, as
`make:policy` prints).

| Generator | Creates |
|---|---|
| `rustcms make:model Post -m` | entity in `src/models` and its migration |
| `rustcms make:migration add_slug_to_posts` | migration in `src/database/migrations` |
| `rustcms make:resource Post --generate` | admin resource in `src/admin/resources` |
| `rustcms make:policy PostPolicy` | policy in `src/policies` |
| `rustcms make:api Post` | controller, JSON resource and routes |
| `rustcms make:service PostService` | business rules in `src/services` |
| `rustcms make:job SendWelcome` | background job in `src/jobs` |
| `rustcms make:seeder PostSeeder` / `make:factory Post` | seed data and test data |
| `rustcms make:settings SiteSettings` | settings group and its admin page |
| `rustcms make:command app:report` | console command |
| `rustcms make:page ReportPage` | custom admin page (`--script`, `--react`) |
| `rustcms make:test PostTest` | feature test in `tests/feature` |

Layout: https://irisvn.github.io/RustCMS/dev/getting-started/directory-structure.html

### Rules that keep the application safe

These are enforced by RustCMS where it can; never work around them.

1. **Deny by default.** Every API route declares its access in `ApiRoutes`
   (`Access::…`), checked before any extractor reads the request; never
   authorize inside a handler after reading the body. JSON routes for admin
   pages use `AdminRoutes` with `AdminAccess`. Streams exist only as
   `AdminRoutes::events` taking `LiveSession` (read-only, rechecked); sockets
   only as `AdminRoutes::socket` taking `LiveSocket`, and every command calls
   `socket.authorize()` when it runs, then checks its own permission on the
   principal that returns. Never add raw SSE or WebSocket routes.
   https://irisvn.github.io/RustCMS/dev/basics/routing.html#access, https://irisvn.github.io/RustCMS/dev/admin/realtime.html
2. **Only declared columns leave the server.** Admin fields, field rules and a
   resource's `scope()` are enforced on the server for every path, including
   relationships and actions: restrict there, not in the browser.
   https://irisvn.github.io/RustCMS/dev/admin/authorization.html
3. **Roles and permissions change only through `RbacService`**; never write
   the role or permission tables yourself.
   https://irisvn.github.io/RustCMS/dev/security/authorization.html#changing-access-rbacservice
4. **Secrets are `rustcms::crypto::Encrypted<T>` columns**, sealed and opened
   explicitly with the keyring. Neither the plaintext nor the sealed envelope
   goes into a JSON resource, `record()`, a log or the audit log; admin fields
   use `Field::encrypted`.
   https://irisvn.github.io/RustCMS/dev/digging-deeper/encryption.html#what-never-leaks
5. **Custom admin HTML is escaped, then sanitized on the server.** Never mark
   template output as safe and never loosen the Content Security Policy. A
   React page is rendered by the panel: never call `createRoot`.
   https://irisvn.github.io/RustCMS/dev/admin/customizing.html, https://irisvn.github.io/RustCMS/dev/admin/react-pages.html
6. **Periodic work uses `AppBuilder::schedule`** (run once across instances by
   `serve`); never start your own `tokio::spawn` loop in a provider.
   https://irisvn.github.io/RustCMS/dev/digging-deeper/scheduling.html
7. **Migrations use the `rustcms::migration` helpers** (`create_table`, …) so
   they run again cleanly on MySQL, where DDL is not transactional.
   https://irisvn.github.io/RustCMS/dev/basics/database.html#migrations
8. **Serialize with row locks inside `begin_write`** (`lock_exclusive()` on
   the row the rule is about), never with a database-specific lock and never
   with `rustcms::db::xact_lock`, which only knows the framework's own names
   on MySQL. A write that locks rows of several resources locks parents
   before children, and keys in key order.
   https://irisvn.github.io/RustCMS/dev/basics/database.html#named-locks, https://irisvn.github.io/RustCMS/dev/admin/resources.html#parent-locks
9. **Every database test uses `rustcms_testing::db_test!`**, so it runs on
   SQLite, PostgreSQL and MySQL; tables built from entities go through
   `rustcms_testing::create_table`. https://irisvn.github.io/RustCMS/dev/basics/testing.html
10. **New dependencies** (crates and npm packages) must be at least two weeks
    old; an exception (a security fix, say) needs the project owner's approval.
11. **Internal details stay internal.** Wrap unexpected failures with `?` or
    `AppError::internal(e)` (logged, a fixed "Server error."), never in
    `BadRequest` or `Conflict` messages, which clients see. Their details are
    shown only by the local debug page (`APP_DEBUG=true`, `APP_ENV=local`, a
    client on the same machine); keep `APP_DEBUG=false` in production.
    https://irisvn.github.io/RustCMS/dev/basics/errors.html#the-debug-page

### Before you finish

- `cargo fmt`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
- A new route, field, permission or page has a test that a user without access
  is refused.
- Upgrading RustCMS: `rustcms upgrade`, then the upgrade guide
  https://irisvn.github.io/RustCMS/dev/upgrade.html, then `rustcms agents` to refresh this block.

Task guides for agents that read skills: `.claude/skills/rustcms-*`.
<!-- rustcms:agents:end -->
