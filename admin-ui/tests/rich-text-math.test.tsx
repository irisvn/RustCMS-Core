// Rich text version 4: formulas (`math` inside text, `mathBlock` on its own
// line) in documents, the editor's dialog, and view pages.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { SessionContext } from "@/api/context";
import { createSession } from "@/app/session";
import { type DocNode, asDocument, isEmptyDocument, lowestVersion, toDocument } from "@/lib/rich-text";
import { RichEditorWidget, RichTextView } from "@/renderers/rich-text";

configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 40_000 });

const API = "http://localhost/admin/api";

const text = (t: string): DocNode => ({ type: "text", text: t });
const para = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const math = (latex: string): DocNode => ({ type: "math", attrs: { latex } });
const block = (latex: string): DocNode => ({ type: "mathBlock", attrs: { latex } });
const doc = (version: number, ...content: DocNode[]) => ({ type: "doc", version, content });

function Providers({ children }: { children: React.ReactNode }) {
  const client = new QueryClient();
  const session = createSession({ basePath: "/admin", apiPath: API }, client, () => {});
  return (
    <SessionContext.Provider value={session}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </SessionContext.Provider>
  );
}

afterEach(cleanup);

describe("documents", () => {
  it("need version 4 for a formula, and nothing less", () => {
    expect(lowestVersion([para(math("1"))])).toBe(4);
    expect(lowestVersion([block("1")])).toBe(4);
    expect(lowestVersion([{ type: "callout", attrs: { tone: "info" }, content: [para(math("x"))] }])).toBe(4);
    expect(lowestVersion([para(text("x"))])).toBe(1);
    expect(toDocument({ type: "doc", content: [para(text("a "), math("\\frac{1}{2}"))] }, API))
      .toEqual(doc(4, para(text("a "), math("\\frac{1}{2}"))));
    expect(isEmptyDocument(doc(4, para(math("1"))) as never)).toBe(false);
    expect(isEmptyDocument(doc(4, block("1")) as never)).toBe(false);
  });

  it("are edited when their formulas are valid and in place", () => {
    expect(asDocument(doc(4, para(text("a"), math("\\frac{3}{4}")), block("10^2")))).not.toBeNull();
    expect(asDocument(doc(4, { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [para(math("x"))] }] }] }))).not.toBeNull();
    for (const bad of [
      doc(3, para(math("1"))),
      doc(3, block("1")),
      doc(4, para(math("\\foo"))),
      doc(4, para(math(""))),
      doc(4, para({ type: "math", attrs: { latex: "1", extra: 1 } })),
      doc(4, para({ type: "math", attrs: { latex: 1 } })),
      doc(4, para({ type: "math", attrs: { latex: "1" }, marks: [{ type: "bold" }] })),
      doc(4, math("1")),
      doc(4, para(block("1"))),
      doc(4, { type: "callout", attrs: { tone: "info" }, content: [{ type: "bulletList", content: [{ type: "listItem", content: [block("1")] }] }] }),
    ]) {
      expect(asDocument(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("showing", () => {
  it("draws formulas as MathML, an invalid one as its LaTeX", () => {
    const { container } = render(
      <Providers>
        <RichTextView doc={doc(4, para(text("Tính "), math("\\frac{3}{4} + 2\\frac{1}{2}")), block("\\sqrt{16} = 4"), para(math("\\foo"))) as never} />
      </Providers>,
    );
    const formulas = container.querySelectorAll("math");
    expect(formulas).toHaveLength(2);
    expect(formulas[0]!.getAttribute("display")).toBe("inline");
    expect(formulas[0]!.getAttribute("displaystyle")).toBe("true");
    expect(formulas[0]!.innerHTML).toBe("<mrow><mfrac><mn>3</mn><mn>4</mn></mfrac><mo>+</mo><mn>2</mn><mfrac><mn>1</mn><mn>2</mn></mfrac></mrow>");
    expect(formulas[0]!.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
    expect(formulas[1]!.getAttribute("display")).toBe("block");
    // Never a style attribute (the CSP forbids them).
    expect(container.querySelector("[style]")).toBeNull();
    expect(screen.getByTitle("This formula is not valid: edit it to show it.").textContent).toBe("\\foo");
  });
});

describe("the editor", () => {
  it("inserts a formula from the palette, checked and previewed, as version 4", async () => {
    let emitted = "";
    render(
      <Providers>
        <RichEditorWidget id="body" label="Body" value="" onChange={(v) => (emitted = v)} invalid={false} nullable />
      </Providers>,
    );
    const box = await screen.findByRole("textbox", { name: "Body" });
    await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: "Formula" }));
    const dialog = await screen.findByRole("dialog", { name: "Formula" });
    const source = within(dialog).getByLabelText("Formula (LaTeX)");
    // Empty: refused, with a message.
    await userEvent.click(within(dialog).getByRole("button", { name: "Insert" }));
    expect(within(dialog).getByText("Write a formula.")).toBeTruthy();
    // The palette writes the template, the caret inside its first braces.
    await userEvent.click(within(dialog).getByRole("button", { name: "Fraction" }));
    expect((source as HTMLTextAreaElement).value).toBe("\\frac{}{}");
    expect(within(dialog).getByText(/Something is missing at character 6/)).toBeTruthy();
    fireEvent.change(source, { target: { value: "\\frac{3}{4} \\times 2" } });
    await waitFor(() => expect(dialog.querySelector("math")?.textContent).toBe("34×2"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(JSON.parse(emitted)).toEqual(doc(4, para(math("\\frac{3}{4} \\times 2")))));
    expect(box.querySelector("math")).not.toBeNull();
  });

  it("puts a formula on its own line, and edits one where it is", async () => {
    let emitted = "";
    const value = JSON.stringify(doc(4, para(text("ab"), math("1"))));
    render(
      <Providers>
        <RichEditorWidget id="body" label="Body" value={value} onChange={(v) => (emitted = v)} invalid={false} nullable />
      </Providers>,
    );
    const box = await screen.findByRole("textbox", { name: "Body" });
    const editor = (box as unknown as { editor: Editor }).editor;
    // Double-clicked: its dialog, with its LaTeX.
    await userEvent.dblClick(box.querySelector(".rich-math-node")!);
    let dialog = await screen.findByRole("dialog", { name: "Edit the formula" });
    const source = within(dialog).getByLabelText("Formula (LaTeX)") as HTMLTextAreaElement;
    expect(source.value).toBe("1");
    // Text typed before it meanwhile: the change still lands on it.
    editor.commands.insertContentAt(1, "zz");
    fireEvent.change(source, { target: { value: "2^{10}" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(JSON.parse(emitted)).toEqual(doc(4, para(text("zzab"), math("2^{10}")))));
    // Selected, then moved to its own line.
    editor.commands.setNodeSelection(5);
    await userEvent.click(screen.getByRole("button", { name: "Formula" }));
    dialog = await screen.findByRole("dialog", { name: "Edit the formula" });
    await userEvent.click(within(dialog).getByRole("radio", { name: "On its own line" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(JSON.parse(emitted).content).toContainEqual(block("2^{10}")));
  });

  it("offers no line of its own inside a table cell", async () => {
    const value = JSON.stringify(doc(2, { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [para(text("a"))] }] }] }));
    render(
      <Providers>
        <RichEditorWidget id="body" label="Body" value={value} onChange={() => {}} invalid={false} nullable />
      </Providers>,
    );
    const box = await screen.findByRole("textbox", { name: "Body" });
    const editor = (box as unknown as { editor: Editor }).editor;
    editor.commands.setTextSelection(4);
    await waitFor(() => expect(screen.getByRole("toolbar", { name: /table/i })).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: "Formula" }));
    const dialog = await screen.findByRole("dialog", { name: "Formula" });
    expect((within(dialog).getByRole("radio", { name: "On its own line" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("turns a formula on its own line into one inside the text in a callout, and keeps no mark on formulas", async () => {
    let emitted = "";
    render(
      <Providers>
        <RichEditorWidget id="body" label="Body" value="" onChange={(v) => (emitted = v)} invalid={false} nullable />
      </Providers>,
    );
    const box = await screen.findByRole("textbox", { name: "Body" });
    const editor = (box as unknown as { editor: Editor }).editor;
    // As a drop or a paste would put it: in a list inside a callout.
    editor.commands.setContent({ type: "doc", content: [{ type: "callout", attrs: { tone: "info" }, content: [
      { type: "bulletList", content: [{ type: "listItem", content: [para(text("a")), block("x")] }] },
    ] }] }, { emitUpdate: true });
    // (The editor adds an empty paragraph after a callout that ends the document.)
    await waitFor(() => expect(JSON.parse(emitted).content[0]).toEqual({ type: "callout", attrs: { tone: "info" }, content: [
      { type: "bulletList", content: [{ type: "listItem", content: [para(text("a")), para(math("x"))] }] },
    ] }));
    // Bold over text and a formula: the text only.
    editor.commands.setContent({ type: "doc", content: [para(text("a "), math("1"))] }, { emitUpdate: true });
    editor.chain().selectAll().toggleBold().run();
    await waitFor(() => expect(JSON.parse(emitted)).toEqual(doc(4, para({ type: "text", text: "a ", marks: [{ type: "bold" }] }, math("1")))));
    expect(editor.getJSON().content?.[0]?.content?.[1]?.marks).toBeUndefined();
  });

  it("copies formulas as their text, and takes them back from the panel's own HTML", async () => {
    let emitted = "";
    const value = JSON.stringify(doc(4, para(text("a "), math("x^2"), text(" b")), block("\\frac{1}{2}"), para(text("c"))));
    render(
      <Providers>
        <RichEditorWidget id="body" label="Body" value={value} onChange={(v) => (emitted = v)} invalid={false} nullable />
      </Providers>,
    );
    const box = await screen.findByRole("textbox", { name: "Body" });
    const editor = (box as unknown as { editor: Editor }).editor;
    // Plain text (a plain-text paste, another application): the formulas' text.
    expect(editor.getText()).toBe("a x^2 b\n\n1/2\n\nc");
    // HTML: the text inside, the LaTeX in `data-latex`.
    const html = editor.getHTML();
    expect(html).toContain('data-latex="x^2"');
    expect(html).toContain(">x^2</span>");
    // Back into the editor: the same formulas.
    const before = editor.getJSON();
    editor.commands.setContent("<p>x</p>", { emitUpdate: true });
    editor.commands.setContent(html, { emitUpdate: true });
    expect(editor.getJSON()).toEqual(before);
    await waitFor(() => expect(JSON.parse(emitted)).toEqual(JSON.parse(value)));
  });

  it("keeps formulas of exported HTML when pasted, an invalid one as its text", async () => {
    let emitted = "";
    render(
      <Providers>
        <RichEditorWidget id="body" label="Body" value="" onChange={(v) => (emitted = v)} invalid={false} nullable />
      </Providers>,
    );
    const box = await screen.findByRole("textbox", { name: "Body" });
    const editor = (box as unknown as { editor: Editor }).editor;
    editor.commands.setContent(
      '<p>a <math display="inline"><semantics><mrow><mn>1</mn></mrow><annotation encoding="application/x-tex">\\frac{1}{2}</annotation></semantics></math></p>' +
      '<math display="block"><semantics><mrow></mrow><annotation encoding="application/x-tex">\\foo</annotation></semantics></math>',
      { emitUpdate: true },
    );
    await waitFor(() => expect(JSON.parse(emitted)).toEqual(doc(4, para(text("a "), math("\\frac{1}{2}")), para(text("\\foo")))));
  });
});
