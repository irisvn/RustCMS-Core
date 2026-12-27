// Formulas of rich text (document version 4): the same closed subset of LaTeX
// as the server (`features/rich_text/math.rs`), turned into a tree the panel
// draws as MathML. `fixtures/math/cases.json` keeps the two parsers in step.

/** Longest formula, in characters. */
export const MAX_FORMULA = 1_000;
/** Deepest nesting of groups, fractions, roots and scripts. */
export const MAX_FORMULA_DEPTH = 8;

export type MathNode =
  | { kind: "number" | "identifier" | "operator" | "text"; text: string }
  | { kind: "row"; items: MathNode[] }
  | { kind: "fraction"; over: MathNode; under: MathNode }
  | { kind: "sqrt"; inner: MathNode }
  | { kind: "scripts"; base: MathNode; sub?: MathNode; sup?: MathNode };

export type FormulaErrorCode =
  | "empty" | "too_long" | "too_deep" | "unknown_command" | "unexpected_character"
  | "missing_brace" | "unexpected_brace" | "missing_argument" | "double_script";

/** Why a formula was refused: a code and the character (from 1) where it went wrong. */
export class FormulaError extends Error {
  constructor(readonly code: FormulaErrorCode, readonly at: number) {
    super(`${code} at character ${at}`);
  }
}

const OPERATORS: Record<string, string> = {
  "+": "+", "-": "−", "−": "−", "=": "=", "<": "<", ">": ">", "(": "(", ")": ")", "[": "[", "]": "]",
  "/": "/", ":": ":", ";": ";", "!": "!", "%": "%", ",": ",", ".": ".", "|": "|", "?": "?", "…": "…",
  "×": "×", "÷": "÷", "±": "±", "·": "·", "≠": "≠", "≤": "≤", "≥": "≥", "≈": "≈", "°": "°", "∘": "∘", "□": "□",
};

const SYMBOLS: Record<string, MathNode> = {
  times: { kind: "operator", text: "×" },
  div: { kind: "operator", text: "÷" },
  pm: { kind: "operator", text: "±" },
  cdot: { kind: "operator", text: "·" },
  neq: { kind: "operator", text: "≠" },
  ne: { kind: "operator", text: "≠" },
  leq: { kind: "operator", text: "≤" },
  le: { kind: "operator", text: "≤" },
  geq: { kind: "operator", text: "≥" },
  ge: { kind: "operator", text: "≥" },
  approx: { kind: "operator", text: "≈" },
  lt: { kind: "operator", text: "<" },
  gt: { kind: "operator", text: ">" },
  degree: { kind: "operator", text: "°" },
  circ: { kind: "operator", text: "∘" },
  pi: { kind: "identifier", text: "π" },
};

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isLetter = (c: string | undefined) => c !== undefined && /^[A-Za-z]$/.test(c);
// Rust's `char::is_whitespace` and `trim`: Unicode White_Space (`\s` and `String.trim` differ:
// they add U+FEFF and leave out U+0085).
const SPACES = new Set([0x9, 0xa, 0xb, 0xc, 0xd, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
  0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000]);
const isSpace = (c: string | undefined) => c !== undefined && SPACES.has(c.codePointAt(0)!);
/** `text` without White_Space at its ends (Rust's `str::trim`). */
function trimSpace(text: string): string {
  const chars = Array.from(text);
  let start = 0;
  let end = chars.length;
  while (start < end && isSpace(chars[start])) start++;
  while (end > start && isSpace(chars[end - 1])) end--;
  return chars.slice(start, end).join("");
}
// Rust's `char::is_control` (general category Cc).
const isControl = (c: string) => /^\p{Cc}$/u.test(c);
// Invisible format characters (general category Cf), refused in `\text{…}`: the
// server's list (`is_format` in `math.rs`), not `\p{Cf}` (whose Unicode version may differ).
const FORMAT: [number, number][] = [[0xad, 0xad], [0x600, 0x605], [0x61c, 0x61c], [0x6dd, 0x6dd], [0x70f, 0x70f],
  [0x890, 0x891], [0x8e2, 0x8e2], [0x180e, 0x180e], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2064],
  [0x2066, 0x206f], [0xfeff, 0xfeff], [0xfff9, 0xfffb], [0x110bd, 0x110bd], [0x110cd, 0x110cd], [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0001, 0xe0001], [0xe0020, 0xe007f]];
const isFormat = (c: string) => {
  const code = c.codePointAt(0)!;
  return FORMAT.some(([from, to]) => code >= from && code <= to);
};
const fail = (code: FormulaErrorCode, at: number) => new FormulaError(code, at + 1);

/** Where each symbol, letter and number starts in the LaTeX (characters from 0); nodes themselves say no more than their meaning. */
const starts = new WeakMap<MathNode, number>();
export const startOf = (node: MathNode) => starts.get(node);

class Parser {
  at = 0;
  constructor(readonly chars: string[]) {}

  peek(offset = 0): string | undefined {
    return this.chars[this.at + offset];
  }

  skipSpace() {
    while (isSpace(this.peek())) this.at++;
  }

  row(depth: number, open: number | null): MathNode[] {
    const items: MathNode[] = [];
    for (;;) {
      this.skipSpace();
      const c = this.peek();
      if (c === undefined) {
        if (open !== null) throw fail("missing_brace", open);
        return items;
      }
      if (c === "}") {
        if (open === null) throw fail("unexpected_brace", this.at);
        this.at++;
        return items;
      }
      if (c === "^" || c === "_") {
        const at = this.at;
        this.at++;
        const script = this.argument(depth + 1);
        const last = items.pop() ?? { kind: "row", items: [] };
        const scripts: Extract<MathNode, { kind: "scripts" }> = last.kind === "scripts" ? { ...last } : { kind: "scripts", base: last };
        const slot = c === "^" ? "sup" : "sub";
        if (scripts[slot]) throw fail("double_script", at);
        scripts[slot] = script;
        items.push(scripts);
        continue;
      }
      const at = this.at;
      const atom = this.atom(depth);
      starts.set(atom, at);
      items.push(atom);
    }
  }

  atom(depth: number): MathNode {
    const start = this.at;
    const c = this.peek();
    if (c === undefined) throw fail("missing_argument", start);
    if (isDigit(c)) return this.number();
    if (isLetter(c)) {
      this.at++;
      return { kind: "identifier", text: c };
    }
    if (c === "π") {
      this.at++;
      return { kind: "identifier", text: "π" };
    }
    if (c === "{") {
      if (depth + 1 > MAX_FORMULA_DEPTH) throw fail("too_deep", start);
      this.at++;
      return { kind: "row", items: this.row(depth + 1, start) };
    }
    if (c === "\\") return this.command(depth);
    const op = OPERATORS[c];
    if (op !== undefined) {
      this.at++;
      return { kind: "operator", text: op };
    }
    throw fail("unexpected_character", start);
  }

  number(): MathNode {
    let text = "";
    for (;;) {
      const c = this.peek();
      const separator = (c === "," || c === ".") && isDigit(this.peek(1));
      if (!isDigit(c) && !separator) break;
      text += c;
      this.at++;
    }
    return { kind: "number", text };
  }

  command(depth: number): MathNode {
    const start = this.at;
    this.at++;
    let name = "";
    while (isLetter(this.peek())) name += this.chars[this.at++];
    if (name === "") {
      const c = this.peek();
      if (c !== "%" && c !== "{" && c !== "}") throw fail("unknown_command", start);
      this.at++;
      return { kind: "operator", text: c };
    }
    const symbol = Object.hasOwn(SYMBOLS, name) ? SYMBOLS[name] : undefined;
    if (symbol) return { ...symbol };
    if (name === "frac") {
      const over = this.argument(depth + 1);
      const under = this.argument(depth + 1);
      return { kind: "fraction", over, under };
    }
    if (name === "sqrt") return { kind: "sqrt", inner: this.argument(depth + 1) };
    if (name === "text") return this.text();
    throw fail("unknown_command", start);
  }

  argument(depth: number): MathNode {
    this.skipSpace();
    const start = this.at;
    if (depth > MAX_FORMULA_DEPTH) throw fail("too_deep", start);
    const c = this.peek();
    if (c === undefined || c === "}" || c === "^" || c === "_") throw fail("missing_argument", start);
    if (c === "{") {
      this.at++;
      const row = this.row(depth, start);
      if (row.length === 0) throw fail("missing_argument", start);
      return row.length === 1 ? row[0]! : { kind: "row", items: row };
    }
    if (isDigit(c)) {
      this.at++;
      return { kind: "number", text: c };
    }
    if (c === "\\") return this.command(depth);
    return this.atom(depth);
  }

  text(): MathNode {
    this.skipSpace();
    const open = this.at;
    if (this.peek() !== "{") throw fail("missing_argument", open);
    this.at++;
    let text = "";
    for (;;) {
      const c = this.peek();
      if (c === undefined) throw fail("missing_brace", open);
      if (c === "}") {
        this.at++;
        break;
      }
      if (c === "{" || c === "\\" || isControl(c) || isFormat(c)) throw fail("unexpected_character", this.at);
      text += c;
      this.at++;
    }
    if (trimSpace(text) === "") throw fail("missing_argument", open);
    return { kind: "text", text };
  }
}

/** Parses a formula (a row); throws a `FormulaError`. */
export function parseFormula(latex: string): MathNode {
  const chars = Array.from(latex);
  if (chars.length > MAX_FORMULA) throw new FormulaError("too_long", MAX_FORMULA + 1);
  if (chars.every(isSpace)) throw new FormulaError("empty", 1);
  return { kind: "row", items: new Parser(chars).row(0, null) };
}

/** The formula, or its error. */
export function checkFormula(latex: string): { tree: MathNode } | { error: FormulaError } {
  try {
    return { tree: parseFormula(latex) };
  } catch (e) {
    if (e instanceof FormulaError) return { error: e };
    throw e;
  }
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The MathML of a node, as the server writes it (tests, pasted HTML). */
export function mathmlOf(node: MathNode): string {
  switch (node.kind) {
    case "number": return `<mn>${escape(node.text)}</mn>`;
    case "identifier": return `<mi>${escape(node.text)}</mi>`;
    case "operator": return `<mo>${escape(node.text)}</mo>`;
    case "text": return `<mtext>${escape(node.text)}</mtext>`;
    case "row": return `<mrow>${node.items.map(mathmlOf).join("")}</mrow>`;
    case "fraction": return `<mfrac>${mathmlOf(node.over)}${mathmlOf(node.under)}</mfrac>`;
    case "sqrt": return `<msqrt>${mathmlOf(node.inner)}</msqrt>`;
    case "scripts": {
      const tag = node.sub && node.sup ? "msubsup" : node.sub ? "msub" : "msup";
      return `<${tag}>${mathmlOf(node.base)}${node.sub ? mathmlOf(node.sub) : ""}${node.sup ? mathmlOf(node.sup) : ""}</${tag}>`;
    }
  }
}

// More than one item, or a fraction (and, around or inside scripts, a scripted part): in parentheses
// where precedence would be lost (`1/(2/3)`, `(2/3)^2`, `(x^2)^3`, `x^(2^3)`). As the server's `compound`.
const compound = (node: MathNode, scripts: boolean): boolean =>
  node.kind === "row"
    ? (node.items.length === 1 ? compound(node.items[0]!, scripts) : node.items.length > 1)
    : node.kind === "fraction" || (scripts && node.kind === "scripts");

/** The formula as plain text (`3/4 + 2 1/2` → `3/4+2 1/2`), as the server writes it. */
export function plainOf(node: MathNode): string {
  const wrapped = (n: MathNode, scripts: boolean) => (compound(n, scripts) ? `(${plain(n)})` : plain(n));
  const plain = (n: MathNode): string => {
    switch (n.kind) {
      case "number": case "identifier": case "operator": case "text": return n.text;
      case "row": return n.items.map((item, i) =>
        (i > 0 && item.kind === "fraction" && n.items[i - 1]?.kind === "number" ? " " : "") + plain(item)).join("");
      case "fraction": return `${wrapped(n.over, false)}/${wrapped(n.under, false)}`;
      case "sqrt": return `√(${plain(n.inner)})`;
      case "scripts": return wrapped(n.base, true) + (n.sub ? `_${wrapped(n.sub, true)}` : "") + (n.sup ? `^${wrapped(n.sup, true)}` : "");
    }
  };
  return trimSpace(plain(node));
}
