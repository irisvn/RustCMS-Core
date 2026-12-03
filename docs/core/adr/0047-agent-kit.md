# ADR 0047: A kit for AI agents in applications, and the guide as Markdown

- Status: accepted (unreleased)
- Date: 2026-12-03
- Plan: `docs/core/plans/agent-kit-and-dev.md` (part A)

## Context

Developers build RustCMS applications with AI coding agents. An agent that
does not know the framework's conventions writes code that compiles but breaks
its rules (authorizing after reading the body, serializing a secret column,
spawning its own loops), and reads whatever version of the guide a search
returns. Laravel ships the same idea (an `AGENTS.md` and skills in a new
application). The guide must not be embedded in the binary (repository rule),
and an application may use a release tag, a branch or a local checkout.

## Decision

1. **The guide as Markdown, per version.** `docs/guide/scripts/markdown.mjs`
   runs in `npm run build`, next to the HTML of the same build: `md/<page>.md`
   (snippet imports resolved with the same region logic as `check-snippets`,
   links and images made absolute URLs of that version, `{#id}` removed, the
   home page turned into contents), `llms.txt` (the sidebar's pages in order,
   one-line summaries) and `llms-full.txt`. Blocks come from markdown-it
   (the major VitePress bundles) with VitePress's snippet rule ported and
   its containers (markdown-it-container) registered in its order; front
   matter is masked, so
   code, lists, quotes and imports are what VitePress sees; inside prose,
   code spans, link titles, angle and parenthesized destinations, reference
   definitions and HTML attributes are scanned in order; the sidebar is
   loaded as data. Hand-written block scanners were tried and kept missing
   CommonMark cases (containers ending fences, list content columns). Anchors are kept as written: `check-site`
   validates them on the HTML.
2. **The kit**, in `crates/rustcms-cli/templates/agents`: `AGENTS.md` (commands,
   generators, layout, the rules that keep an application safe), `CLAUDE.md`
   (`@AGENTS.md` and the developer's notes) and six skills in
   `.claude/skills/rustcms-*`, mostly links to the guide. No code is written
   by hand in the kit: samples stay in the guide, imported from compiled code.
   The render context holds the application's name, the version and the guide's
   URL only.
3. **The guide of the application's version**: `rustcms agents` reads the
   `rustcms` package the application depends on (its edge in the lockfile
   Cargo uses, a workspace's too): a tag `vX.Y.Z` of that version on
   RustCMS-Core (or a registry version) → `/v/X.Y.Z/`; a branch, a revision,
   a path or another repository → `/dev/` with a warning. Versions before
   0.15.0 are refused (the kit's text would not be true for them). `rustcms new` uses the
   command's version (`/dev/` for `--rustcms-path`).
4. **Never overwrite the developer's edits**: `.rustcms/agents.json` records
   the checksum of each file as installed (for `AGENTS.md`, of the block
   between `<!-- rustcms:agents:begin vX.Y.Z -->` and
   `<!-- rustcms:agents:end -->` only, whole lines outside code blocks as
   pulldown-cmark parses them, so
   notes outside it stay; line endings normalized). Files are written
   atomically and never through a symbolic link. A refresh
   replaces only what is unchanged since it was installed; edited files are
   kept and reported (`--force` replaces them after printing the diff);
   bad markers are refused; a missing state file makes every differing file
   count as edited. `CLAUDE.md` is never replaced. The state is stable (sorted,
   no time) and committed with the kit.
5. **Checked on both sides**: unit tests check the kit (files, frontmatter, the
   required rules, no secret, every `rustcms` command and option it mentions
   exists in the merged `docs:cli` registry); `check-kit.mjs` checks every
   guide link of the kit against the built guide in the `guide` CI job, which
   runs on every commit, so a guide change cannot break the kit silently.

## Consequences

- A new rule of the repository that applications must follow also goes into
  the kit's `AGENTS.md` (and its unit test's list).
- The examples carry the kit (`just generated` refreshes it); a version bump
  changes their block.
- Versions up to 0.15.0 have no Markdown guide: their kit says so.
- Not done: an MCP server, embedding the guide, `rustcms dev` (part B of the plan).
