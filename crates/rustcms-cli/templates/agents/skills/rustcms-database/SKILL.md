---
name: rustcms-database
description: Add or change tables, columns, models, seeders or factories in this RustCMS application, on SQLite, PostgreSQL and MySQL. Use when the user asks for a schema change, a new model, seed data or a transaction that must not race.
---

# Database (RustCMS {{ version }})

1. A new table: `rustcms make:model Post -m`. A change to an existing one:
   `rustcms make:migration add_slug_to_posts`. Never edit a migration that has
   run anywhere else: add a new one.
2. Write migrations with the `rustcms::migration` helpers (`create_table`, …):
   they run again cleanly on MySQL, where DDL is not transactional.
3. `rustcms migrate`, then `rustcms migrate:status` to check.
4. Two writers that must not race: lock with `rustcms::db::xact_lock` as the
   first statement of the transaction; never a database-specific lock.
5. Seed data: `rustcms make:seeder PostSeeder`; test data:
   `rustcms make:factory Post`.
6. Tests use `rustcms_testing::db_test!` so they run on all three databases
   (`RUSTCMS_TEST_PG`, `RUSTCMS_TEST_MYSQL`).

Read:
- Database and migrations: {{ docs }}basics/database.html
- MySQL specifics: {{ docs }}basics/database.html#mysql
- Testing: {{ docs }}basics/testing.html
- Schema of the framework's tables: {{ docs }}reference/database-schema.html
