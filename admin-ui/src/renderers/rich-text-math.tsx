// Formulas of rich text (document version 4): `math` inside text and
// `mathBlock` on its own line, atoms holding a `latex` in the formula language
// (`lib/math.ts`). Drawn as MathML elements (browsers draw them with no
// library and no `style`); edited in a dialog with a palette and a preview.
import { Node } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { createElement, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/input";
import { useT } from "@/i18n";
import { type FormulaErrorCode, type MathNode, checkFormula, plainOf } from "@/lib/math";
import { type FormulaBlank, rowBlanks, splitBlanks } from "@/lib/blanks";
import { NumberedBlanks } from "./rich-text-blanks";
import { Wrapper } from "./rich-text-app";

export const FORMULA_NODES = ["math", "mathBlock"] as const;
export type FormulaKind = (typeof FORMULA_NODES)[number];

/** A node of the parsed formula as React MathML elements. */
function element(node: MathNode, blanks: boolean, key?: number): React.ReactNode {
  const box = (number: string, i: number) => createElement("mtext", { key: i, className: "rich-blank", "data-blank": number }, number);
  const scripted = (base: React.ReactNode, sub: MathNode | undefined, sup: MathNode | undefined, key?: number) =>
    createElement(sub && sup ? "msubsup" : sub ? "msub" : "msup", { key }, base, sub && element(sub, blanks, 1), sup && element(sup, blanks, 2));
  const item = (part: MathNode | FormulaBlank, i: number) => {
    if (!("blank" in part)) return element(part, blanks, i);
    return part.sub || part.sup ? scripted(box(part.blank, 0), part.sub, part.sup, i) : box(part.blank, i);
  };
  switch (node.kind) {
    case "number": return createElement("mn", { key }, node.text);
    case "identifier": return createElement("mi", { key }, node.text);
    case "operator": return createElement("mo", { key }, node.text);
    case "text": {
      const parts = blanks ? splitBlanks(node.text) : [];
      if (parts.length > 1 || typeof parts[0] === "object") {
        return createElement("mrow", { key }, parts.map((part, i) =>
          typeof part === "string" ? createElement("mtext", { key: i }, part) : box(part.blank, i)));
      }
      return createElement("mtext", { key }, node.text);
    }
    case "row": return createElement("mrow", { key }, (blanks ? rowBlanks(node.items) : node.items).map((part, i) => item(part, i)));
    case "fraction": return createElement("mfrac", { key }, element(node.over, blanks, 0), element(node.under, blanks, 1));
    case "sqrt": return createElement("msqrt", { key }, element(node.inner, blanks, 0));
    case "scripts": return scripted(element(node.base, blanks, 0), node.sub, node.sup, key);
  }
}

/**
 * A formula as shown (editor, view pages, the dialog's preview): MathML, or,
 * when the formula does not parse, a marked chip with its LaTeX (never dropped).
 */
export function MathView({ latex, block = false, selected = false }: { latex: string; block?: boolean; selected?: boolean }) {
  const t = useT();
  const blanks = useContext(NumberedBlanks);
  const checked = useMemo(() => checkFormula(latex), [latex]);
  if ("error" in checked) {
    return (
      <span className="rich-math-invalid" data-selected={selected || undefined} title={t("math.invalid")}>
        <code>{latex}</code>
      </span>
    );
  }
  return createElement(
    "math",
    { display: block ? "block" : "inline", displaystyle: "true", className: "rich-math", "data-selected": selected || undefined },
    element(checked.tree, blanks),
  );
}

/** The LaTeX of a pasted or dropped `<math>` (its TeX annotation), or of the panel's own elements. */
function latexOf(el: HTMLElement): string | false {
  const latex = el.getAttribute("data-latex") ??
    el.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? null;
  return latex !== null && "tree" in checkFormula(latex) ? latex : false;
}

/** A formula as plain text (`x^2`), its LaTeX when it does not parse. */
function formulaText(latex: string): string {
  const checked = checkFormula(latex);
  return "tree" in checked ? plainOf(checked.tree) : latex;
}

/** The TipTap nodes of formulas; `onEdit(position)` opens the dialog for the formula at `position`. */
export function formulaExtensions(onEdit: (position: number) => void) {
  return FORMULA_NODES.map((name) => {
    const inline = name === "math";
    const tag = inline ? "span" : "div";
    return Node.create({
      name,
      group: inline ? "inline" : "block",
      inline,
      atom: true,
      selectable: true,
      draggable: true,
      addAttributes() {
        return { latex: { default: "", rendered: false } };
      },
      parseHTML() {
        return [
          { tag: `${tag}[data-formula]`, getAttrs: (el) => (latexOf(el) === false ? false : { latex: latexOf(el) }) },
          // Exported HTML (`rich_text::to_html`): `<math display="inline|block">` with its TeX annotation.
          {
            tag: "math",
            getAttrs: (el) => {
              if ((el.getAttribute("display") === "block") === inline) return false;
              const latex = latexOf(el);
              return latex === false ? false : { latex };
            },
          },
        ];
      },
      // Copied out of the editor: the formula as text (`x^2`), so a plain-text
      // paste or another editor keeps it; pasted back here, `data-latex` rebuilds it.
      renderHTML({ node }) {
        return [tag, { "data-formula": "", "data-latex": String(node.attrs.latex) }, formulaText(String(node.attrs.latex))];
      },
      renderText({ node }) {
        return formulaText(String(node.attrs.latex));
      },
      addProseMirrorPlugins() {
        // Documents keep no mark on a formula: bold or a link over a selection
        // that holds one leaves it unmarked (rather than lost on save).
        if (inline) {
          return [new Plugin({
            appendTransaction: (transactions, _before, state) => {
              if (!transactions.some((tr) => tr.docChanged)) return null;
              const marked: number[] = [];
              state.doc.descendants((node, pos) => {
                if (node.type.name === "math" && node.marks.length > 0) marked.push(pos);
              });
              if (marked.length === 0) return null;
              const tr = state.tr;
              for (const pos of marked) tr.removeMark(pos, pos + 1, null);
              return tr;
            },
          })];
        }
        // Documents keep no formula on its own line in a callout (at any depth):
        // one dropped or pasted there becomes a formula inside a paragraph.
        return [new Plugin({
          appendTransaction: (transactions, _before, state) => {
            if (!transactions.some((tr) => tr.docChanged)) return null;
            const inside: { pos: number; size: number; latex: string }[] = [];
            state.doc.descendants((node, pos, parent) => {
              if (node.type.name !== "mathBlock" || !parent) return;
              const $pos = state.doc.resolve(pos);
              for (let d = $pos.depth; d > 0; d--) {
                if ($pos.node(d).type.name === "callout") {
                  inside.push({ pos, size: node.nodeSize, latex: String(node.attrs.latex) });
                  return;
                }
              }
            });
            if (inside.length === 0) return null;
            const { schema } = state;
            const tr = state.tr;
            // From the end: earlier positions stay valid.
            for (const { pos, size, latex } of inside.reverse()) {
              tr.replaceWith(pos, pos + size, schema.nodes.paragraph!.create(null, schema.nodes.math!.create({ latex })));
            }
            return tr;
          },
        })];
      },
      addNodeView() {
        return ReactNodeViewRenderer((props: ReactNodeViewProps) => (
          <Wrapper
            tag={tag}
            className={inline ? "rich-math-node" : "rich-math-node rich-math-block"}
            name={name}
            onDoubleClick={() => {
              const position = props.getPos();
              if (typeof position === "number" && props.editor.isEditable) onEdit(position);
            }}
          >
            <MathView latex={String(props.node.attrs.latex)} block={!inline} selected={props.selected} />
          </Wrapper>
        ));
      },
    });
  });
}

/** The palette: what each button writes, and where the caret goes in it (default: after it). */
const PALETTE = [
  { name: "fraction", symbol: "a⁄b", insert: "\\frac{}{}", caret: 6 },
  { name: "mixed", symbol: "1 a⁄b", insert: "1\\frac{}{}", caret: 7 },
  { name: "power", symbol: "xⁿ", insert: "^{}", caret: 2 },
  { name: "subscript", symbol: "xₙ", insert: "_{}", caret: 2 },
  { name: "sqrt", symbol: "√", insert: "\\sqrt{}", caret: 6 },
  { name: "pi", symbol: "π", insert: "\\pi " },
  { name: "times", symbol: "×", insert: " \\times " },
  { name: "div", symbol: "÷", insert: " \\div " },
  { name: "pm", symbol: "±", insert: " \\pm " },
  { name: "cdot", symbol: "·", insert: " \\cdot " },
  { name: "neq", symbol: "≠", insert: " \\neq " },
  { name: "lt", symbol: "<", insert: " < " },
  { name: "gt", symbol: ">", insert: " > " },
  { name: "le", symbol: "≤", insert: " \\leq " },
  { name: "ge", symbol: "≥", insert: " \\geq " },
  { name: "approx", symbol: "≈", insert: " \\approx " },
  { name: "parens", symbol: "( )", insert: "()", caret: 1 },
  { name: "brackets", symbol: "[ ]", insert: "[]", caret: 1 },
  { name: "percent", symbol: "%", insert: "\\%" },
  { name: "degree", symbol: "°", insert: "^\\circ" },
  { name: "blank", symbol: "□", insert: "□" },
  { name: "text", symbol: "Aa", insert: "\\text{}", caret: 6 },
] as const satisfies readonly { name: string; symbol: string; insert: string; caret?: number }[];

/** Message of a formula error, in the panel's language. */
export function useFormulaError() {
  const t = useT();
  return (code: FormulaErrorCode, at: number) => t(`math.error.${code}`, { at });
}

/**
 * The formula dialog's content: the palette, the LaTeX, a live preview and
 * where it goes (inside the text or on its own line). Without `blockAllowed`
 * (a table cell, a callout): only inside the text.
 */
export function FormulaFields({ initial, kind, blockAllowed, editing, onClose, onApply }: {
  initial: string;
  kind: FormulaKind;
  blockAllowed: boolean;
  editing: boolean;
  onClose: () => void;
  onApply: (latex: string, kind: FormulaKind) => void;
}) {
  const t = useT();
  const id = useId();
  const errorText = useFormulaError();
  const [latex, setLatex] = useState(initial);
  const [chosen, setChosen] = useState<FormulaKind>(blockAllowed ? kind : "math");
  const [tried, setTried] = useState(false);
  const source = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes once a template is in (set as the value commits, never a
  // frame later: typing right after a button must not land somewhere else).
  const caretAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = caretAt.current;
    if (at === null || !source.current) return;
    caretAt.current = null;
    source.current.focus();
    source.current.setSelectionRange(at, at);
  }, [latex]);
  const checked = checkFormula(latex);
  const error = "error" in checked ? checked.error : null;
  const insert = (text: string, caret = text.length) => {
    const area = source.current;
    const start = area?.selectionStart ?? latex.length;
    const end = area?.selectionEnd ?? latex.length;
    const next = latex.slice(0, start) + text + latex.slice(end);
    // The caret where the template expects the first value (inside its braces).
    caretAt.current = start + caret;
    setLatex(next);
  };
  const apply = () => {
    setTried(true);
    if (error) return source.current?.focus();
    onApply(latex.trim(), chosen);
  };
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t("math.palette")} className="flex flex-wrap gap-1">
        {PALETTE.map((item) => (
          <Button key={item.name} type="button" variant="outline" size="sm" className="min-w-9 font-serif"
            aria-label={t(`math.sym.${item.name}`)} title={t(`math.sym.${item.name}`)}
            onMouseDown={(e) => e.preventDefault()} onClick={() => insert(item.insert, "caret" in item ? item.caret : undefined)}>
            {item.symbol}
          </Button>
        ))}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-latex`}>{t("math.source")}</Label>
        <Textarea ref={source} id={`${id}-latex`} rows={3} spellCheck={false} className="font-mono" value={latex}
          aria-invalid={tried && !!error} aria-describedby={`${id}-help ${id}-error`}
          onChange={(e) => setLatex(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            // Enter applies (the editor sits in the record's form: never submit it); Shift+Enter is a new line.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              apply();
            }
          }} />
        <p id={`${id}-help`} className="text-xs text-muted-foreground">{t("math.help")}</p>
        {/* Shown as it is typed; an empty formula only once applying is tried. */}
        <p id={`${id}-error`} role="status" className="text-xs text-destructive">
          {error && (tried || latex.trim() !== "") ? errorText(error.code, error.at) : ""}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">{t("math.preview")}</span>
        <div className="flex min-h-16 items-center justify-center overflow-x-auto rounded-md border border-border bg-background p-3 text-lg" aria-live="polite">
          {error ? <span className="text-sm text-muted-foreground">{t("math.noPreview")}</span> : <MathView latex={latex} block={chosen === "mathBlock"} />}
        </div>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t("math.display")}</legend>
        {(["math", "mathBlock"] as const).map((value) => (
          <label key={value} className="flex items-center gap-2 text-sm has-disabled:text-subtle-foreground">
            <input type="radio" name={`${id}-kind`} value={value} checked={chosen === value} disabled={value === "mathBlock" && !blockAllowed}
              onChange={() => setChosen(value)} />
            {value === "math" ? t("math.inline") : t("math.block")}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
        <Button type="button" onClick={apply}>{editing ? t("math.apply") : t("math.insert")}</Button>
      </div>
    </div>
  );
}
