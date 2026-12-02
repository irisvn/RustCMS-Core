---
name: rustcms-upgrade
description: Upgrade this application to a newer RustCMS release. Use when the user asks to update RustCMS or the rustcms command.
---

# Upgrading RustCMS (from 0.15.0)

1. `rustcms self-update` (the command), then in the application
   `rustcms upgrade --dry-run` to see the change, and `rustcms upgrade`.
2. Read the upgrade guide of the **new** version from your current one:
   migrations to run, breaking changes, rollback notes.
3. `rustcms migrate`, `cargo test`, `cargo clippy --all-targets -- -D warnings`.
4. `rustcms agents` refreshes `AGENTS.md` and these skills for the new version
   (your own edits are kept and reported).

Read:
- Upgrade guide: https://irisvn.github.io/RustCMS/dev/upgrade.html
- Release notes: https://irisvn.github.io/RustCMS/dev/release-notes.html
