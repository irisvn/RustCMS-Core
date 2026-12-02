//! Formulas (document version 4): a closed subset of LaTeX, enough for school
//! mathematics, turned into MathML that browsers draw without any library.
//!
//! | Written | Meaning |
//! |---|---|
//! | `12`, `3,5`, `1.000` | a number (a `,` or `.` between digits belongs to it) |
//! | `x`, `a` | a variable (one ASCII letter) |
//! | `+ - = < > ( ) [ ] / : ; ! % , . \| ? …` | an operator or a bracket |
//! | `× ÷ ± · − ≠ ≤ ≥ ≈ ° ∘ □ π` | the same, typed directly |
//! | `\times \div \pm \cdot \neq \ne \leq \le \geq \ge \approx \lt \gt` | × ÷ ± · ≠ ≤ ≥ ≈ < > |
//! | `\pi`, `\degree`, `\circ`, `\%`, `\{`, `\}` | π ° ∘ % { } |
//! | `\frac{a}{b}` | a fraction (`2\frac{1}{3}` is a mixed number) |
//! | `a^{b}`, `a^2`, `a_{b}`, `a_1`, `a_{1}^{2}` | superscript, subscript, both |
//! | `\sqrt{a}` | a square root |
//! | `\text{cm}` | plain text (no command, brace or backslash inside, nor control or invisible format characters) |
//! | `{ … }` | a group |
//!
//! Anything else is refused with a code and the character where it went wrong
//! ([`FormulaError`]). The panel parses the same language (`admin-ui/src/lib/math.ts`);
//! `fixtures/math/cases.json` keeps the two in step.

use super::html::escape;

/// Longest formula, in characters.
pub const MAX_FORMULA: usize = 1_000;
/// Deepest nesting of groups, fractions, roots and scripts.
pub const MAX_FORMULA_DEPTH: usize = 8;

/// A parsed formula.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum MathNode {
    /// Digits, with their decimal or group separators (`3,5`).
    Number(String),
    /// A variable or a constant (`x`, `π`).
    Identifier(String),
    /// An operator or a bracket, as shown (`−`, `×`, `(`).
    Operator(String),
    /// Plain text (`\text{cm}`).
    Text(String),
    /// A sequence (a group, or the whole formula).
    Row(Vec<MathNode>),
    /// Numerator over denominator.
    Fraction(Box<MathNode>, Box<MathNode>),
    /// Square root.
    Sqrt(Box<MathNode>),
    /// A base with a subscript, a superscript or both.
    Scripts {
        /// What the scripts attach to (an empty row when nothing precedes).
        base: Box<MathNode>,
        /// Below.
        sub: Option<Box<MathNode>>,
        /// Above.
        sup: Option<Box<MathNode>>,
    },
}

/// Why a formula was refused: a stable code and the character (from 1) where
/// it went wrong.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FormulaError {
    /// `empty`, `too_long`, `too_deep`, `unknown_command`,
    /// `unexpected_character`, `missing_brace`, `unexpected_brace`,
    /// `missing_argument` or `double_script`.
    pub code: &'static str,
    /// Character position, from 1.
    pub at: usize,
}

impl std::fmt::Display for FormulaError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "`{}` at character {}", self.code, self.at)
    }
}

/// Parses a formula (a row).
pub fn parse_formula(latex: &str) -> Result<MathNode, FormulaError> {
    let chars: Vec<char> = latex.chars().collect();
    if chars.len() > MAX_FORMULA {
        return Err(FormulaError { code: "too_long", at: MAX_FORMULA + 1 });
    }
    if chars.iter().all(|c| c.is_whitespace()) {
        return Err(FormulaError { code: "empty", at: 1 });
    }
    let mut parser = Parser { chars, at: 0 };
    let row = parser.row(0, None)?;
    Ok(MathNode::Row(row))
}

/// The formula as a MathML element: drawn by browsers as it is, every text
/// escaped, no style; the LaTeX it came from in an annotation.
pub fn to_mathml(node: &MathNode, latex: &str, block: bool) -> String {
    let mut out =
        format!("<math display=\"{}\" displaystyle=\"true\"><semantics>", if block { "block" } else { "inline" });
    element(node, &mut out);
    out.push_str("<annotation encoding=\"application/x-tex\">");
    out.push_str(&escape(latex));
    out.push_str("</annotation></semantics></math>");
    out
}

/// The MathML of a node (a row as `<mrow>`).
pub fn mathml_element(node: &MathNode) -> String {
    let mut out = String::new();
    element(node, &mut out);
    out
}

/// The formula as plain text (`3/4+2 1/2`, `(2/3)^2`, `√(2)`), for outlines and
/// text-only exports.
pub fn to_plain(node: &MathNode) -> String {
    let mut out = String::new();
    plain(node, &mut out);
    out.trim().to_owned()
}

struct Parser {
    chars: Vec<char>,
    at: usize,
}

const fn fail(code: &'static str, at: usize) -> FormulaError {
    FormulaError { code, at: at + 1 }
}

/// A bare character that is an operator, as shown.
fn operator(c: char) -> Option<&'static str> {
    Some(match c {
        '+' => "+",
        '-' | '−' => "−",
        '=' => "=",
        '<' => "<",
        '>' => ">",
        '(' => "(",
        ')' => ")",
        '[' => "[",
        ']' => "]",
        '/' => "/",
        ':' => ":",
        ';' => ";",
        '!' => "!",
        '%' => "%",
        ',' => ",",
        '.' => ".",
        '|' => "|",
        '?' => "?",
        '…' => "…",
        '×' => "×",
        '÷' => "÷",
        '±' => "±",
        '·' => "·",
        '≠' => "≠",
        '≤' => "≤",
        '≥' => "≥",
        '≈' => "≈",
        '°' => "°",
        '∘' => "∘",
        '□' => "□",
        _ => return None,
    })
}

/// A command that is one symbol.
fn symbol(name: &str) -> Option<MathNode> {
    let op = |s: &str| Some(MathNode::Operator(s.to_owned()));
    match name {
        "times" => op("×"),
        "div" => op("÷"),
        "pm" => op("±"),
        "cdot" => op("·"),
        "neq" | "ne" => op("≠"),
        "leq" | "le" => op("≤"),
        "geq" | "ge" => op("≥"),
        "approx" => op("≈"),
        "lt" => op("<"),
        "gt" => op(">"),
        "degree" => op("°"),
        "circ" => op("∘"),
        "pi" => Some(MathNode::Identifier("π".to_owned())),
        _ => None,
    }
}

impl Parser {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.at).copied()
    }

    fn skip_space(&mut self) {
        while self.peek().is_some_and(char::is_whitespace) {
            self.at += 1;
        }
    }

    /// Items up to the end, or up to the `}` closing the brace at `open`.
    fn row(&mut self, depth: usize, open: Option<usize>) -> Result<Vec<MathNode>, FormulaError> {
        let mut items: Vec<MathNode> = Vec::new();
        loop {
            self.skip_space();
            let Some(c) = self.peek() else {
                return match open {
                    Some(brace) => Err(fail("missing_brace", brace)),
                    None => Ok(items),
                };
            };
            match c {
                '}' => {
                    if open.is_none() {
                        return Err(fail("unexpected_brace", self.at));
                    }
                    self.at += 1;
                    return Ok(items);
                }
                '^' | '_' => {
                    let at = self.at;
                    self.at += 1;
                    let script = self.argument(depth + 1)?;
                    let last = items.pop().unwrap_or(MathNode::Row(Vec::new()));
                    let (base, mut sub, mut sup) = match last {
                        MathNode::Scripts { base, sub, sup } => (base, sub, sup),
                        other => (Box::new(other), None, None),
                    };
                    let slot = if c == '^' { &mut sup } else { &mut sub };
                    if slot.is_some() {
                        return Err(fail("double_script", at));
                    }
                    *slot = Some(Box::new(script));
                    items.push(MathNode::Scripts { base, sub, sup });
                }
                _ => {
                    let item = self.atom(depth)?;
                    items.push(item);
                }
            }
        }
    }

    /// One item: a number, a letter, an operator, a group or a command.
    fn atom(&mut self, depth: usize) -> Result<MathNode, FormulaError> {
        let start = self.at;
        let Some(c) = self.peek() else { return Err(fail("missing_argument", start)) };
        if c.is_ascii_digit() {
            return Ok(self.number());
        }
        if c.is_ascii_alphabetic() {
            self.at += 1;
            return Ok(MathNode::Identifier(c.to_string()));
        }
        if c == 'π' {
            self.at += 1;
            return Ok(MathNode::Identifier("π".to_owned()));
        }
        if c == '{' {
            if depth + 1 > MAX_FORMULA_DEPTH {
                return Err(fail("too_deep", start));
            }
            self.at += 1;
            return Ok(MathNode::Row(self.row(depth + 1, Some(start))?));
        }
        if c == '\\' {
            return self.command(depth);
        }
        if let Some(op) = operator(c) {
            self.at += 1;
            return Ok(MathNode::Operator(op.to_owned()));
        }
        Err(fail("unexpected_character", start))
    }

    /// Digits, and a `,` or `.` followed by a digit.
    fn number(&mut self) -> MathNode {
        let mut text = String::new();
        while let Some(c) = self.peek() {
            let separator = (c == ',' || c == '.') && self.chars.get(self.at + 1).is_some_and(char::is_ascii_digit);
            if c.is_ascii_digit() || separator {
                text.push(c);
                self.at += 1;
            } else {
                break;
            }
        }
        MathNode::Number(text)
    }

    fn command(&mut self, depth: usize) -> Result<MathNode, FormulaError> {
        let start = self.at;
        self.at += 1;
        let name: String = self.chars[self.at..].iter().take_while(|c| c.is_ascii_alphabetic()).collect();
        if name.is_empty() {
            let escaped = match self.peek() {
                Some('%') => "%",
                Some('{') => "{",
                Some('}') => "}",
                _ => return Err(fail("unknown_command", start)),
            };
            self.at += 1;
            return Ok(MathNode::Operator(escaped.to_owned()));
        }
        self.at += name.chars().count();
        if let Some(node) = symbol(&name) {
            return Ok(node);
        }
        match name.as_str() {
            "frac" => {
                let over = self.argument(depth + 1)?;
                let under = self.argument(depth + 1)?;
                Ok(MathNode::Fraction(Box::new(over), Box::new(under)))
            }
            "sqrt" => Ok(MathNode::Sqrt(Box::new(self.argument(depth + 1)?))),
            "text" => self.text(),
            _ => Err(fail("unknown_command", start)),
        }
    }

    /// The argument of a command or a script: a non-empty group, or one
    /// character (a digit, a letter, an operator) or one symbol command.
    fn argument(&mut self, depth: usize) -> Result<MathNode, FormulaError> {
        self.skip_space();
        let start = self.at;
        if depth > MAX_FORMULA_DEPTH {
            return Err(fail("too_deep", start));
        }
        match self.peek() {
            None | Some('}' | '^' | '_') => Err(fail("missing_argument", start)),
            Some('{') => {
                self.at += 1;
                let mut row = self.row(depth, Some(start))?;
                match row.len() {
                    0 => Err(fail("missing_argument", start)),
                    1 => Ok(row.remove(0)),
                    _ => Ok(MathNode::Row(row)),
                }
            }
            Some(c) if c.is_ascii_digit() => {
                self.at += 1;
                Ok(MathNode::Number(c.to_string()))
            }
            // `\frac\pi2`: chains stay bounded by `depth`.
            Some('\\') => self.command(depth),
            Some(_) => self.atom(depth),
        }
    }

    /// `\text{…}`: characters up to `}`, none of `{`, `}`, `\`, nor control or
    /// invisible format characters.
    fn text(&mut self) -> Result<MathNode, FormulaError> {
        self.skip_space();
        let open = self.at;
        if self.peek() != Some('{') {
            return Err(fail("missing_argument", open));
        }
        self.at += 1;
        let mut text = String::new();
        loop {
            match self.peek() {
                None => return Err(fail("missing_brace", open)),
                Some('}') => {
                    self.at += 1;
                    break;
                }
                Some('{' | '\\') => return Err(fail("unexpected_character", self.at)),
                Some(c) if c.is_control() || is_format(c) => return Err(fail("unexpected_character", self.at)),
                Some(c) => {
                    text.push(c);
                    self.at += 1;
                }
            }
        }
        if text.trim().is_empty() {
            return Err(fail("missing_argument", open));
        }
        Ok(MathNode::Text(text))
    }
}

fn element(node: &MathNode, out: &mut String) {
    match node {
        MathNode::Number(n) => tag("mn", n, out),
        MathNode::Identifier(i) => tag("mi", i, out),
        MathNode::Operator(o) => tag("mo", o, out),
        MathNode::Text(t) => tag("mtext", t, out),
        MathNode::Row(items) => {
            out.push_str("<mrow>");
            for item in items {
                element(item, out);
            }
            out.push_str("</mrow>");
        }
        MathNode::Fraction(over, under) => {
            out.push_str("<mfrac>");
            element(over, out);
            element(under, out);
            out.push_str("</mfrac>");
        }
        MathNode::Sqrt(inner) => {
            out.push_str("<msqrt>");
            element(inner, out);
            out.push_str("</msqrt>");
        }
        MathNode::Scripts { base, sub, sup } => {
            let name = match (sub, sup) {
                (Some(_), Some(_)) => "msubsup",
                (Some(_), None) => "msub",
                _ => "msup",
            };
            out.push_str(&format!("<{name}>"));
            element(base, out);
            for script in [sub, sup].into_iter().flatten() {
                element(script, out);
            }
            out.push_str(&format!("</{name}>"));
        }
    }
}

fn tag(name: &str, text: &str, out: &mut String) {
    out.push_str(&format!("<{name}>{}</{name}>", escape(text)));
}

/// More than one item, or a fraction (and, around or inside scripts, a
/// scripted part): written in parentheses where precedence would be lost
/// (`(1+2)/3`, `1/(2/3)`, `(2/3)^2`, `(x^2)^3`, `x^(2^3)`).
fn compound(node: &MathNode, scripts: bool) -> bool {
    match node {
        MathNode::Row(items) if items.len() == 1 => compound(&items[0], scripts),
        MathNode::Row(items) => items.len() > 1,
        MathNode::Fraction(..) => true,
        MathNode::Scripts { .. } => scripts,
        _ => false,
    }
}

/// Invisible format characters (Unicode general category Cf): refused in
/// `\text{…}`, where they could make a formula read other than it is (`U+202E`
/// reverses what follows). The panel refuses the same list (`lib/math.ts`).
fn is_format(c: char) -> bool {
    matches!(
        u32::from(c),
        0xAD | 0x600..=0x605
            | 0x61C
            | 0x6DD
            | 0x70F
            | 0x890..=0x891
            | 0x8E2
            | 0x180E
            | 0x200B..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x2064
            | 0x2066..=0x206F
            | 0xFEFF
            | 0xFFF9..=0xFFFB
            | 0x110BD
            | 0x110CD
            | 0x13430..=0x1343F
            | 0x1BCA0..=0x1BCA3
            | 0x1D173..=0x1D17A
            | 0xE0001
            | 0xE0020..=0xE007F
    )
}

fn plain(node: &MathNode, out: &mut String) {
    let wrapped = |node: &MathNode, scripts: bool, out: &mut String| {
        if compound(node, scripts) {
            out.push('(');
            plain(node, out);
            out.push(')');
        } else {
            plain(node, out);
        }
    };
    match node {
        MathNode::Number(t) | MathNode::Identifier(t) | MathNode::Text(t) => out.push_str(t),
        MathNode::Operator(o) => out.push_str(o),
        MathNode::Row(items) => {
            for (i, item) in items.iter().enumerate() {
                // A mixed number keeps its space: `2 1/3`, never `21/3`.
                if i > 0 && matches!(item, MathNode::Fraction(..)) && matches!(items[i - 1], MathNode::Number(_)) {
                    out.push(' ');
                }
                plain(item, out);
            }
        }
        MathNode::Fraction(over, under) => {
            wrapped(over, false, out);
            out.push('/');
            wrapped(under, false, out);
        }
        MathNode::Sqrt(inner) => {
            out.push_str("√(");
            plain(inner, out);
            out.push(')');
        }
        MathNode::Scripts { base, sub, sup } => {
            wrapped(base, true, out);
            if let Some(sub) = sub {
                out.push('_');
                wrapped(sub, true, out);
            }
            if let Some(sup) = sup {
                out.push('^');
                wrapped(sup, true, out);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The cases shared with the SPA (`admin-ui/tests/math.test.ts`).
    #[test]
    fn shared_cases() {
        let cases: Value =
            serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/math/cases.json")))
                .unwrap();
        for case in cases["valid"].as_array().unwrap() {
            let latex = case["latex"].as_str().unwrap();
            let node = parse_formula(latex).unwrap_or_else(|e| panic!("{latex}: {e}"));
            assert_eq!(mathml_element(&node), case["mathml"].as_str().unwrap(), "{latex}");
            assert_eq!(to_plain(&node), case["plain"].as_str().unwrap(), "{latex}");
        }
        for case in cases["invalid"].as_array().unwrap() {
            let latex = case["latex"].as_str().unwrap();
            let error = parse_formula(latex).expect_err(latex);
            assert_eq!(
                (error.code, error.at),
                (case["error"].as_str().unwrap(), case["at"].as_u64().unwrap() as usize),
                "{latex}"
            );
        }
    }

    #[test]
    fn bounded() {
        assert!(parse_formula(&"1".repeat(MAX_FORMULA)).is_ok());
        let error = parse_formula(&"1".repeat(MAX_FORMULA + 1)).unwrap_err();
        assert_eq!((error.code, error.at), ("too_long", MAX_FORMULA + 1));
        // Characters, not bytes.
        assert!(parse_formula(&"π".repeat(MAX_FORMULA)).is_ok());
    }

    #[test]
    fn whole_element() {
        let latex = "\\frac{1}{2} < x";
        let node = parse_formula(latex).unwrap();
        assert_eq!(
            to_mathml(&node, latex, false),
            "<math display=\"inline\" displaystyle=\"true\"><semantics><mrow><mfrac><mn>1</mn><mn>2</mn></mfrac>\
             <mo>&lt;</mo><mi>x</mi></mrow><annotation encoding=\"application/x-tex\">\\frac{1}{2} &lt; x</annotation>\
             </semantics></math>"
        );
        assert!(to_mathml(&node, latex, true).starts_with("<math display=\"block\""));
    }
}
