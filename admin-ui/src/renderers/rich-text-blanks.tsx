// Numbered blanks (`lib/blanks.ts`) as boxes: a context says whether the field
// has them; read-only text draws the number alone, the editor boxes the typed
// `||1||` (a decoration: the text stays as typed, and editable).
import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { createContext, useContext } from "react";
import { blanksOf, splitBlanks } from "@/lib/blanks";

/** Whether the rich text below draws `||1||` as a numbered box. */
export const NumberedBlanks = createContext(false);

/** Read-only text, its blanks as boxes. */
export function BlankText({ text }: { text: string }) {
  if (!useContext(NumberedBlanks)) return <>{text}</>;
  return (
    <>
      {splitBlanks(text).map((part, i) =>
        typeof part === "string" ? part : <span key={i} className="rich-blank" data-blank={part.blank}>{part.blank}</span>,
      )}
    </>
  );
}

/** Boxes the blanks typed in the editor's text (not in code). */
export const BlankBoxes = Extension.create({
  name: "numberedBlanks",
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        decorations: (state) => {
          const found: Decoration[] = [];
          state.doc.descendants((node, pos, parent) => {
            if (!node.isText || !node.text || parent?.type.spec.code || node.marks.some((m) => m.type.spec.code)) return;
            for (const { number, from, to } of blanksOf(node.text)) {
              found.push(Decoration.inline(pos + from, pos + to, { class: "rich-blank", "data-blank": number }));
            }
          });
          return DecorationSet.create(state.doc, found);
        },
      },
    })];
  },
});
