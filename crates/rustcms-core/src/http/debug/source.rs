//! Where an error happened, and the source around it.
//!
//! Files are read only when, once canonical, they are regular `.rs` files
//! under one of [`roots`] (the current directory, rustcms's own workspace when
//! built from a checkout, Cargo's registry and git checkouts), and at most
//! [`MAX_SOURCE`] bytes of them.

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use super::Details;

/// Largest part of a source file read.
const MAX_SOURCE: u64 = 1024 * 1024;

/// Where the error is shown to have happened.
pub(crate) struct Found {
    /// "Application frame", "Caller location" or "Panic location".
    pub(crate) title: &'static str,
    /// The file as shown (relative to its root).
    pub(crate) path: String,
    pub(crate) line: u32,
    /// The file's text, when it could be read.
    pub(crate) source: Option<String>,
}

impl Found {
    fn none() -> Self {
        Self { title: "", path: String::new(), line: 0, source: None }
    }

    /// `path:line`, unless nothing was found.
    pub(crate) fn location(&self) -> Option<String> {
        (!self.path.is_empty()).then(|| format!("{}:{}", self.path, self.line))
    }
}

struct Root {
    path: PathBuf,
    /// Cargo's registry: the first component under it is the index, not shown.
    registry: bool,
    /// The directory, opened once: files are read through it, so swapping
    /// the root (or a parent) for a link afterwards changes nothing.
    dir: Option<cap_std::fs::Dir>,
}

impl Root {
    fn open(path: PathBuf, registry: bool) -> Self {
        let dir = open_directory(&path);
        Self { path, registry, dir }
    }
}

/// Opens a canonical directory one component at a time, each through its
/// parent's handle: a component must be, not followed, the directory opened
/// (same device and inode), so no link swapped in anywhere along the path,
/// even for a moment, is kept.
#[cfg(unix)]
fn open_directory(path: &Path) -> Option<cap_std::fs::Dir> {
    use std::path::Component;
    let mut dir = cap_std::fs::Dir::open_ambient_dir("/", cap_std::ambient_authority()).ok()?;
    for component in path.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(name) => {
                let next = dir.open_dir(name).ok()?;
                let (opened, named) = (next.dir_metadata().ok()?, dir.symlink_metadata(name).ok()?);
                use cap_std::fs::MetadataExt as _;
                if !opened.is_dir() || !named.is_dir() || (named.dev(), named.ino()) != (opened.dev(), opened.ino()) {
                    return None;
                }
                dir = next;
            }
            _ => return None,
        }
    }
    Some(dir)
}

/// Elsewhere (Windows: a drive or UNC prefix, no device and inode to
/// compare) the directory is opened directly; reads still stay under it.
#[cfg(not(unix))]
fn open_directory(path: &Path) -> Option<cap_std::fs::Dir> {
    cap_std::fs::Dir::open_ambient_dir(path, cap_std::ambient_authority()).ok()
}

/// The canonical directories source may be read from.
static ROOTS: LazyLock<Vec<Root>> = LazyLock::new(roots);

fn roots() -> Vec<Root> {
    let cargo_home = std::env::var_os("CARGO_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cargo")));
    let mut roots = Vec::new();
    let mut add = |path: Option<PathBuf>, registry: bool| {
        if let Some(path) = path.and_then(|p| p.canonicalize().ok())
            && !roots.iter().any(|r: &Root| r.path == path)
        {
            roots.push(Root::open(path, registry));
        }
    };
    add(
        std::env::current_dir().ok().filter(|dir| project_dir(dir, std::env::var_os("HOME").map(PathBuf::from))),
        false,
    );
    // rustcms's own workspace, when it was built from a checkout (path or git dependency).
    add(Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")), false);
    add(cargo_home.as_ref().map(|home| home.join("registry/src")), true);
    add(cargo_home.as_ref().map(|home| home.join("git/checkouts")), false);
    roots
}

/// The current directory is a root only when it is a Cargo project: never
/// `/` nor the home directory (a server started there would make every file
/// a candidate).
fn project_dir(dir: &Path, home: Option<PathBuf>) -> bool {
    let canonical = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let dir = canonical(dir);
    dir.parent().is_some() && home.is_none_or(|home| canonical(&home) != dir) && dir.join("Cargo.toml").is_file()
}

/// The canonical form of `file` (absolute, or relative to the current
/// directory or rustcms's workspace) and the root it is under.
fn resolve(file: &str) -> Option<(PathBuf, &'static Root)> {
    let file = Path::new(file);
    let candidates: Vec<PathBuf> = if file.is_absolute() {
        vec![file.to_path_buf()]
    } else {
        ROOTS.iter().filter(|r| !r.registry).map(|r| r.path.join(file)).collect()
    };
    candidates.into_iter().find_map(|candidate| {
        let path = candidate.canonicalize().ok()?;
        // The file reached, not the name asked for (a `.rs` link to `.env`).
        if path.extension().is_none_or(|e| e != "rs") {
            return None;
        }
        let root = ROOTS.iter().find(|r| path.starts_with(&r.path))?;
        path.metadata().ok()?.is_file().then_some((path, root))
    })
}

fn shown(path: &Path, root: &Root) -> String {
    let relative = path.strip_prefix(&root.path).unwrap_or(path);
    let relative =
        if root.registry { relative.components().skip(1).collect::<PathBuf>() } else { relative.to_path_buf() };
    relative.display().to_string()
}

/// At most [`MAX_SOURCE`] bytes of a regular file, opened under its root
/// with `cap-std` (no `..`, no link leaving the root, whatever happened to
/// the directories since the file was resolved), the last component without
/// following a link and without waiting on a FIFO.
fn read(path: &Path, root: &Root) -> Option<String> {
    use cap_std::fs::OpenOptionsExt as _;
    let relative = path.strip_prefix(&root.path).ok()?;
    let dir = root.dir.as_ref()?;
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let file = dir.open_with(relative, &options).ok()?;
    let opened = file.metadata().ok()?;
    // cap-std may resolve the last link itself (the flag does not stop it):
    // the name, not followed, must be a regular file, the very one opened.
    let named = dir.symlink_metadata(relative).ok()?;
    if !opened.is_file() || !named.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use cap_std::fs::MetadataExt as _;
        if (named.dev(), named.ino()) != (opened.dev(), opened.ino()) {
            return None;
        }
    }
    let mut bytes = Vec::new();
    file.into_std().take(MAX_SOURCE).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Frames that are the error machinery itself, never the answer.
fn machinery(path: &Path) -> bool {
    let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let core = core.canonicalize().unwrap_or(core);
    path.starts_with(core.join("http/debug"))
        || path == core.join("error.rs")
        || path.components().any(|c| c.as_os_str().to_str().is_some_and(|c| c.starts_with("backtrace-0.")))
}

/// The file of an application frame: under the current directory, not built
/// code.
fn application(path: &Path) -> bool {
    ROOTS
        .first()
        .is_some_and(|cwd| !cwd.registry && path.starts_with(&cwd.path) && !path.starts_with(cwd.path.join("target")))
}

fn found(title: &'static str, path: &Path, root: &Root, line: u32) -> Found {
    let source = read(path, root).filter(|s| line > 0 && line as usize <= s.lines().count());
    Found { title, path: shown(path, root), line, source }
}

/// Picks what to show: a panic's own location; otherwise the first frame of
/// the backtrace in the application's files, then the recorded location
/// (when it is not in the standard library), then the first frame in any
/// readable root that is not the error machinery.
pub(crate) fn locate(details: &Details) -> Found {
    let recorded = details.location.as_ref().and_then(|(file, line)| Some((resolve(file)?, *line)));
    if details.panic
        && let Some(((path, root), line)) = &recorded
    {
        return found("Panic location", path, root, *line);
    }
    let frames = frames(details);
    if let Some((path, root, line)) = frames.iter().find(|(path, _, _)| application(path) && !machinery(path)) {
        return found("Application frame", path, root, *line);
    }
    if let Some(((path, root), line)) = &recorded
        && !machinery(path)
    {
        return found("Caller location", path, root, *line);
    }
    if let Some((path, root, line)) = frames.iter().find(|(path, _, _)| !machinery(path)) {
        return found("Caller location", path, root, *line);
    }
    // Not readable: still say where, as recorded.
    match &details.location {
        Some((file, line)) if !file.contains("/rustlib/") && !file.starts_with("/rustc/") => Found {
            title: if details.panic { "Panic location" } else { "Caller location" },
            path: file.clone(),
            line: *line,
            source: None,
        },
        _ => Found::none(),
    }
}

/// The resolved frames with a readable file, innermost first.
fn frames(details: &Details) -> Vec<(PathBuf, &'static Root, u32)> {
    let Some(trace) = &details.trace else {
        return Vec::new();
    };
    let mut trace = trace.as_ref().clone();
    trace.resolve();
    trace
        .frames()
        .iter()
        .flat_map(backtrace::BacktraceFrame::symbols)
        .filter_map(|symbol| {
            let file = symbol.filename()?.to_str()?;
            let line = symbol.lineno().filter(|l| *l > 0)?;
            let (path, root) = resolve(file)?;
            Some((path, root, line))
        })
        .take(200)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_rust_files_under_a_root() {
        assert!(resolve("/etc/passwd").is_none());
        assert!(resolve("../../../../../../etc/passwd").is_none());
        assert!(resolve("Cargo.toml").is_none());
        let this = concat!(env!("CARGO_MANIFEST_DIR"), "/src/http/debug/source.rs");
        let (path, _) = resolve(this).expect("rustcms's own source is readable");
        assert!(machinery(&path));
    }

    #[test]
    fn only_a_project_directory_is_a_root() {
        let project = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(project_dir(project, None));
        assert!(!project_dir(Path::new("/"), None));
        assert!(!project_dir(project, Some(project.to_path_buf())), "the home directory");
        assert!(!project_dir(&project.join("src"), None), "no Cargo.toml");
    }

    #[test]
    fn a_rust_named_link_to_another_file_is_refused() {
        let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let secret = dir.path().join(".env");
        std::fs::write(&secret, "APP_KEY=secret").unwrap();
        #[cfg(unix)]
        {
            let link = dir.path().join("link.rs");
            std::os::unix::fs::symlink(&secret, &link).unwrap();
            assert!(resolve(link.to_str().unwrap()).is_none());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_is_not_waited_on() {
        let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let fifo = dir.path().join("pipe.rs");
        assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
        assert!(resolve(fifo.to_str().unwrap()).is_none(), "not a regular file");
        let root = Root::open(dir.path().canonicalize().unwrap(), false);
        assert!(read(&root.path.join("pipe.rs"), &root).is_none(), "opened without blocking, refused");
    }

    #[cfg(unix)]
    #[test]
    fn a_directory_swapped_for_a_link_after_resolving_is_not_followed() {
        // Resolved while `src` was a directory; read after it became a link
        // to a directory outside the root.
        let root_dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("lib.rs"), "SECRET").unwrap();
        let root = Root::open(root_dir.path().canonicalize().unwrap(), false);
        std::fs::create_dir(root.path.join("src")).unwrap();
        std::fs::write(root.path.join("src/lib.rs"), "fn main() {}").unwrap();
        let resolved = root.path.join("src/lib.rs");
        assert_eq!(read(&resolved, &root).as_deref(), Some("fn main() {}"));
        std::fs::remove_dir_all(root.path.join("src")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path.join("src")).unwrap();
        assert_eq!(read(&resolved, &root), None, "the link leaves the root");
    }

    #[cfg(unix)]
    #[test]
    fn a_file_swapped_for_a_link_after_resolving_is_not_read() {
        let root_dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let root = Root::open(root_dir.path().canonicalize().unwrap(), false);
        std::fs::write(root.path.join(".env"), "APP_KEY=secret").unwrap();
        std::fs::write(root.path.join("main.rs"), "fn main() {}").unwrap();
        let resolved = root.path.join("main.rs");
        assert_eq!(read(&resolved, &root).as_deref(), Some("fn main() {}"));
        std::fs::remove_file(&resolved).unwrap();
        std::os::unix::fs::symlink(".env", &resolved).unwrap();
        assert_eq!(read(&resolved, &root), None, "a relative link inside the root");
    }

    #[cfg(unix)]
    #[test]
    fn a_root_swapped_for_a_link_is_still_read_from_the_directory_opened() {
        let parent = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("lib.rs"), "SECRET").unwrap();
        let path = parent.path().canonicalize().unwrap().join("app");
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("lib.rs"), "fn app() {}").unwrap();
        let root = Root::open(path.clone(), false);
        std::fs::rename(&path, parent.path().join("moved")).unwrap();
        std::os::unix::fs::symlink(outside.path(), &path).unwrap();
        assert_eq!(read(&path.join("lib.rs"), &root).as_deref(), Some("fn app() {}"));
    }

    #[cfg(unix)]
    #[test]
    fn a_root_opened_through_a_link_is_not_kept() {
        let parent = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let parent = parent.path().canonicalize().unwrap();
        let path = parent.join("app");
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("lib.rs"), "fn app() {}").unwrap();
        std::os::unix::fs::symlink(&path, parent.join("link")).unwrap();
        std::fs::create_dir(parent.join("real")).unwrap();
        std::os::unix::fs::symlink(parent.join("real"), parent.join("dir-link")).unwrap();
        assert!(open_directory(&parent.join("link")).is_none(), "the last component a link");
        assert!(open_directory(&parent.join("dir-link")).is_none(), "a link to a directory");
        assert!(open_directory(Path::new("relative")).is_none());
        let root = Root::open(path.clone(), false);
        assert_eq!(read(&path.join("lib.rs"), &root).as_deref(), Some("fn app() {}"));
    }

    #[test]
    fn a_link_out_of_the_roots_is_refused() {
        let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let outside = tempfile::Builder::new().suffix(".rs").tempfile_in(std::env::temp_dir()).unwrap();
        #[cfg(unix)]
        {
            let link = dir.path().join("link.rs");
            std::os::unix::fs::symlink(outside.path(), &link).unwrap();
            assert!(resolve(link.to_str().unwrap()).is_none());
        }
    }
}
