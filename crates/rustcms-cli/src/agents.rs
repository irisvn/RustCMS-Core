//! The kit for AI agents in an application: `AGENTS.md` (the RustCMS block
//! between two markers), `CLAUDE.md` and the skills in `.claude/skills`.
//! `rustcms new` writes it; `rustcms agents` refreshes it without ever
//! replacing what the developer edited (checksums in `.rustcms/agents.json`,
//! like the SDK's `MANIFEST`). The links point at the guide of the RustCMS
//! version the application uses (its `Cargo.lock`), never at a secret.
//! ADR 0047.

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

const BEGIN: &str = "<!-- rustcms:agents:begin v";
const END: &str = "<!-- rustcms:agents:end -->";
/// Anything that looks like a marker: a line holding it that is not exactly a
/// marker is refused rather than guessed.
const MARKER: &str = "rustcms:agents:";
pub const STATE: &str = ".rustcms/agents.json";
const AGENTS: &str = "AGENTS.md";
const CLAUDE: &str = "CLAUDE.md";
const IMPORT: &str = "@AGENTS.md";
/// The last release whose guide has no Markdown copy (`llms.txt`, `md/`).
const LAST_WITHOUT_MARKDOWN: semver::Version = semver::Version::new(0, 15, 0);
/// The oldest release the kit's text is true for (encrypted columns,
/// schedules, React pages, `AdminRoutes` streams and sockets).
const OLDEST: semver::Version = semver::Version::new(0, 15, 0);

/// The guide the kit links to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Docs {
    /// A release of RustCMS-Core (its tag), or a registry version.
    Release(semver::Version),
    /// A branch, a revision, a local checkout or another repository: the guide of `main`.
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

/// `github.com/x/y` from a Cargo git source or a repository URL, whatever
/// the transport: `https://`, `ssh://git@`, `git@host:path`.
fn repository(url: &str) -> String {
    let url = url.strip_prefix("git+").unwrap_or(url);
    let url = url.split(['?', '#']).next().unwrap_or_default();
    let url = url.split_once("://").map_or(url, |(_, rest)| rest);
    let url = url.split_once('@').map_or(url, |(user, rest)| if user.contains('/') { url } else { rest });
    let url = url.replacen(':', "/", 1);
    url.trim_end_matches('/').trim_end_matches(".git").to_ascii_lowercase()
}

/// A Cargo source without its resolved commit (`#…`): what a dependency edge names.
fn unpinned(source: &str) -> &str {
    source.split('#').next().unwrap_or_default()
}

/// The guide of the `rustcms` package that `app` depends on in a `Cargo.lock`
/// (a workspace lock may hold several), by its resolved source.
pub fn docs_from_lock(lock: &str, app: &str) -> anyhow::Result<Docs> {
    let doc: toml::Table = lock.parse().context("Cargo.lock is not valid TOML")?;
    let packages: Vec<&toml::Table> = doc
        .get("package")
        .and_then(toml::Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(toml::Value::as_table)
        .collect();
    let str_of = |p: &toml::Table, key: &str| p.get(key).and_then(toml::Value::as_str).map(str::to_owned);
    let candidates: Vec<&toml::Table> =
        packages.iter().copied().filter(|p| str_of(p, "name").as_deref() == Some("rustcms")).collect();
    // The application's own edge, `rustcms [version] [(source)]`, picks one:
    // the local package of that name (no source), not a namesake from a registry.
    let edge = packages
        .iter()
        .filter(|p| str_of(p, "name").as_deref() == Some(app) && !p.contains_key("source"))
        .flat_map(|p| p.get("dependencies").and_then(toml::Value::as_array).cloned().unwrap_or_default())
        .filter_map(|d| d.as_str().map(str::to_owned))
        .find(|d| d.split_whitespace().next() == Some("rustcms"));
    let chosen: Vec<&toml::Table> = match &edge {
        Some(edge) => {
            let mut parts = edge.split_whitespace().skip(1);
            let version = parts.next();
            let source = edge.split_once('(').map(|(_, s)| s.trim_end_matches(')'));
            candidates
                .iter()
                .copied()
                .filter(|p| version.is_none_or(|v| str_of(p, "version").as_deref() == Some(v)))
                .filter(|p| source.is_none_or(|s| str_of(p, "source").is_some_and(|ps| unpinned(&ps) == unpinned(s))))
                .collect()
        }
        None => candidates,
    };
    let [package] = chosen.as_slice() else {
        bail!("cannot tell which `rustcms` package {app} uses in Cargo.lock ({} found)", chosen.len());
    };
    let version = str_of(package, "version").context("`rustcms` has no version in Cargo.lock")?;
    let version = semver::Version::parse(&version).with_context(|| format!("`rustcms` version {version}"))?;
    let Some(source) = str_of(package, "source") else {
        return Ok(Docs::Dev(version)); // a path
    };
    if source.starts_with("registry+") || source.starts_with("sparse+") {
        return Ok(Docs::Release(version));
    }
    if source.starts_with("git+") && repository(&source) == repository(release::CORE_REPOSITORY) {
        let query = source.split_once('?').map(|(_, q)| q.split('#').next().unwrap_or_default()).unwrap_or_default();
        let tag = query.split('&').find_map(|kv| kv.strip_prefix("tag="));
        if tag == Some(format!("v{version}").as_str()) {
            return Ok(Docs::Release(version));
        }
    }
    Ok(Docs::Dev(version))
}

/// The guide of the application at `root`, from the lockfile Cargo uses for it.
fn docs_of(root: &Path, app: &str, cargo: &dyn Fn() -> Command) -> anyhow::Result<Docs> {
    let path = crate::upgrade::lockfile(root, cargo)?;
    let lock = match std::fs::read_to_string(&path) {
        Ok(lock) => lock,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            bail!("no {}: run `cargo generate-lockfile` first", path.display())
        }
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    docs_from_lock(&lock, app)
}

/// Line endings do not count: a kit checked out with CRLF is not "edited".
fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n")
}

fn digest(text: &str) -> String {
    hex::encode(Sha256::digest(normalize(text).as_bytes()))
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
    fn walk(dir: &Dir<'_>, vars: &KitVars, files: &mut BTreeMap<String, String>) -> anyhow::Result<()> {
        for file in dir.files() {
            let rel = file.path().to_string_lossy().replace('\\', "/");
            let out = match rel.strip_prefix("skills/") {
                Some(skill) => format!(".claude/skills/{skill}"),
                None => rel.clone(),
            };
            let template = file.contents_utf8().with_context(|| format!("{rel} is not UTF-8"))?;
            files.insert(out, crate::scaffold::render(template, vars).with_context(|| format!("rendering {rel}"))?);
        }
        for sub in dir.dirs() {
            walk(sub, vars, files)?;
        }
        Ok(())
    }
    let mut files = BTreeMap::new();
    walk(&KIT, &vars, &mut files)?;
    Ok(files)
}

/// The lines of a Markdown text outside code blocks, with their byte offset.
/// A CommonMark parser tells code apart (fences and indented code, in lists
/// and quotes too, ended with their container), as Claude Code and editors do.
fn prose_lines(text: &str) -> Vec<(usize, &str)> {
    use pulldown_cmark::{Event, Parser, Tag};
    let code: Vec<std::ops::Range<usize>> = Parser::new(text)
        .into_offset_iter()
        .filter_map(|(event, range)| matches!(event, Event::Start(Tag::CodeBlock(_))).then_some(range))
        .collect();
    let mut out = Vec::new();
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        // Code if any of it is (in a quote, the block starts after `> `).
        let end = start + line.trim_end_matches(['\n', '\r']).len();
        if !line.trim().is_empty() && !code.iter().any(|r| r.start < end && start < r.end) {
            out.push((start, line));
        }
    }
    out
}

/// The RustCMS block of an `AGENTS.md`, from its begin marker line to its end
/// marker line: `None` without markers. Only whole lines outside code fences
/// count; a line that mentions a marker otherwise, or a duplicated, missing
/// or misplaced marker, is an error (the file is left alone).
fn block(text: &str) -> Result<Option<std::ops::Range<usize>>, String> {
    let mut begins = Vec::new();
    let mut ends = Vec::new();
    for (start, line) in prose_lines(text) {
        let number = text[..start].matches('\n').count();
        let trimmed = line.trim();
        if !trimmed.contains(MARKER) {
            continue;
        }
        let end_of_line = start + line.trim_end_matches(['\n', '\r']).len();
        if trimmed == END {
            ends.push(end_of_line);
        } else if let Some(version) = trimmed.strip_prefix(BEGIN).and_then(|r| r.strip_suffix(" -->"))
            && semver::Version::parse(version).is_ok()
        {
            begins.push(start);
        } else {
            return Err(format!("line {} is not a valid marker: `{trimmed}`", number + 1));
        }
    }
    match (begins.as_slice(), ends.as_slice()) {
        ([], []) => Ok(None),
        ([b], [e]) if b < e => Ok(Some(*b..*e)),
        ([_], [_]) => Err("its end marker comes before its begin marker".into()),
        _ => Err(format!("it has {} begin and {} end markers, expected one of each", begins.len(), ends.len())),
    }
}

/// The version written in the begin marker of an `AGENTS.md`.
pub fn block_version(text: &str) -> Option<semver::Version> {
    let range = block(text).ok()??;
    let first = text[range].lines().next()?.trim();
    semver::Version::parse(first.strip_prefix(BEGIN)?.strip_suffix(" -->")?).ok()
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

/// `root/rel` when no part of it below `root` is a symbolic link: the kit
/// never writes through a link, inside the application or out of it.
fn inside(root: &Path, rel: &str) -> anyhow::Result<std::path::PathBuf> {
    let mut path = root.to_path_buf();
    for part in rel.split('/') {
        path.push(part);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                bail!("{} is a symbolic link: the kit is not written through it", path.display())
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
        }
    }
    Ok(root.join(rel))
}

/// Written next to the file, then renamed over it: a failure leaves the old file whole.
fn write_atomic(path: &Path, contents: &str) -> anyhow::Result<()> {
    let dir = path.parent().expect("a file");
    std::fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).with_context(|| format!("writing in {}", dir.display()))?;
    std::io::Write::write_all(&mut temp, contents.as_bytes())?;
    // The file's permissions are kept; a new file gets the usual 0644, not the temporary 0600.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(path).map_or(0o644, |m| m.permissions().mode() & 0o7777);
        temp.as_file().set_permissions(std::fs::Permissions::from_mode(mode))?;
    }
    temp.persist(path).with_context(|| format!("writing {}", path.display()))?;
    Ok(())
}

/// Writes or refreshes the kit of the application at `root`.
pub fn refresh(root: &Path, name: &str, docs: &Docs, options: &Options) -> anyhow::Result<Report> {
    if docs.version() < &OLDEST {
        bail!(
            "the kit is written for RustCMS {OLDEST} and later; this application uses {}: `rustcms upgrade` first",
            docs.version()
        );
    }
    let kit = render_kit(name, docs)?;
    let state_path = inside(root, STATE)?;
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
        if options.dry_run { Ok(()) } else { write_atomic(path, contents) }
    };

    for (rel, fresh) in &kit {
        let path = inside(root, rel)?;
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
                Some(text) if prose_lines(&text).iter().any(|(_, l)| l.trim() == IMPORT) => {
                    report.unchanged.push(rel.clone())
                }
                Some(text) => {
                    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
                    write(&path, &format!("{IMPORT}{newline}{newline}{text}"))?;
                    report.written.push(rel.clone());
                    report.notes.push(format!("{CLAUDE}: added `{IMPORT}` at the top; the rest is yours"));
                }
            }
            continue;
        }
        // AGENTS.md is compared by its block only; any other file as a whole.
        let (fresh_part, current_part, splice) = if rel == AGENTS {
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
                                "no RustCMS block: add the lines `{BEGIN}{} -->` and `{END}` where it goes",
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
        if normalize(&current_part) == normalize(fresh_part) {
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
            print_diff(&normalize(&current_part), fresh_part);
            report.conflicts.push(rel.clone());
        }
        // The file's own line endings are kept.
        let crlf = current.as_deref().is_some_and(|t| t.contains("\r\n"));
        let fresh_part = if crlf { fresh_part.replace('\n', "\r\n") } else { fresh_part.to_owned() };
        let contents = match (&current, splice) {
            (Some(text), Some(range)) => format!("{}{fresh_part}{}", &text[..range.start], &text[range.end..]),
            _ => fresh_part.clone(),
        };
        write(&path, &contents)?;
        report.written.push(rel.clone());
        next.insert(rel.clone(), digest(&fresh_part));
    }

    let state = State { version: docs.version().to_string(), files: next };
    let text = format!("{}\n", serde_json::to_string_pretty(&state)?);
    if !options.dry_run && std::fs::read_to_string(&state_path).ok().as_deref() != Some(text.as_str()) {
        write_atomic(&state_path, &text)?;
    }
    Ok(report)
}

/// The checksum recorded before, kept for a file left as it is.
fn keep(next: &mut BTreeMap<String, String>, recorded: &BTreeMap<String, String>, rel: &str) {
    if let Some(hash) = recorded.get(rel) {
        next.insert(rel.to_owned(), hash.clone());
    }
}

/// A line diff in order (longest common subsequence): `-` removed, `+` added.
fn diff(before: &str, after: &str) -> Vec<String> {
    let old: Vec<&str> = before.lines().collect();
    let new: Vec<&str> = after.lines().collect();
    let mut lcs = vec![vec![0usize; new.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            lcs[i][j] = if old[i] == new[j] { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
        }
    }
    let (mut i, mut j, mut out) = (0, 0, Vec::new());
    while i < old.len() || j < new.len() {
        if i < old.len() && j < new.len() && old[i] == new[j] {
            i += 1;
            j += 1;
        } else if j < new.len() && (i == old.len() || lcs[i][j + 1] >= lcs[i + 1][j]) {
            out.push(format!("+ {}", new[j]));
            j += 1;
        } else {
            out.push(format!("- {}", old[i]));
            i += 1;
        }
    }
    out
}

fn print_diff(before: &str, after: &str) {
    for line in diff(before, after) {
        println!("  {line}");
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
    let docs = docs_of(&project.root, &project.package, &crate::upgrade::cargo)?;
    if let Docs::Dev(_) = docs {
        println!(
            "note: RustCMS comes from a branch, a revision, a local checkout or another repository: \
             the kit links to the guide of main"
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

/// The hint `rustcms upgrade` prints when the kit is for an older version than `now`.
pub fn stale_hint(root: &Path, now: &semver::Version) -> Option<String> {
    let agents = std::fs::read_to_string(root.join(AGENTS)).ok()?;
    let kit = block_version(&agents)?;
    (kit < *now).then(|| format!("rustcms agents   (AGENTS.md and the skills are for RustCMS {kit})"))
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
            "version = 4\n\n[[package]]\nname = \"blog\"\nversion = \"0.1.0\"\ndependencies = [\"rustcms\", \"serde\"]\n\n[[package]]\nname = \"rustcms\"\nversion = \"{version}\"\n{source}\n[[package]]\nname = \"serde\"\nversion = \"1.0.0\"\n"
        )
    }

    fn docs(source: Option<&str>, version: &str) -> Docs {
        docs_from_lock(&lock(source, version), "blog").unwrap()
    }

    #[test]
    fn the_guide_follows_the_resolved_source() {
        let core = "git+https://github.com/irisvn/RustCMS-Core";
        assert_eq!(docs(Some(&format!("{core}?tag=v0.16.0#abc")), "0.16.0"), Docs::Release(v("0.16.0")));
        assert_eq!(docs(Some(&format!("{core}.git?tag=v0.16.0#abc")), "0.16.0"), Docs::Release(v("0.16.0")));
        assert_eq!(docs(Some(&format!("{core}?tag=v0.16.0-rc.1#abc")), "0.16.0-rc.1"), Docs::Release(v("0.16.0-rc.1")));
        assert_eq!(docs(Some(&format!("{core}?branch=main#abc")), "0.16.0"), Docs::Dev(v("0.16.0")));
        assert_eq!(docs(Some(&format!("{core}?rev=abc#abc")), "0.16.0"), Docs::Dev(v("0.16.0")));
        assert_eq!(docs(Some(&format!("{core}#abc")), "0.16.0"), Docs::Dev(v("0.16.0")));
        // A tag that is not this version's, or a fork's tag: not the release guide.
        assert_eq!(docs(Some(&format!("{core}?tag=mine#abc")), "0.16.0"), Docs::Dev(v("0.16.0")));
        assert_eq!(
            docs(Some("git+https://github.com/someone/RustCMS-Core?tag=v0.16.0#abc"), "0.16.0"),
            Docs::Dev(v("0.16.0"))
        );
        assert_eq!(docs(None, "0.16.0"), Docs::Dev(v("0.16.0")));
        assert_eq!(
            docs(Some("registry+https://github.com/rust-lang/crates.io-index"), "0.16.0"),
            Docs::Release(v("0.16.0"))
        );
        assert!(docs_from_lock("version = 4\n", "blog").is_err(), "no rustcms package");
    }

    /// Cargo's edge names a git source without its commit; a namesake from a
    /// registry is not the application; ssh is the same repository.
    #[test]
    fn edges_sources_and_transports() {
        let core = "git+https://github.com/irisvn/RustCMS-Core";
        let lock = format!(
            "version = 4\n\n[[package]]\nname = \"blog\"\nversion = \"0.1.0\"\ndependencies = [\"rustcms 0.16.0 ({core}?tag=v0.16.0)\"]\n\n\
             [[package]]\nname = \"blog\"\nversion = \"0.0.9\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\ndependencies = [\"rustcms 0.16.0 ({core}?branch=main)\"]\n\n\
             [[package]]\nname = \"rustcms\"\nversion = \"0.16.0\"\nsource = \"{core}?branch=main#b\"\n\n\
             [[package]]\nname = \"rustcms\"\nversion = \"0.16.0\"\nsource = \"{core}?tag=v0.16.0#a\"\n"
        );
        assert_eq!(docs_from_lock(&lock, "blog").unwrap(), Docs::Release(v("0.16.0")));
        for ssh in ["git+ssh://git@github.com/irisvn/RustCMS-Core.git", "git+ssh://git@github.com/irisvn/rustcms-core"]
        {
            assert_eq!(docs(Some(&format!("{ssh}?tag=v0.16.0#abc")), "0.16.0"), Docs::Release(v("0.16.0")), "{ssh}");
        }
        assert_eq!(repository("git@github.com:irisvn/RustCMS-Core.git"), "github.com/irisvn/rustcms-core");
        assert_eq!(
            docs(Some("git+ssh://git@example.com/irisvn/RustCMS-Core?tag=v0.16.0#abc"), "0.16.0"),
            Docs::Dev(v("0.16.0"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn permissions_are_kept() {
        use std::os::unix::fs::PermissionsExt;
        let dir = app();
        refresh(dir.path(), "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        let mode = |rel: &str| std::fs::metadata(dir.path().join(rel)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(AGENTS), 0o644);
        std::fs::set_permissions(dir.path().join(AGENTS), std::fs::Permissions::from_mode(0o664)).unwrap();
        refresh(dir.path(), "blog", &Docs::Release(v("0.17.0")), &OPTS).unwrap();
        assert_eq!(mode(AGENTS), 0o664);
    }

    /// A workspace lock with two applications on two versions: each gets its own.
    #[test]
    fn the_application_s_own_edge_picks_the_package() {
        let core = "git+https://github.com/irisvn/RustCMS-Core";
        let lock = format!(
            "version = 4\n\n[[package]]\nname = \"blog\"\nversion = \"0.1.0\"\ndependencies = [\"rustcms 0.16.0 ({core}?tag=v0.16.0)\"]\n\n\
             [[package]]\nname = \"shop\"\nversion = \"0.1.0\"\ndependencies = [\"rustcms 0.17.0\"]\n\n\
             [[package]]\nname = \"rustcms\"\nversion = \"0.16.0\"\nsource = \"{core}?tag=v0.16.0#a\"\n\n\
             [[package]]\nname = \"rustcms\"\nversion = \"0.17.0\"\nsource = \"{core}?tag=v0.17.0#b\"\n"
        );
        assert_eq!(docs_from_lock(&lock, "blog").unwrap(), Docs::Release(v("0.16.0")));
        assert_eq!(docs_from_lock(&lock, "shop").unwrap(), Docs::Release(v("0.17.0")));
        assert!(docs_from_lock(&lock, "other").is_err(), "two candidates, no edge");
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
            for url in text.split_whitespace().filter(|w| w.contains("irisvn.github.io/RustCMS/") && !w.contains('<')) {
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
            "create_table",
            "lock_exclusive",
            "parents",
            "createRoot",
            "LiveSession",
            "socket.authorize()",
            "two weeks",
            "owner's approval",
            "AppError::internal",
            "APP_DEBUG=false",
        ] {
            assert!(agents.contains(rule), "AGENTS.md lacks the rule on {rule}");
        }
        let old = render_kit("blog", &Docs::Release(v("0.15.0"))).unwrap();
        assert!(!old["AGENTS.md"].contains("llms.txt"), "no Markdown before it existed");
        let older = refresh(app().path(), "blog", &Docs::Release(v("0.14.1")), &OPTS);
        assert!(older.unwrap_err().to_string().contains("rustcms upgrade"), "older than the kit");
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
                "<!-- rustcms:agents:begin v1.0.0 -->\n<!-- rustcms:agents:begin v1.0.0 -->\n<!-- rustcms:agents:end -->\n",
                "2 begin",
            ),
            ("<!-- rustcms:agents:begin v1.0.0 -->\n", "1 begin and 0 end"),
            ("<!-- rustcms:agents:end -->\n<!-- rustcms:agents:begin v1.0.0 -->\n", "before its begin"),
            ("<!-- rustcms:agents:beginning nonsense\n", "not a valid marker"),
            ("<!-- rustcms:agents:begin v1 -->\n<!-- rustcms:agents:end -->\n", "not a valid marker"),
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
        // An import shown in a code block is not active.
        std::fs::write(dir.path().join(CLAUDE), "```\n@AGENTS.md\n```\n").unwrap();
        refresh(dir.path(), "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        assert_eq!(read(dir.path(), CLAUDE), "@AGENTS.md\n\n```\n@AGENTS.md\n```\n");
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

    /// Markers shown in a code fence are examples, not the block.
    #[test]
    fn markers_in_code_fences_are_examples() {
        let dir = app();
        let root = dir.path();
        refresh(root, "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        let example = "\n```md\n<!-- rustcms:agents:begin v9.9.9 -->\n<!-- rustcms:agents:end -->\n```\n\n\
             - an example in a list:\n- ```md\n  <!-- rustcms:agents:end -->\n  ```\n\n\
             > ```\n> <!-- rustcms:agents:end -->\n> ```\n\n\
             Indented:\n\n    <!-- rustcms:agents:end -->\n";
        let text = format!("{}{example}", read(root, AGENTS));
        std::fs::write(root.join(AGENTS), &text).unwrap();
        let report = refresh(root, "blog", &Docs::Release(v("0.17.0")), &OPTS).unwrap();
        assert!(report.refused.is_empty(), "{report:?}");
        let after = read(root, AGENTS);
        assert!(after.contains("begin v0.17.0") && after.ends_with(example), "{after}");
    }

    /// Code as CommonMark sees it: indented code after a heading, backticks in
    /// indented code, a fence ended with its quote, list continuations.
    #[test]
    fn code_is_told_apart_by_a_markdown_parser() {
        let lines = |t: &str| prose_lines(t).into_iter().map(|(_, l)| l.trim().to_owned()).collect::<Vec<_>>();
        assert!(!lines("# Example\n    @AGENTS.md\n").contains(&IMPORT.to_owned()));
        assert!(lines("10. Notes\n\n    @AGENTS.md\n").contains(&IMPORT.to_owned()), "list continuation");
        assert!(lines("    ```\n    code\n\n@AGENTS.md\n").contains(&IMPORT.to_owned()), "backticks in indented code");
        assert!(lines("> ```\n> code\n\n@AGENTS.md\n").contains(&IMPORT.to_owned()), "fence ended by its quote");
        assert!(!lines("- ```\n  @AGENTS.md\n  ```\n").contains(&IMPORT.to_owned()), "fence in a list");
        assert!(!lines("> Quote\n>\n>     @AGENTS.md\n").contains(&IMPORT.to_owned()), "indented code in a quote");
        assert!(block(">     <!-- rustcms:agents:end -->\n").unwrap().is_none(), "a quoted example is not a marker");
        let kit = render_kit("blog", &Docs::Release(v("0.16.0"))).unwrap();
        let notes = format!("# Notes\n\n    ```\n    an example\n\n> ```\n> quoted\n\n{}", kit[AGENTS]);
        assert!(block(&notes).unwrap().is_some(), "the block is found after both");
    }

    #[test]
    fn line_endings_are_not_edits() {
        let dir = app();
        let root = dir.path();
        refresh(root, "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        for rel in [AGENTS, ".claude/skills/rustcms-api/SKILL.md"] {
            std::fs::write(root.join(rel), read(root, rel).replace('\n', "\r\n")).unwrap();
        }
        let report = refresh(root, "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        assert!(report.conflicts.is_empty() && report.written.is_empty(), "{report:?}");
        let report = refresh(root, "blog", &Docs::Release(v("0.17.0")), &OPTS).unwrap();
        assert!(report.conflicts.is_empty(), "{report:?}");
        let agents = read(root, AGENTS);
        assert!(agents.contains("begin v0.17.0") && !agents.replace("\r\n", "").contains('\n'), "CRLF kept");
    }

    #[cfg(unix)]
    #[test]
    fn never_writes_through_a_symbolic_link() {
        let outside = app();
        let target = outside.path().join("victim.txt");
        std::fs::write(&target, "precious").unwrap();
        for link in [STATE, ".claude"] {
            let dir = app();
            let at = dir.path().join(link);
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            std::os::unix::fs::symlink(if link == STATE { target.clone() } else { outside.path().to_path_buf() }, &at)
                .unwrap();
            let err = refresh(dir.path(), "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap_err();
            assert!(err.to_string().contains("symbolic link"), "{link}: {err}");
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "precious");
            assert!(!outside.path().join("skills").exists());
        }
    }

    #[test]
    fn the_diff_follows_the_order_of_lines() {
        let changes = diff("a\nb\n", "b\na\n");
        assert_eq!(changes.len(), 2, "a moved line shows: {changes:?}");
        assert_eq!(diff("x\nx\n", "x\n"), vec!["- x".to_owned()]);
        assert!(diff("same\n", "same\n").is_empty());
    }

    #[test]
    fn upgrade_hints_at_a_stale_kit() {
        let dir = app();
        refresh(dir.path(), "blog", &Docs::Release(v("0.16.0")), &OPTS).unwrap();
        assert!(stale_hint(dir.path(), &v("0.17.0")).unwrap().contains("0.16.0"));
        assert!(stale_hint(dir.path(), &v("0.16.0")).is_none());
    }
}
