# Releasing

What a release publishes and why: [ADR 0025](../adr/0025-distribution.md).

## Once

- Environment `pages` in RustCMS-Core (Settings → Environments), deployment
  branches and tags: *Selected*, branch `main` and tag `v*`. Its secret
  `DIST_TOKEN`: a fine-grained personal access token, repository access *only*
  `irisvn/RustCMS`, permission *Contents: read and write*. Only the jobs that
  declare the environment (`token`, `publish`, `attach` of Release; `publish`
  of Docs)
  see it; the jobs that run npm packages never do. It expires: set a reminder;
  a release with an expired token fails in `token`, before any build: re-run
  the failed jobs after
  `gh secret set DIST_TOKEN --env pages -R irisvn/RustCMS-Core`.
- Pages of irisvn/RustCMS: source "Deploy from a branch", `gh-pages`, `/`
  (`gh api repos/irisvn/RustCMS/pages -X POST -f 'source[branch]=gh-pages' -f 'source[path]=/'`).

## A release

1. `just release-bump X.Y.Z` (or `X.Y.Z-rc.N`): every version of the
   workspace, the examples' metadata and `Cargo.lock`.
2. `docs/core/CHANGELOG.md`: a `## [X.Y.Z] — date` section (a release
   candidate may stay under `[Unreleased]`; its notes are taken from there).
   `docs/guide/src/upgrade.md`: the steps from the previous version;
   `docs/guide/src/release-notes.md`: what the release brings. Not bumped by
   the script: the SDK's `VERSION` (`admin-ui/sdk/VERSION`, copied to
   `crates/rustcms-cli/templates/sdk` and `examples/demo/resources/admin/sdk`;
   `just generated` checks the copies) and the `tag = "vX.Y.Z"` pins in the
   guide's installation and deployment pages and in
   `docs/core/guides/deployment.vi.md`.
3. Gate, commit, push `main` (or merge the pull request that holds the
   bump), then `git tag vX.Y.Z && git push origin vX.Y.Z`. The tagged commit
   must be on `main`.
4. Watch the Release workflow: `verify` (versions; the commit is on `main`),
   `token`, `ci` (waits for a CI run that passed the tagged commit's code, see
   [CI runs once per code](#ci-runs-once-per-code); nothing is tested twice),
   `docs`, one `target` job per Linux build and `macos` (each: build, package,
   install with the script, new application from the tag, build, test; the
   steps are `.github/actions/release-target`), then `publish` (the release
   and Pages with the Linux builds) and `attach` (the macOS build joins the
   published release). A newer push to `main` cancels the older CI run: tag
   the last commit or re-run its CI. Until `macos` ends, the run holds the
   `release` group: a newer tag's release waits for it.

Never move or delete a published tag: applications depend on it. A broken
release is fixed by the next one.

## When something fails

- `verify`: a version does not match the tag. Delete the tag (not yet
  published), fix with `release-bump`, tag again.
- `ci` (the CI run of the commit failed or was cancelled) or a Linux
  `target`: nothing was published. A cancelled CI run: re-run it, then re-run the
  Release workflow. Fix on `main`, delete and
  re-create the tag only if no release exists for it on irisvn/RustCMS;
  otherwise release the next patch version.
- `publish`: re-run the job. A draft release gets its missing assets; a
  published one is left alone; Pages and `main` are only committed when they
  change.
- `macos` (a macOS runner can wait long or be cancelled for capacity) or
  `attach`: the release is out for Linux; macOS installs and `self-update`
  fail to download the archive until the build is attached (and, for the
  moment between the archive and the new `SHA256SUMS`, with "SHA256SUMS has
  no single entry"). Re-run the failed jobs: `attach` adds the archive, then rewrites
  `SHA256SUMS` and `manifest.json` with its entry, and checks every checksum.

## CI runs once per code

`scripts/ci-fingerprint.sh` hashes the code of a commit: every tracked file
except `docs/` (but the generated command reference and the error codes page,
which code reads) and the top-level Markdown files. A CI run that ran and passed
every code job, `guide` and `security` uploads the artifact
`ci-passed-<fingerprint>` (job `passed`, kept 90 days); `cli-macos` is not
part of it (a macOS runner can wait long; the release tests its macOS build
before attaching it). `scripts/ci-passed.sh` finds it and trusts no name: the
run must be a CI run of this repository (pull requests from forks never
count) whose job `passed` succeeded and whose commit has that fingerprint, so the workflow that wrote the record
is the one of the code it vouches for. Then:

- a later CI run of the same code (the pull request merged as it is, a commit
  that changes only docs) skips the code jobs: only `changes`, `guide` and
  `security` run, in a minute or two;
- Release's `ci` accepts it at once, whichever commit it ran on.

A run counts by fingerprint only: a pull request rebased on the latest `main`
and merged as it is (rebase merge) gives `main` the code its CI passed;
if `main` gained code meanwhile, the push to `main` runs everything. A
pull request's run tested the merge with `main` of that moment, but is
matched by its head commit: keep the branch up to date before merging. A new test
that reads a file under `docs/` adds it to the script.

## Worktrees

`just worktree BRANCH [BASE]` creates `../RustCMS-<branch>` with a
copy-on-write clone of `target/` (APFS, or a reflink; a full copy on a file
system without either, which takes the disk at once): dependencies are not
built again, and a copy-on-write clone takes no disk until it changes. Never share one `CARGO_TARGET_DIR`
between worktrees: cargo can reuse another worktree's build of a crate
(stale code, false passes).

## The guide without a release

The `Docs` workflow (Actions → Docs → Run workflow, from `main`):

- `dev`: the guide of `main` at `/dev/` (a banner says it is unreleased,
  search engines skip it).
- `stable`: a fix to the guide of the latest release. Branch
  `docs/vX.Y.Z` from the tag `vX.Y.Z` (the version in `latest.txt`),
  cherry-pick the doc-only commits, push the branch, run the workflow. It
  refuses a branch that does not contain the tag or changes anything but
  `docs/guide/` (and `examples/demo/tests/docs_snippets.rs`). It rewrites the
  root guide and `/v/X.Y.Z/`; `install.sh` and `latest.txt` stay. Releases
  before the move to VitePress cannot be republished this way.

Release and Docs write `gh-pages` one at a time (job concurrency group
`gh-pages`). GitHub keeps one waiting run per group: a run that was
replaced while waiting shows as cancelled; run it again.
`scripts/pages-publish.sh` places the guides (tested by
`scripts/test-pages-publish.sh`); a built guide never contains `install.sh`,
`latest.txt`, `v/`, `dev/`, `CNAME`, `.nojekyll` or a symlink.

## Release candidates

`X.Y.Z-rc.N` is published as a pre-release: the guide under `/v/X.Y.Z-rc.N/`
only, `latest.txt`, the root guide and the install scripts are untouched.
Install one with `RUSTCMS_VERSION=vX.Y.Z-rc.N`.
