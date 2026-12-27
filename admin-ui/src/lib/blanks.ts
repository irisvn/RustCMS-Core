// Numbered blanks of rich text (`Field::numbered_blanks`): `||1||`, `||2||`…,
// typed as text or inside a formula. Only drawn: documents keep what was typed.
import { type MathNode, startOf } from "@/lib/math";

const BLANK = /\|\|([1-9]\d*)\|\|/g;

/** `text` in parts: strings, and the number of each blank with where it is. */
export function blanksOf(text: string): { number: string; from: number; to: number }[] {
  return [...text.matchAll(BLANK)].map((m) => ({ number: m[1]!, from: m.index, to: m.index + m[0].length }));
}

/** `text` with its blanks taken out. */
export function splitBlanks(text: string): (string | { blank: string })[] {
  const out: (string | { blank: string })[] = [];
  let at = 0;
  for (const { number, from, to } of blanksOf(text)) {
    if (from > at) out.push(text.slice(at, from));
    out.push({ blank: number });
    at = to;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const isBar = (node: MathNode | undefined, at: number) => node?.kind === "operator" && node.text === "|" && startOf(node) === at;

/** The number of the blank starting at `items[i]`: bars and number side by side in the LaTeX (`|| 1 ||` is not one). */
function blankAt(items: readonly MathNode[], i: number): { number: string; last: MathNode } | null {
  const number = items[i + 2];
  const at = items[i] && startOf(items[i]!);
  if (at === undefined || number?.kind !== "number" || !/^[1-9]\d*$/.test(number.text) || startOf(number) !== at + 2) return null;
  const last = items[i + 4];
  const end = at + 2 + number.text.length;
  // An exponent or index after the blank (`||1||^2`) is the parser's on its last bar.
  const bar = last?.kind === "scripts" ? last.base : last;
  if (!isBar(items[i], at) || !isBar(items[i + 1], at + 1) || !isBar(items[i + 3], end) || !isBar(bar, end + 1)) return null;
  return { number: number.text, last: last! };
}

/** A blank of a formula, with the exponent and index written after it. */
export type FormulaBlank = { blank: string; sub?: MathNode; sup?: MathNode };

/** The items of a formula's row, each `||n||` as one blank. */
export function rowBlanks(items: readonly MathNode[]): (MathNode | FormulaBlank)[] {
  const out: (MathNode | FormulaBlank)[] = [];
  for (let i = 0; i < items.length; i++) {
    const found = blankAt(items, i);
    if (!found) {
      out.push(items[i]!);
      continue;
    }
    const { number, last } = found;
    out.push(last.kind === "scripts" ? { blank: number, sub: last.sub, sup: last.sup } : { blank: number });
    i += 4;
  }
  return out;
}
