//! The debug page's HTML. Layout after Laravel for Rust's (itself after
//! Laravel's exception renderer, MIT); our own stylesheet, no script, no
//! external resource. Every piece of text is escaped.

use std::fmt::Write as _;
use std::sync::LazyLock;

use axum::http::StatusCode;
use base64::Engine as _;
use sha2::Digest as _;

use super::source::Found;
use super::{Details, RequestFacts};

const STYLE: &str = include_str!("page.css");
/// The "Copy as Markdown" button: constant, allowed by its hash; the report
/// it copies is escaped text in a `<textarea>`, never script.
const SCRIPT: &str = include_str!("page.js");

/// Lines shown before and after the line of the error.
const BEFORE: usize = 5;
const AFTER: usize = 11;

/// The page's own policy: nothing but its stylesheet and its script (by hash).
pub(crate) fn content_security_policy() -> String {
    static POLICY: LazyLock<String> = LazyLock::new(|| {
        let hash = |text: &str| base64::engine::general_purpose::STANDARD.encode(sha2::Sha256::digest(text.as_bytes()));
        format!(
            "default-src 'none'; style-src 'sha256-{}'; script-src 'sha256-{}'; base-uri 'none'; \
form-action 'none'; frame-ancestors 'none'",
            hash(STYLE),
            hash(SCRIPT)
        )
    });
    POLICY.clone()
}

pub(crate) fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

pub(crate) fn render(details: &Details, found: &Found, status: StatusCode, request: &RequestFacts) -> String {
    let reason = super::reason(status);
    let type_name = escape(super::shown_type(details));
    let message = escape(&details.message);
    let location = escape(&found.location().unwrap_or_default());
    let mut diagnostics = String::new();
    if !found.path.is_empty() {
        diagnostics.push_str(&source_panel(found));
    }
    if !details.causes.is_empty() {
        diagnostics.push_str("<div><h2>Caused by</h2><ol class=\"mono\">");
        for cause in &details.causes {
            let _ = write!(diagnostics, "<li>{}</li>", escape(cause));
        }
        diagnostics.push_str("</ol></div>");
    }
    let diagnostics = if diagnostics.is_empty() {
        String::new()
    } else {
        format!("<div class=\"rule\"></div><section class=\"wrap pad stack\">{diagnostics}</section>")
    };
    let mut context = rows("Headers", &request.headers);
    let mut routing = Vec::new();
    if let Some(route) = &request.route {
        routing.push(("Route".to_owned(), route.clone()));
    }
    if let Some(id) = &request.request_id {
        routing.push(("Request id".to_owned(), id.clone()));
    }
    if !routing.is_empty() {
        context.push_str(&rows("Routing", &routing));
    }
    format!(
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
<meta name=\"robots\" content=\"noindex\"><title>{message}</title><style>{STYLE}</style></head><body><main>\
<section class=\"wrap bar\"><span class=\"icon\" aria-hidden=\"true\">!</span><span>{reason}</span></section>\
<div class=\"rule\"></div>\
<section class=\"wrap\"><header><h1>{type_name}</h1><p class=\"where mono\">{location}</p><p class=\"message\">{message}</p>\
<div class=\"badges\"><div class=\"badge-box mono\"><span>RUSTCMS</span><span>{version}</span></div>\
<button id=\"copy\" class=\"copy mono\" type=\"button\" hidden>Copy as Markdown</button></div>\
<div class=\"request mono\"><span class=\"chip status\">{status}</span><span class=\"chip\">{method}</span><span>{url}</span></div>\
</header></section>\
{diagnostics}\
<div class=\"rule\"></div><section class=\"wrap pad sections\">{context}</section><div class=\"rule\"></div>\
</main><textarea id=\"report\" class=\"report\" readonly aria-label=\"The error as Markdown\">{report}</textarea>\
<script>{SCRIPT}</script></body></html>",
        report = escape(&markdown(details, found, status, request)),
        version = env!("CARGO_PKG_VERSION"),
        status = status.as_u16(),
        method = escape(&request.method),
        url = escape(&request.url),
    )
}

/// The error as Markdown, for an issue or an AI assistant: what the page
/// shows, as text.
pub(crate) fn markdown(details: &Details, found: &Found, status: StatusCode, request: &RequestFacts) -> String {
    let mut out = format!("# {}\n\n{}\n\n", super::shown_type(details), details.message);
    if let Some(location) = found.location() {
        let _ = writeln!(out, "- {}: `{location}`", if found.title.is_empty() { "Location" } else { found.title });
    }
    let _ = writeln!(out, "- Request: `{} {}` → {}", request.method, request.url, status.as_u16());
    if let Some(route) = &request.route {
        let _ = writeln!(out, "- Route: `{route}`");
    }
    let _ = writeln!(out, "- RustCMS {}", env!("CARGO_PKG_VERSION"));
    if let Some(source) = &found.source {
        let line = found.line as usize;
        let first = line.saturating_sub(BEFORE).max(1);
        let excerpt: Vec<(usize, &str)> =
            source.lines().enumerate().map(|(i, l)| (i + 1, l)).skip(first - 1).take(BEFORE + AFTER + 1).collect();
        // A fence longer than any run of backticks in the excerpt.
        let longest =
            excerpt.iter().map(|(_, l)| l.split(|c| c != '`').map(str::len).max().unwrap_or(0)).max().unwrap_or(0);
        let fence = "`".repeat(longest.max(2) + 1);
        let _ = writeln!(out, "\n## Source (`{}`, line {line} marked `>`)\n\n{fence}rust", found.path);
        for (number, text) in excerpt {
            let _ = writeln!(out, "{}{number:>5} | {text}", if number == line { ">" } else { " " });
        }
        let _ = writeln!(out, "{fence}");
    }
    if !details.causes.is_empty() {
        out.push_str("\n## Caused by\n\n");
        for (index, cause) in details.causes.iter().enumerate() {
            let _ = writeln!(out, "{}. {cause}", index + 1);
        }
    }
    if !request.headers.is_empty() {
        out.push_str("\n## Request headers\n\n");
        for (name, value) in &request.headers {
            let _ = writeln!(out, "- {name}: {value}");
        }
    }
    out
}

fn source_panel(found: &Found) -> String {
    let location = escape(&found.location().unwrap_or_default());
    let mut panel = format!(
        "<div><h2>{}</h2><details open><summary class=\"mono\"><span class=\"dot\" aria-hidden=\"true\"></span><span>{location}</span></summary>",
        escape(found.title)
    );
    let line = found.line as usize;
    match &found.source {
        Some(source) => {
            let first = line.saturating_sub(BEFORE).max(1);
            let lines = highlight(source);
            panel.push_str("<div class=\"code mono\"><pre><code>");
            for (index, text) in lines.iter().enumerate().skip(first - 1).take(BEFORE + AFTER + 1) {
                let number = index + 1;
                let at = if number == line { " at\" aria-current=\"true" } else { "" };
                let _ = write!(panel, "<span class=\"ln{at}\"><span class=\"no\">{number}</span>{text}</span>");
            }
            panel.push_str("</code></pre></div>");
        }
        None => panel.push_str("<p class=\"none\">Source unavailable.</p>"),
    }
    panel.push_str("</details></div>");
    panel
}

fn rows(title: &str, rows: &[(String, String)]) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let mut section = format!("<div><h2>{}</h2><dl>", escape(title));
    for (key, value) in rows {
        let _ = write!(
            section,
            "<div class=\"row mono\"><dt>{}</dt><div class=\"fill\" aria-hidden=\"true\"></div><dd>{}</dd></div>",
            escape(key),
            escape(value)
        );
    }
    section.push_str("</dl></div>");
    section
}

// ---------------------------------------------------------------------------
// Highlighting: a small Rust tokenizer, line by line; each token is escaped.

const KEYWORDS: &[&str] = &[
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "false", "fn",
    "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self",
    "static", "struct", "super", "trait", "true", "type", "unsafe", "use", "where", "while", "yield",
];

#[derive(Clone, Copy, PartialEq)]
enum State {
    Code,
    /// Inside a block comment, at this depth.
    Comment(usize),
    /// Inside a string; `Some(n)`: a raw string closed by `"` and `n` `#`.
    Str(Option<usize>),
}

/// Each line of `source` as highlighted, escaped HTML.
pub(crate) fn highlight(source: &str) -> Vec<String> {
    let mut state = State::Code;
    source
        .lines()
        .map(|line| {
            let (html, next) = highlight_line(line, state);
            state = next;
            html
        })
        .collect()
}

fn span(out: &mut String, class: &str, text: &str) {
    if text.is_empty() {
        return;
    }
    let _ = write!(out, "<span class=\"{class}\">{}</span>", escape(text));
}

fn highlight_line(line: &str, mut state: State) -> (String, State) {
    let chars: Vec<char> = line.chars().collect();
    let text = |from: usize, to: usize| chars[from..to].iter().collect::<String>();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        match state {
            State::Comment(depth) => {
                let start = i;
                let mut depth = depth;
                while i < chars.len() && depth > 0 {
                    if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                        depth -= 1;
                        i += 2;
                    } else if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                        depth += 1;
                        i += 2;
                    } else {
                        i += 1;
                    }
                }
                span(&mut out, "c", &text(start, i));
                state = if depth == 0 { State::Code } else { State::Comment(depth) };
            }
            State::Str(raw) => {
                let start = i;
                let mut closed = false;
                while i < chars.len() {
                    match raw {
                        None if chars[i] == '\\' => i += 2,
                        None if chars[i] == '"' => {
                            i += 1;
                            closed = true;
                            break;
                        }
                        Some(hashes) if chars[i] == '"' && (1..=hashes).all(|k| chars.get(i + k) == Some(&'#')) => {
                            i += 1 + hashes;
                            closed = true;
                            break;
                        }
                        _ => i += 1,
                    }
                }
                let i_end = i.min(chars.len());
                span(&mut out, "s", &text(start, i_end));
                i = i_end;
                state = if closed { State::Code } else { State::Str(raw) };
            }
            State::Code => {
                let c = chars[i];
                if c == '/' && chars.get(i + 1) == Some(&'/') {
                    span(&mut out, "c", &text(i, chars.len()));
                    i = chars.len();
                } else if c == '/' && chars.get(i + 1) == Some(&'*') {
                    span(&mut out, "c", "/*");
                    i += 2;
                    state = State::Comment(1);
                } else if c == '"' {
                    span(&mut out, "s", "\"");
                    i += 1;
                    state = State::Str(None);
                } else if c == 'r' && matches!(chars.get(i + 1), Some('"' | '#')) && raw_start(&chars, i + 1).is_some()
                {
                    let hashes = raw_start(&chars, i + 1).unwrap_or(0);
                    span(&mut out, "s", &text(i, i + 2 + hashes));
                    i += 2 + hashes;
                    state = State::Str(Some(hashes));
                } else if c == '\''
                    && let Some(end) = char_literal(&chars, i)
                {
                    span(&mut out, "s", &text(i, end));
                    i = end;
                } else if c.is_ascii_digit() {
                    let start = i;
                    while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == '.') {
                        if chars[i] == '.' && !chars.get(i + 1).is_some_and(char::is_ascii_digit) {
                            break;
                        }
                        i += 1;
                    }
                    span(&mut out, "n", &text(start, i));
                } else if c.is_alphabetic() || c == '_' {
                    let start = i;
                    while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                        i += 1;
                    }
                    let word = text(start, i);
                    if chars.get(i) == Some(&'!') && chars.get(i + 1) != Some(&'=') {
                        span(&mut out, "m", &format!("{word}!"));
                        i += 1;
                    } else if KEYWORDS.contains(&word.as_str()) {
                        span(&mut out, "k", &word);
                    } else if word.starts_with(|c: char| c.is_uppercase()) {
                        span(&mut out, "t", &word);
                    } else {
                        out.push_str(&escape(&word));
                    }
                } else {
                    out.push_str(&escape(&c.to_string()));
                    i += 1;
                }
            }
        }
    }
    (out, state)
}

/// The number of `#` of a raw string starting at `chars[at]` (`"` or `#`).
fn raw_start(chars: &[char], at: usize) -> Option<usize> {
    let hashes = chars[at..].iter().take_while(|c| **c == '#').count();
    (chars.get(at + hashes) == Some(&'"')).then_some(hashes)
}

/// The end of a character literal at `chars[at]` (`'`), not a lifetime.
fn char_literal(chars: &[char], at: usize) -> Option<usize> {
    match chars.get(at + 1)? {
        '\\' => {
            let close = chars[at + 2..].iter().take(10).position(|c| *c == '\'')?;
            Some(at + 2 + close + 1)
        }
        _ if chars.get(at + 2) == Some(&'\'') => Some(at + 3),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn highlights_and_escapes() {
        let lines = highlight("let x = \"<b>\"; // </style>\nfn f<'a>(c: char) -> Vec<u8> { println!(\"{}\", 'x') }");
        assert_eq!(
            lines[0],
            "<span class=\"k\">let</span> x = <span class=\"s\">&quot;</span><span class=\"s\">&lt;b&gt;&quot;</span>; \
<span class=\"c\">// &lt;/style&gt;</span>"
        );
        assert!(lines[1].contains("<span class=\"m\">println!</span>"));
        assert!(lines[1].contains("<span class=\"s\">&#39;x&#39;</span>"));
        assert!(lines[1].contains("&lt;&#39;a&gt;"), "a lifetime is not a char: {}", lines[1]);
        assert!(lines[1].contains("<span class=\"t\">Vec</span>&lt;u8&gt;"));
    }

    #[test]
    fn state_crosses_lines() {
        let lines = highlight("/* a\n <x> */ let\nlet s = r#\"one\n\"two\"#; 1.5");
        assert_eq!(lines[0], "<span class=\"c\">/*</span><span class=\"c\"> a</span>");
        assert_eq!(lines[1], "<span class=\"c\"> &lt;x&gt; */</span> <span class=\"k\">let</span>");
        assert!(lines[2].ends_with("<span class=\"s\">r#&quot;</span><span class=\"s\">one</span>"));
        assert!(lines[3].starts_with("<span class=\"s\">&quot;two&quot;#</span>;"));
        assert!(lines[3].ends_with("<span class=\"n\">1.5</span>"));
    }

    #[test]
    fn no_markup_escapes_the_page() {
        let hostile = "</span></code></pre><script>alert(1)</script>\"'&";
        for line in highlight(hostile) {
            assert!(!line.contains("<script") && !line.contains("</code"), "{line}");
        }
        assert_eq!(
            escape(hostile),
            "&lt;/span&gt;&lt;/code&gt;&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;"
        );
    }
}
