---
name: rustcms-database
description: Add or change tables, columns, models, seeders or factories in this RustCMS application, on SQLite, PostgreSQL and MySQL. Use when the user asks for a schema change, a new model, seed data or a transaction that must not race.
---

# Database (RustCMS 0.17.0)

1. A new table: `rustcms make:model Post -m`. A change to an existing one:
   `rustcms make:migration add_slug_to_posts`. Never edit a migration that has
   run anywhere else: add a new one.
2. Write migrations with the `rustcms::migration` helpers (`create_table`, …):
   they run again cleanly on MySQL, where DDL is not transactional.
3. `rustcms migrate`, then `rustcms migrate:status` to check.
4. Two writers that must not race: inside `begin_write`, lock the row the rule
   is about with `lock_exclusive()` (a parent, an account, a counter row made
   for the purpose); parents before children, keys in key order. Never a
   database-specific lock, never `rustcms::db::xact_lock` (on MySQL it only
   knows the framework's names).
5. Seed data: `rustcms make:seeder PostSeeder`; test data:
   `rustcms make:factory Post`.
6. Tests use `rustcms_testing::db_test!` so they run on all three databases
   (`RUSTCMS_TEST_PG`, `RUSTCMS_TEST_MYSQL`); a table built from an entity
   goes through `rustcms_testing::create_table`.

Read:
- Database and migrations: https://irisvn.github.io/RustCMS/dev/basics/database.html
- MySQL specifics: https://irisvn.github.io/RustCMS/dev/basics/database.html#mysql
- Locks: https://irisvn.github.io/RustCMS/dev/basics/database.html#transactions-and-locks
- Testing: https://irisvn.github.io/RustCMS/dev/basics/testing.html
- Schema of the framework's tables: https://irisvn.github.io/RustCMS/dev/reference/database-schema.html
