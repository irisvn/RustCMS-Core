# ADR 0045: Rich text version 4: formulas

- Status: accepted (unreleased, document version 4; vocabulary unchanged)
- Date: 2026-11-29
- Amends: ADR 0008 (media and rich text), ADR 0042 (rich text version 3)

## Context

Course content (the LMS, primary school mathematics first) needs formulas:
fractions and mixed numbers, exponents, roots, the signs of operations and
comparisons. Version 3 has superscript and subscript marks (`m²`, `H₂O`), but
no fraction, and a fraction written `3/4` reads badly for young pupils.
ADR 0042 left formulas for later.

Constraints:

- **The server decides** (ADR 0008): every write path parses the document; a
  formula must be checked there, not only in the editor.
- **No CSP change, no HTML from users** (ADR 0008, 0019). KaTeX's HTML output
  writes `style` attributes, which the panel's CSP refuses; MathJax loads
  fonts and scripts.
- **Headless consumers** (`to_html`) must get HTML a public frontend can use
  as it is.
- **Older readers keep working**: a document is written in the lowest version
  it needs.
- Dependencies must be at least two weeks old; TipTap's mathematics
  extension needs KaTeX (≤ 0.18) and would accept LaTeX the server refuses.

## Decision

### Documents (version 4)

- `VERSION = 4`. Two atoms, both version 4, both holding exactly one
  attribute, `latex` (a string in the formula language below):
  - `math`: inside text (paragraphs, headings, table cells, callouts), never
    in a code block;
  - `mathBlock`: on its own line, where blocks go (top level, list items,
    quotes), never in a callout (at any depth) or a table cell.
- Neither has `content`, `text` or `marks`. Every write stores the lowest
  version (a document without formulas stays 1, 2 or 3). `upgrade_value`
  never writes version 4.
- `Node::Math(Formula)` and `Node::MathBlock(Formula)`; `Formula` keeps the
  LaTeX as stored and its parsed tree (`MathNode`).
- Limits: `MAX_FORMULAS = 1000` per document (they also count in
  `MAX_NODES`), `MAX_FORMULA = 1000` characters, `MAX_FORMULA_DEPTH = 8`.
- Messages: "has a formula, which needs document version 4"
  (`document_needs_version`), "has an invalid formula (`{reason}` at
  character {at})" (new code `document_formula`), "has a formula without its
  LaTeX" (new code `document_formula_missing`), "may not have more than {max} formulas" (new code
  `max_formulas`), "has a callout holding a formula on its own line"
  (`document_structure`); "version 1 to 4".

### The formula language

A closed subset of LaTeX, parsed by `rich_text::parse_formula`
(`features/rich_text/math.rs`) and by the panel (`lib/math.ts`):

- numbers (digits; a `,` or `.` between digits belongs to the number, for
  `3,5` and `1.000.000`), ASCII letters as variables, `π`;
- operators and brackets `+ - = < > ( ) [ ] / : ; ! % , . | ? … □` and
  `× ÷ ± · − ≠ ≤ ≥ ≈ ° ∘` typed directly;
- commands `\times \div \pm \cdot \neq \ne \leq \le \geq \ge \approx \lt \gt
  \pi \degree \circ \% \{ \}`, `\frac{a}{b}`, `\sqrt{a}`, `\text{…}` (plain
  characters only: no control or invisible format character, Unicode `Cf`
  such as `U+202E`, which could make a formula read other than it is; both
  parsers refuse the same list);
- `^` and `_` with one character or a group, at most one of each per base;
  `{…}` groups.

Anything else is refused with a stable code (`empty`, `too_long`,
`too_deep`, `unknown_command`, `unexpected_character`, `missing_brace`,
`unexpected_brace`, `missing_argument`, `double_script`) and the character
(from 1, in Unicode scalar values) where it went wrong. Hidden or
presentational LaTeX (`\color`, `\href`, `\style`, macros, environments) is
out by construction.

**Two parsers, one set of cases.** The server must check, and the editor must
preview and refuse as the server would, so the language is implemented twice;
`fixtures/math/cases.json` (input → MathML and plain text, or code and
position) runs in Rust and Vitest and keeps them identical.

### Rendering

- `to_html`: `<math display="inline|block" displaystyle="true"><semantics>…
  <annotation encoding="application/x-tex">latex</annotation></semantics></math>`.
  MathML Core elements only (`mrow mn mi mo mtext mfrac msqrt msup msub
  msubsup`), every text escaped, no `style`. Browsers draw it without a
  library; a frontend can typeset the annotation itself. `displaystyle` keeps
  inline fractions at full size.
- `outline` and heading ids use `Formula::to_plain` (`2\frac{1}{3}` →
  `2 1/3`); a part of several items, or a fraction, is put in parentheses
  where the meaning would change (`\frac{1}{\frac{2}{3}}` → `1/(2/3)`,
  `\frac{2}{3}^2` → `(2/3)^2`), as is a scripted part around or inside
  scripts (`{x^2}^3` → `(x^2)^3`, `x^{2^3}` → `x^(2^3)`).
- Panel: the same tree as React MathML elements (no library, no style);
  `index.css` sets a math font list. A formula that does not parse (only in a
  document the editor cannot open) shows as its LaTeX in a marked chip.

### Panel

- Two TipTap atoms (`math`, `mathBlock`), selectable and draggable, drawn by
  a React node view; double click edits.
- Toolbar **Formula** (Σ), in the full and compact toolbars: inserts, or edits
  the selected formula. The dialog has a palette (fraction, mixed number,
  exponent, subscript, root, π, signs, brackets, %, °, blank, text) writing
  templates with the caret inside, the LaTeX, errors as typed (with the
  character), a live preview, and *inside the text* / *on its own line* (the
  latter off in table cells and callouts; switching replaces the node).
- `asDocument` reads versions 1 to 4 and opens a document only when each
  formula parses and is in place; `toDocument` keeps `latex` as written (the
  dialog checked it; the server refuses anything else with a message);
  `lowestVersion` returns 4 for a formula; `isEmptyDocument` counts formulas.
- Pasted HTML keeps `<math>` elements with a TeX annotation that parses (the
  panel's own copies carry `data-formula`/`data-latex`); a formula that does
  not parse is kept as its text.
- No schema change: `VOCABULARY_VERSION` and the SDK are unchanged. A panel
  built before this version refuses version 4 in `asDocument` and shows those
  documents read-only, never rewriting them.

## Consequences

- Fractions, mixed numbers, exponents and roots in every rich text field,
  checked on every write and readable on any modern browser from the exported
  HTML as it is.
- A document with a formula is version 4: releases before it read it
  read-only (panel) or refuse it (`parse`); documents without formulas are
  untouched.
- `Node` gains two variants (`#[non_exhaustive]` already); `VERSION` is 4.
- The language is small on purpose. Adding a construct means both parsers,
  the shared cases, the palette and the guide; never a passthrough of
  arbitrary LaTeX.
- Left for later: vertical arithmetic layouts (column addition, long
  division), matrices and systems of equations, chemistry.
