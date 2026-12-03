---
name: rustcms-upgrade
description: Upgrade this application to a newer RustCMS release. Use when the user asks to update RustCMS or the rustcms command.
---

# Upgrading RustCMS (from 0.15.0)

1. `rustcms self-update` (the command), then in the application
   `rustcms upgrade --dry-run` to see the change, and `rustcms upgrade`.
2. `rustcms agents`: this kit and its links move to the **new** version (your
   own edits are kept and reported). The links below are still those of
   0.15.0 until then.
3. Read the new version's upgrade guide, `https://irisvn.github.io/RustCMS/v/<new version>/upgrade.html`,
   from the section of your old version: migrations to run, breaking changes,
   rollback notes.
4. `rustcms migrate`, `cargo test`, `cargo clippy --all-targets -- -D warnings`.

Read (version 0.15.0):
- Upgrade guide: https://irisvn.github.io/RustCMS/dev/upgrade.html
- Release notes: https://irisvn.github.io/RustCMS/dev/release-notes.html
