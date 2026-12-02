//! The kit for AI agents in an application: `AGENTS.md` (the RustCMS block
//! between two markers), `CLAUDE.md` and the skills in `.claude/skills`.
//! `rustcms new` writes it; `rustcms agents` refreshes it without ever
//! replacing what the developer edited (checksums in `.rustcms/agents.json`,
//! like the SDK's `MANIFEST`). The links point at the guide of the RustCMS
//! version the application uses (its `Cargo.lock`), never at a secret.

use std::collections::BTreeMap;
use std::path::Path;
use std::process::{Command, ExitCode};

use anyhow::{Context, bail};
use include_dir::{Dir, include_dir};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::project::Project;
use crate::release;

static KIT: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/templates/agents");

const BEGIN: &str = "<!-- rustcms:agents:begin";
const END: &str = "<!-- rustcms:agents:end -->";
pub const STATE: &str = ".rustcms/agents.json";
const AGENTS: &str = "AGENTS.md";
const CLAUDE: &str = "CLAUDE.md";
const IMPORT: &str = "@AGENTS.md";
/// The last release whose guide has no Markdown copy (`llms.txt`, `md/`).
const LAST_WITHOUT_MARKDOWN: semver::Version = semver::Version::new(0, 15, 0);

/// The guide the kit links to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Docs {
    /// A release (a tag of RustCMS-Core, or a registry version).
    Release(semver::Version),
    /// A branch, a revision or a local checkout: the guide of `main`.
    Dev(semver::Version),
}

impl Docs {
    fn version(&self) -> &semver::Version {
        match self {
            Docs::Release(v) | Docs::Dev(v) => v,
        }
    }

    fn url(&self) -> String {
        match self {
            Docs::Release(v) => format!("{}/v/{v}/", release::PAGES),
            Docs::Dev(_) => format!("{}/dev/", release::PAGES),
        }
    }

    fn markdown(&self) -> bool {
        match self {
            Docs::Release(v) => *v > LAST_WITHOUT_MARKDOWN,
            Docs::Dev(_) => true,
        }
    }
}

/// What the templates see: no key, no credential, no path.
#[derive(Serialize)]
struct KitVars {
    name: String,
    version: String,
    docs: String,
    markdown: bool,
    dev: bool,
    skills: bool,
}

/// The guide of the `rustcms` package in a `Cargo.lock`, by its resolved source.
pub fn docs_from_lock(lock: &str) -> anyhow::Result<Docs> {
    let doc: toml::Table = lock.parse().context("Cargo.lock is not valid TOML")?;
    let packages = doc.get("package").and_then(toml::Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let found: Vec<&toml::Table> = packages
        .iter()
        .filter_map(toml::Value::as_table)
        .filter(|p| p.get("name").and_then(toml::Value::as_str) == Some("rustcms"))
        .collect();
    let [package] = found.as_slice() else {
        bail!("Cargo.lock has {} `rustcms` packages, expected one", found.len());
    };
    let version = package.get("version").and_then(toml::Value::as_str).context("`rustcms` has no version")?;
    let version = semver::Version::parse(version).with_context(|| format!("`rustcms` version {version}"))?;
    let Some(source) = package.get("source").and_then(toml::Value::as_str) else {
        return Ok(Docs::Dev(version)); // a path
    };
    if source.starts_with("registry+") || source.starts_with("sparse+") {
        return Ok(Docs::Release(version));
    }
    if let Some(git) = source.strip_prefix("git+") {
        let query = git.split_once('?').map(|(_, q)| q.split('#').next().unwrap_or_default()).unwrap_or_default();
        let tag = query.split('&').find_map(|kv| kv.strip_prefix("tag="));
        if tag == Some(format!("v{version}").as_str()) {
            return Ok(Docs::Release(version));
        }
    }
    Ok(Docs::Dev(version))
}

/// The guide of the application at `root`, from the lockfile Cargo uses for it.
fn docs_of(root: &Path, cargo: &dyn Fn() -> Command) -> anyhow::Result<Docs> {
    let path = crate::upgrade::lockfile(root, cargo)?;
    let lock = match std::fs::read_to_string(&path) {
        Ok(lock) => lock,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            bail!("no {}: run `cargo generate-lockfile` first", path.display())
        }
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    docs_from_lock(&lock)
}

fn digest(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// The kit rendered for `name` and `docs`: path in the application → contents.
fn render_kit(name: &str, docs: &Docs) -> anyhow::Result<BTreeMap<String, String>> {
    let vars = KitVars {
        name: name.to_owned(),
        version: docs.version().to_string(),
        docs: docs.url(),
        markdown: docs.markdown(),
        dev: matches!(docs, Docs::Dev(_)),
        skills: true,
    };
    let mut files = BTreeMap::new();
    let mut add = |dir: &Dir<'_>| -> anyhow::Result<()> {
        for file in dir.files() {
            let rel = file.path().to_string_lossy().replace('\\', "/");
            let out = match rel.strip_prefix("skills/") {
                Some(skill) => format!(".claude/skills/{skill}"),
                None => rel.clone(),
            };
            let template = file.contents_utf8().with_context(|| format!("{rel} is not UTF-8"))?;
            files.insert(out, crate::scaffold::render(template, &vars).with_context(|| format!("rendering {rel}"))?);
        }
        Ok(())
    };
    add(&KIT)?;
    fn walk<'a>(dir: &'a Dir<'a>, out: &mut Vec<&'a Dir<'a>>) {
        for sub in dir.dirs() {
            out.push(sub);
            walk(sub, out);
        }
    }
    let mut dirs = Vec::new();
    walk(&KIT, &mut dirs);
    for dir in dirs {
        add(dir)?;
    }
    Ok(files)
}

/// The RustCMS block of an `AGENTS.md`: `None` without markers; an error when
/// they are duplicated, missing or out of order.
fn block(text: &str) -> Result<Option<std::ops::Range<usize>>, String> {
    let begins: Vec<usize> = text.match_indices(BEGIN).map(|(i, _)| i).collect();
    let ends: Vec<usize> = text.match_indices(END).map(|(i, _)| i).collect();
    match (begins.as_slice(), ends.as_slice()) {
        ([], []) => Ok(None),
        ([b], [e]) if b < e => Ok(Some(*b..*e + END.len())),
        ([_], [_]) => Err("its end marker comes before its begin marker".into()),
        _ => Err(format!("it has {} begin and {} end markers, expected one of each", begins.len(), ends.len())),
    }
}

/// The version written in the begin marker of an `AGENTS.md`.
pub fn block_version(text: &str) -> Option<semver::Version> {
    let range = block(text).ok()??;
    let rest = text[range].strip_prefix(BEGIN)?.trim_start().strip_prefix('v')?;
    semver::Version::parse(rest.split_whitespace().next()?).ok()
}

pub struct Options {
    pub dry_run: bool,
    pub force: bool,
}

#[derive(Default, Debug)]
pub struct Report {
    pub written: Vec<String>,
    pub unchanged: Vec<String>,
    /// Edited since installed: kept (or replaced with `--force`).
    pub conflicts: Vec<String>,
    /// Not touched, with the reason.
    pub refused: Vec<(String, String)>,
    pub notes: Vec<String>,
}

#[derive(Serialize, serde::Deserialize, Default)]
struct State {
    version: String,
    files: BTreeMap<String, String>,
}

/// Writes or refreshes the kit of the application at `root`.
pub fn refresh(root: &Path, name: &str, docs: &Docs, options: &Options) -> anyhow::Result<Report> {
    let kit = render_kit(name, docs)?;
    let state_path = root.join(STATE);
    let (recorded, state_ok) = match std::fs::read_to_string(&state_path) {
        Ok(text) => match serde_json::from_str::<State>(&text) {
            Ok(state) => (state.files, true),
            Err(_) => (BTreeMap::new(), false),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (BTreeMap::new(), false),
        Err(e) => return Err(e).with_context(|| format!("reading {}", state_path.display())),
    };
    let mut report = Report::default();
    if !state_ok && kit.keys().any(|p| p != CLAUDE && root.join(p).exists()) {
        report.notes.push(format!(
            "{STATE} is missing or unreadable: existing kit files that differ from this version are kept \
             (compare them yourself, or replace them with --force)"
        ));
    }
    let mut next = BTreeMap::new();
    let write = |path: &Path, contents: &str| -> anyhow::Result<()> {
        if options.dry_run {
            return Ok(());
        }
        std::fs::create_dir_all(path.parent().expect("a file"))?;
        std::fs::write(path, contents).with_context(|| format!("writing {}", path.display()))
    };

    for (rel, fresh) in &kit {
        let path = root.join(rel);
        let current = match std::fs::read_to_string(&path) {
            Ok(text) => Some(text),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
        };
        if rel == CLAUDE {
            match current {
                None => {
                    write(&path, fresh)?;
                    report.written.push(rel.clone());
                }
                Some(text) if text.lines().any(|l| l.trim() == IMPORT) => report.unchanged.push(rel.clone()),
                Some(text) => {
                    write(&path, &format!("{IMPORT}\n\n{text}"))?;
                    report.written.push(rel.clone());
                    report.notes.push(format!("{CLAUDE}: added `{IMPORT}` at the top; the rest is yours"));
                }
            }
            continue;
        }
        // AGENTS.md is compared by its block only; any other file as a whole.
        let (fresh_part, current_part, splice): (&str, Option<String>, Option<std::ops::Range<usize>>) =
            if rel == AGENTS {
                let fresh_block = &fresh[block(fresh).expect("the template's markers").expect("a block")];
                match &current {
                    None => (fresh_block, None, None),
                    Some(text) => match block(text) {
                        Err(reason) => {
                            report.refused.push((rel.clone(), format!("{reason}: fix the markers by hand")));
                            keep(&mut next, &recorded, rel);
                            continue;
                        }
                        Ok(None) => {
                            report.refused.push((
                                rel.clone(),
                                format!(
                                    "no RustCMS block: add the lines `{BEGIN} v{} -->` and `{END}` where it goes",
                                    docs.version()
                                ),
                            ));
                            keep(&mut next, &recorded, rel);
                            continue;
                        }
                        Ok(Some(range)) => (fresh_block, Some(text[range.clone()].to_owned()), Some(range)),
                    },
                }
            } else {
                (fresh.as_str(), current.clone(), None)
            };
        let Some(current_part) = current_part else {
            write(&path, fresh)?;
            report.written.push(rel.clone());
            next.insert(rel.clone(), digest(fresh_part));
            continue;
        };
        if current_part == fresh_part {
            report.unchanged.push(rel.clone());
            next.insert(rel.clone(), digest(fresh_part));
            continue;
        }
        let untouched = recorded.get(rel).is_some_and(|h| *h == digest(&current_part));
        if !untouched && !options.force {
            report.conflicts.push(rel.clone());
            keep(&mut next, &recorded, rel);
            continue;
        }
        if !untouched {
            println!("{rel}: your changes are replaced (--force):");
            print_diff(&current_part, fresh_part);
            report.conflicts.push(rel.clone());
        }
        let contents = match (&current, splice) {
            (Some(text), Some(range)) => format!("{}{fresh_part}{}", &text[..range.start], &text[range.end..]),
            _ => fresh.clone(),
        };
        write(&path, &contents)?;
        report.written.push(rel.clone());
        next.insert(rel.clone(), digest(fresh_part));
    }

    let state = State { version: docs.version().to_string(), files: next };
    let text = format!("{}\n", serde_json::to_string_pretty(&state)?);
    if !options.dry_run && std::fs::read_to_string(&state_path).ok().as_deref() != Some(text.as_str()) {
        std::fs::create_dir_all(state_path.parent().expect("a file"))?;
        std::fs::write(&state_path, text).with_context(|| format!("writing {}", state_path.display()))?;
    }
    Ok(report)
}

/// The checksum recorded before, kept for a file left as it is.
fn keep(next: &mut BTreeMap<String, String>, recorded: &BTreeMap<String, String>, rel: &str) {
    if let Some(hash) = recorded.get(rel) {
        next.insert(rel.to_owned(), hash.clone());
    }
}

fn print_diff(before: &str, after: &str) {
    let old: Vec<&str> = before.lines().collect();
    let new: Vec<&str> = after.lines().collect();
    for line in old.iter().filter(|l| !new.contains(l)) {
        println!("  - {line}");
    }
    for line in new.iter().filter(|l| !old.contains(l)) {
        println!("  + {line}");
    }
}

/// `rustcms new`: the kit of a new application. `dev` when it builds RustCMS
/// from a local checkout or a parent workspace.
pub fn install_new(root: &Path, name: &str, dev: bool) -> anyhow::Result<()> {
    let version = semver::Version::parse(release::VERSION)?;
    let docs = if dev { Docs::Dev(version) } else { Docs::Release(version) };
    refresh(root, name, &docs, &Options { dry_run: false, force: false })?;
    Ok(())
}

/// `rustcms agents`.
pub fn run(project: &Project, options: &Options) -> anyhow::Result<ExitCode> {
    let docs = docs_of(&project.root, &crate::upgrade::cargo)?;
    if let Docs::Dev(_) = docs {
        println!(
            "note: RustCMS comes from a branch, a revision or a local checkout: the kit links to the guide of main"
        );
    }
    let report = refresh(&project.root, &project.package, &docs, options)?;
    print_report(&report, options, &docs);
    Ok(if report.refused.is_empty() && (options.force || report.conflicts.is_empty()) {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    })
}

fn print_report(report: &Report, options: &Options, docs: &Docs) {
    let verb = if options.dry_run { "would write" } else { "wrote" };
    for file in &report.written {
        println!("{verb} {file}");
    }
    for file in &report.unchanged {
        println!("up to date: {file}");
    }
    if !options.force {
        for file in &report.conflicts {
            println!("kept {file}: edited since it was installed (compare it with the new one, or --force)");
        }
    }
    for (file, reason) in &report.refused {
        println!("left {file} alone: {reason}");
    }
    for note in &report.notes {
        println!("note: {note}");
    }
    if options.dry_run {
        println!("(dry run: nothing written)");
    } else {
        println!("Kit for RustCMS {} ({}); commit it with {STATE}.", docs.version(), docs.url());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    fn lock(source: Option<&str>, version: &str) -> String {
        let source = source.map(|s| format!("source = \"{s}\"\n")).unwrap_or_default();
        format!(
            "version = 4\n\n[[package]]\nname = \"rustcms\"\nversion = \"{version}\"\n{source}\n[[package]]\nname = \"serde\"\nversion = \"1.0.0\"\n"
        )
    }

    #[test]
    fn the_guide_follows_the_resolved_source() {
        let core = "git+https://github.com/irisvn/RustCMS-Core";
        assert_eq!(
            docs_from_lock(&lock(Some(&format!("{core}?tag=v0.16.0#abc")), "0.16.0")).unwrap(),
            Docs::Release(v("0.16.0"))
        );
        assert_eq!(
            docs_from_lock(&lock(Some(&format!("{core}?tag=v0.16.0-rc.1#abc")), "0.16.0-rc.1")).unwrap(),
            Docs::Release(v("0.16.0-rc.1"))
        );
        assert_eq!(
            docs_from_lock(&lock(Some(&format!("{core}?branch=main#abc")), "0.16.0")).unwrap(),
            Docs::Dev(v("0.16.0"))
        );
        assert_eq!(
            docs_from_lock(&lock(Some(&format!("{core}?rev=abc#abc")), "0.16.0")).unwrap(),
            Docs::Dev(v("0.16.0"))
        );
        assert_eq!(docs_from_lock(&lock(Some(&format!("{core}#abc")), "0.16.0")).unwrap(), Docs::Dev(v("0.16.0")));
        // A tag that is not this version's (a fork's own tag): not the release guide.
        assert_eq!(
            docs_from_lock(&lock(Some(&format!("{core}?tag=mine#abc")), "0.16.0")).unwrap(),
            Docs::Dev(v("0.16.0"))
        );
        assert_eq!(docs_from_lock(&lock(None, "0.16.0")).unwrap(), Docs::Dev(v("0.16.0")));
        assert_eq!(
            docs_from_lock(&lock(Some("registry+https://github.com/rust-lang/crates.io-index"), "0.16.0")).unwrap(),
            Docs::Release(v("0.16.0"))
        );
        assert!(docs_from_lock("version = 4\n").is_err(), "no rustcms package");
    }

    #[test]
    fn urls_and_markdown_by_version() {
        assert_eq!(Docs::Release(v("0.16.0")).url(), "https://irisvn.github.io/RustCMS/v/0.16.0/");
        assert_eq!(Docs::Dev(v("0.16.0")).url(), "https://irisvn.github.io/RustCMS/dev/");
        assert!(!Docs::Release(v("0.15.0")).markdown());
        assert!(Docs::Release(v("0.15.1-rc.1")).markdown());
        assert!(Docs::Dev(v("0.15.0")).markdown());
    }

    #[test]
    fn the_kit_has_no_secret_and_links_to_its_version() {
        let kit = render_kit("blog", &Docs::Release(v("0.16.0"))).unwrap();
        let expected = [
            "AGENTS.md",
            "CLAUDE.md",
            ".claude/skills/rustcms-api/SKILL.md",
            ".claude/skills/rustcms-database/SKILL.md",
            ".claude/skills/rustcms-extension/SKILL.md",
            ".claude/skills/rustcms-jobs/SKILL.md",
            ".claude/skills/rustcms-resource/SKILL.md",
            ".claude/skills/rustcms-upgrade/SKILL.md",
        ];
        assert_eq!(kit.keys().map(String::as_str).collect::<Vec<_>>().len(), expected.len());
        for path in expected {
            assert!(kit.contains_key(path), "{path}");
        }
        for (path, text) in &kit {
            for forbidden in ["APP_KEY=", "base64:", "docs/core", "{{", "{%"] {
                assert!(!text.contains(forbidden), "{path} contains {forbidden}");
            }
            for url in text.split_whitespace().filter(|w| w.contains("irisvn.github.io/RustCMS/")) {
                assert!(url.contains("/RustCMS/v/0.16.0/"), "{path}: {url}");
            }
            if let Some(skill) = path.strip_prefix(".claude/skills/") {
                let name = skill.split('/').next().unwrap();
                let front = text.strip_prefix("---\n").and_then(|t| t.split_once("\n---\n")).expect("frontmatter").0;
                assert!(front.lines().any(|l| l == format!("name: {name}")), "{path}: name");
                assert!(front.lines().any(|l| l.starts_with("description: ") && l.len() > 40), "{path}: description");
            }
        }
        let agents = &kit["AGENTS.md"];
        assert!(agents.contains("<!-- rustcms:agents:begin v0.16.0 -->"));
        assert!(agents.contains("llms.txt"));
        for rule in [
            "Deny by default",
            "Only declared columns",
            "RbacService",
            "Encrypted<T>",
            "sealed envelope",
            "record()",
            "audit log",
            "Content Security Policy",
            "AppBuilder::schedule",
            "rustcms::migration",
            "xact_lock",
            "db_test!",
            "two weeks",
        ] {
            assert!(agents.contains(rule), "AGENTS.md lacks the rule on {rule}");
        }
        let old = render_kit("blog", &Docs::Release(v("0.15.0"))).unwrap();
        assert!(!old["AGENTS.md"].contains("llms.txt"), "no Markdown before it existed");
        let dev = render_kit("blog", &Docs::Dev(v("0.16.0"))).unwrap();
        assert!(dev["AGENTS.md"].contains("/RustCMS/dev/") && dev["AGENTS.md"].contains("local checkout"));
    }

    /// Every `rustcms <command>` the kit mentions exists, with the options it uses.
    #[test]
    fn every_command_in_the_kit_exists() {
        use clap::CommandFactory;
        let cli = crate::Cli::command();
        let runtime = rustcms_core::console::command()
            .subcommands(rustcms_core::queue::definitions())
            .subcommands(rustcms_core::crypto::definitions())
            .subcommands(rustcms_core::schedule::definitions())
            .subcommands(rustcms_auth::commands::definitions())
            .subcommands(rustcms_admin::panel::provider::command_definitions());
        let kit = render_kit("blog", &Docs::Release(v("0.16.0"))).unwrap();
        let mut checked = 0;
        for (path, text) in &kit {
            for found in text.split("rustcms ").skip(1) {
                // The command ends with its code span, its line or a comment.
                let end = found.find(['`', '\n', '#', '|', ')', ',']).unwrap_or(found.len());
                let words: Vec<&str> = found[..end].split_whitespace().collect();
                let Some(name) = words.first() else { continue };
                if !name.chars().all(|c| c.is_ascii_lowercase() || c == ':' || c == '-') || name.ends_with(':') {
                    continue; // prose ("rustcms comes from…")
                }
                let command = cli.find_subcommand(name).or_else(|| runtime.find_subcommand(name));
                let command = command.unwrap_or_else(|| panic!("{path}: `rustcms {name}` is not a command"));
                for flag in words.iter().skip(1).filter(|w| w.starts_with("--")) {
                    let flag = flag.trim_start_matches('-');
                    // `serve --watch` is this command's own (watch.rs), not the application's.
                    if (*name, flag) == ("serve", "watch") {
                        continue;
                    }
                    assert!(
                        command.get_arguments().any(|a| a.get_long() == Some(flag)),
                        "{path}: `rustcms {name}` has no --{flag}"
                    );
                }
                checked += 1;
            }
        }
        assert!(checked > 20, "{checked} commands checked");
    }

    fn app() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }
    const OPTS: Options = Options { dry_run: false, force: false };
    fn read(root: &Path, rel: &str) -> String {
        std::fs::read_to_string(root.join(rel)).unwrap()
    }

    #[test]
    fn installs_then_a_second_run_changes_nothing() {
        let dir = app();
        let docs = Docs::Release(v("0.16.0"));
        let first = refresh(dir.path(), "blog", &docs, &OPTS).unwrap();
        assert_eq!(first.written.len(), 8);
        let state = read(dir.path(), STATE);
        let second = refresh(dir.path(), "blog", &docs, &OPTS).unwrap();
        assert!(second.written.is_empty() && second.conflicts.is_empty(), "{second:?}");
        assert_eq!(read(dir.path(), STATE), state);
        // A fresh clone has the same files and the committed state: same result.
        assert!(!state.contains("time") && state.contains("\"AGENTS.md\""));
    }

    #[test]
    fn a_new_version_replaces_untouched_files_and_keeps_edited_ones() {
        let dir = app();
        let root = dir.path();
        refresh(root, "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        let skill = ".claude/skills/rustcms-api/SKILL.md";
        std::fs::write(root.join(skill), "mine\n").unwrap();
        // Outside the block: the developer's own notes, kept on refresh.
        let agents = read(root, AGENTS).replace("# blog: notes for AI agents", "# blog\n\nOur own rule.");
        std::fs::write(root.join(AGENTS), &agents).unwrap();
        let report = refresh(root, "blog", &Docs::Release(v("0.17.0")), &OPTS).unwrap();
        assert_eq!(report.conflicts, vec![skill.to_owned()]);
        assert_eq!(read(root, skill), "mine\n");
        let agents = read(root, AGENTS);
        assert!(agents.contains("Our own rule.") && agents.contains("begin v0.17.0"), "{agents}");
        assert!(read(root, ".claude/skills/rustcms-jobs/SKILL.md").contains("/v/0.17.0/"));
        // Still edited: still kept; --force replaces it.
        assert_eq!(
            refresh(root, "blog", &Docs::Release(v("0.17.0")), &OPTS).unwrap().conflicts,
            vec![skill.to_owned()]
        );
        refresh(root, "blog", &Docs::Release(v("0.17.0")), &Options { dry_run: false, force: true }).unwrap();
        assert!(read(root, skill).contains("/v/0.17.0/"));
    }

    #[test]
    fn an_edited_block_is_kept() {
        let dir = app();
        let root = dir.path();
        refresh(root, "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        let edited = read(root, AGENTS).replace("Deny by default.", "Deny by default, always.");
        std::fs::write(root.join(AGENTS), &edited).unwrap();
        let report = refresh(root, "blog", &Docs::Release(v("0.17.0")), &OPTS).unwrap();
        assert_eq!(report.conflicts, vec![AGENTS.to_owned()]);
        assert_eq!(read(root, AGENTS), edited);
    }

    #[test]
    fn bad_or_missing_markers_leave_agents_md_alone() {
        let docs = Docs::Release(v("0.16.0"));
        for (text, reason) in [
            ("# Ours\n", "no RustCMS block"),
            (
                "<!-- rustcms:agents:begin v1 -->\n<!-- rustcms:agents:begin v1 -->\n<!-- rustcms:agents:end -->\n",
                "2 begin",
            ),
            ("<!-- rustcms:agents:begin v1 -->\n", "1 begin and 0 end"),
            ("<!-- rustcms:agents:end -->\n<!-- rustcms:agents:begin v1 -->\n", "before its begin"),
        ] {
            let dir = app();
            std::fs::write(dir.path().join(AGENTS), text).unwrap();
            let report = refresh(dir.path(), "blog", &docs, &OPTS).unwrap();
            assert_eq!(read(dir.path(), AGENTS), text);
            assert!(report.refused.iter().any(|(f, r)| f == AGENTS && r.contains(reason)), "{text}: {report:?}");
            assert!(dir.path().join(".claude/skills/rustcms-api/SKILL.md").exists(), "the rest is installed");
        }
    }

    #[test]
    fn an_existing_claude_md_is_kept_and_gets_the_import() {
        let dir = app();
        std::fs::write(dir.path().join(CLAUDE), "# Ours\n").unwrap();
        refresh(dir.path(), "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        assert_eq!(read(dir.path(), CLAUDE), "@AGENTS.md\n\n# Ours\n");
        refresh(dir.path(), "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        assert_eq!(read(dir.path(), CLAUDE), "@AGENTS.md\n\n# Ours\n", "added once");
    }

    #[test]
    fn without_the_state_existing_files_are_never_overwritten() {
        let dir = app();
        let root = dir.path();
        refresh(root, "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        for state in [None, Some("not json")] {
            match state {
                None => std::fs::remove_file(root.join(STATE)).unwrap(),
                Some(text) => std::fs::write(root.join(STATE), text).unwrap(),
            }
            std::fs::remove_file(root.join(".claude/skills/rustcms-db/SKILL.md")).ok();
            let report = refresh(root, "blog", &Docs::Release(v("0.17.0")), &OPTS).unwrap();
            assert!(report.conflicts.contains(&".claude/skills/rustcms-api/SKILL.md".to_owned()), "{report:?}");
            assert!(read(root, ".claude/skills/rustcms-api/SKILL.md").contains("/v/0.16.0/"));
            assert!(!report.notes.is_empty());
            // Back to a known state for the next case.
            refresh(root, "blog", &Docs::Release(v("0.16.0")), &Options { dry_run: false, force: true }).unwrap();
        }
    }

    #[test]
    fn a_dry_run_writes_nothing() {
        let dir = app();
        let report =
            refresh(dir.path(), "blog", &Docs::Release(v("0.16.0")), &Options { dry_run: true, force: false }).unwrap();
        assert_eq!(report.written.len(), 8);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn the_block_version_is_read_back() {
        let kit = render_kit("blog", &Docs::Release(v("0.16.0"))).unwrap();
        assert_eq!(block_version(&kit["AGENTS.md"]), Some(v("0.16.0")));
        assert_eq!(block_version("# none\n"), None);
    }
}
