// Numbered blanks (`Field::numbered_blanks`): `||1||` drawn as a box in text
// and formulas, in the editor and on view pages; the document unchanged; only
// complete ones, and only for fields that have them.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { SessionContext } from "@/api/context";
import { createSession } from "@/app/session";
import { type DocNode } from "@/lib/rich-text";
import { splitBlanks } from "@/lib/blanks";
import { RichEditorWidget, RichTextView } from "@/renderers/rich-text";
import { NumberedBlanks } from "@/renderers/rich-text-blanks";
import { MathView } from "@/renderers/rich-text-math";

const para = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const text = (t: string, ...marks: string[]): DocNode => ({ type: "text", text: t, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const math = (latex: string): DocNode => ({ type: "math", attrs: { latex } });
const doc = (...content: DocNode[]) => ({ type: "doc", version: 4, content });

function Providers({ children, blanks = true }: { children: React.ReactNode; blanks?: boolean }) {
  const client = new QueryClient();
  const session = createSession({ basePath: "/admin", apiPath: "http://localhost/admin/api" }, client, () => {});
  return (
    <SessionContext.Provider value={session}>
      <QueryClientProvider client={client}><NumberedBlanks.Provider value={blanks}>{children}</NumberedBlanks.Provider></QueryClientProvider>
    </SessionContext.Provider>
  );
}
const boxes = (root: Element) => [...root.querySelectorAll(".rich-blank")].map((el) => [el.getAttribute("data-blank"), el.textContent]);
const formula = (latex: string, blanks = true) =>
  render(<NumberedBlanks.Provider value={blanks}><MathView latex={latex} /></NumberedBlanks.Provider>).container;

it("splits text at complete blanks only", () => {
  expect(splitBlanks("a ||1|| b ||12||")).toEqual(["a ", { blank: "1" }, " b ", { blank: "12" }]);
  expect(splitBlanks("||1||||2||")).toEqual([{ blank: "1" }, { blank: "2" }]);
  for (const none of ["||1|", "|1|", "||a||", "||0||", "|| 1 ||", ""]) expect(splitBlanks(none).filter((p) => typeof p !== "string")).toEqual([]);
});

it.each([
  ["||1|| \\times 2 = 4", ["1"]],
  ["\\frac{||1||}{||2||}", ["1", "2"]],
  ["x^{||1||}", ["1"]],
  ["\\sqrt{||10||}", ["10"]],
  ["||1||||2||", ["1", "2"]],
  ["||1||^2 = 9", ["1"]],
  ["||1||_a^{||2||}", ["1", "2"]],
  ["2 ||1|| 5", ["1"]],
  ["\\text{has ||1|| left}", ["1"]],
])("draws the blanks of %s", (latex, numbers) => {
  const root = formula(latex);
  expect(boxes(root)).toEqual(numbers.map((n) => [n, n]));
  expect(root.textContent).not.toContain("|");
});

it.each(["|| 1 ||", "| |1| |", "||1| |", "||1| |^2", "||1|", "x^||1||", "\\frac||1||4", "|x| = 1", "||1,5||"])("leaves %s as it is", (latex) => {
  const root = formula(latex);
  expect(boxes(root)).toEqual([]);
  expect(root.textContent).toContain("|");
});

it("puts an exponent on the box", () => {
  const power = formula("||1||^2").querySelector("msup")!;
  expect(power.children).toHaveLength(2);
  expect(power.children[0]!.getAttribute("class")).toBe("rich-blank");
  expect(power.children[1]!.textContent).toBe("2");
});

it("draws nothing for a field without them", () => {
  const root = formula("||1|| + 2", false);
  expect(boxes(root)).toEqual([]);
  expect(root.textContent).toBe("||1||+2");
});

it("draws them on view pages, not in code", () => {
  const { container } = render(
    <Providers><RichTextView doc={doc(para(text("has ||1|| and "), math("||2|| = 4"), text("||3||", "code"))) as never} /></Providers>,
  );
  expect(boxes(container)).toEqual([["1", "1"], ["2", "2"]]);
  expect(container.querySelector("code")).toHaveTextContent("||3||");
});

it("boxes them in the editor without changing the document", async () => {
  const onChange = vi.fn();
  const { container } = render(
    <Providers>
      <RichEditorWidget id="b" label="Body" value={JSON.stringify(doc(para(text("has ||1|| "), math("||2|| = 4"))))} onChange={onChange} invalid={false} nullable />
    </Providers>,
  );
  await waitFor(() => expect(boxes(container)).toEqual([["1", "||1||"], ["2", "2"]]));
  expect(onChange).not.toHaveBeenCalled();
});
