// The host's level 5 (ADR 0032): the forms' widgets for v2 extensions,
// controlled, on the same insides as the forms.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { useState } from "react";
import { SessionContext, useSession } from "@/api/context";
import type { RichNodeSchema } from "@/api/types";
import { createSession } from "@/app/session";
import { FormField, RepeaterRow } from "@/components/form-parts";
import { Dialog } from "@/components/ui/dialog";
import { MODULES, UI_VERSION } from "@/lib/host";
import type { RichDocument } from "@/lib/rich-text";
import { MediaField, RichEditor, RichTextView, useMediaUpload } from "@/renderers/extension-widgets";

configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 40_000 });

const API = "http://localhost/admin/api";
const ID = "0199d3a4-1b2c-7d3e-8f40-123456789abc";
const KBD: RichNodeSchema = { name: "app.kbd", label: "Shortcut", inline: true, attrs: [{ name: "keys", label: "keys", kind: "text", required: true, max: 10 }] };

let uploads = 0;
let busyFirst = false;
/** An upload's answer waits for this. */
let hold: Promise<void> = Promise.resolve();
const server = setupServer(
  http.get("*/admin/api/auth/csrf", () => HttpResponse.json({ csrfToken: "t", userId: "1" })),
  http.get("*/admin/api/panel", () => HttpResponse.json({
    brand: "x", user: { id: "1", name: "a", email: "a@b.c" }, navigation: [], system: {}, settings: [], pages: [],
    permissions: ["media.view_any", "media.view"], uploads: { maxBytes: 1_000_000, maxConcurrent: 2 },
  })),
  http.get("*/admin/api/resources/posts/schema", () => HttpResponse.json({
    schemaVersion: 1, vocabularyVersion: 1, resource: { slug: "posts" }, operation: "create", abilities: {},
    form: { columns: 1, components: [{ type: "section", components: [
      { type: "rich_editor", name: "content", label: "Content", rules: [], richNodes: [KBD], collection: "post-content" },
    ] }] },
    table: { columns: [] },
  })),
  // A field the user may change on existing records only: absent from the create form.
  http.get("*/admin/api/resources/quizzes/schema", ({ request }) => {
    const view = new URL(request.url).searchParams.get("operation") === "view";
    return HttpResponse.json({
      schemaVersion: 1, vocabularyVersion: 1, resource: { slug: "quizzes" }, operation: view ? "view" : "create", abilities: {},
      form: { columns: 1, components: view
        ? [{ type: "rich_editor", name: "notes", label: "Notes", rules: [], richNodes: [KBD], disabled: true }]
        : [{ type: "text_input", name: "title", label: "Title", rules: [] }] },
      table: { columns: [] },
    });
  }),
  http.post("*/admin/api/media", async () => {
    await hold;
    uploads++;
    if (busyFirst && uploads === 1) return HttpResponse.json({ message: "busy", code: "too_many_requests" }, { status: 429, headers: { "Retry-After": "1" } });
    return HttpResponse.json({ data: { id: ID, name: "a.png", mime: "image/png", size: 3, inline: true } }, { status: 201 });
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());
beforeEach(() => {
  uploads = 0;
  busyFirst = false;
});

function Providers({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = createSession({ basePath: "/admin", apiPath: API }, client, () => {});
  return (
    <SessionContext.Provider value={session}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </SessionContext.Provider>
  );
}

describe("the host's level 5", () => {
  it("exports the forms' widgets", () => {
    expect(UI_VERSION).toBeGreaterThanOrEqual(5);
    for (const name of ["RichEditor", "RichTextView", "MediaField", "MediaPicker", "MediaThumb", "useImageViewer", "useMediaAccess",
      "useMediaUpload", "FormField", "FieldError", "RepeaterRow", "IconButton"]) {
      expect(MODULES.ui, name).toHaveProperty(name);
    }
  });
});

describe("RichEditor", () => {
  it("edits a document, null when there is none, with the elements of the field it names", async () => {
    const changes: (RichDocument | null)[] = [];
    function Host() {
      const [doc, setDoc] = useState<RichDocument | null>(null);
      return <RichEditor id="answer" label="Answer" value={doc} field={{ resource: "posts", name: "content" }}
        onChange={(next) => { changes.push(next); setDoc(next); }} />;
    }
    render(<Providers><Host /></Providers>);
    const box = await screen.findByRole("textbox", { name: "Answer" });
    // The field's elements, and the core's formulas.
    expect(screen.getByRole("button", { name: "Insert an element" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Formula" })).toBeTruthy();
    await userEvent.click(box);
    await userEvent.keyboard("Hi");
    await waitFor(() => expect(changes.at(-1)).toEqual({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] }));
    (box as unknown as { editor: Editor }).editor.commands.clearContent(true);
    await waitFor(() => expect(changes.at(-1)).toBeNull());
  });

  it("borrows a field the create form lacks from the view page", async () => {
    render(<Providers><RichEditor id="notes" label="Notes" value={null} field={{ resource: "quizzes", name: "notes" }} onChange={() => {}} /></Providers>);
    await screen.findByRole("textbox", { name: "Notes" });
    expect(screen.getByRole("button", { name: "Insert an element" })).toBeTruthy();
  });

  it("takes no application element without a field, and draws documents read-only", async () => {
    render(<Providers><RichEditor id="a" label="Plain" value={null} onChange={() => {}} /></Providers>);
    await screen.findByRole("textbox", { name: "Plain" });
    expect(screen.queryByRole("button", { name: "Insert an element" })).toBeNull();
    const { container } = render(
      <Providers>
        <RichTextView doc={{ type: "doc", version: 4, content: [{ type: "paragraph", content: [{ type: "math", attrs: { latex: "\\frac{1}{2}" } }] }] }} />
      </Providers>,
    );
    expect(container.querySelector("math mfrac")).not.toBeNull();
  });
});

describe("MediaField", () => {
  it("uploads and removes, with an id or null", async () => {
    const changes: unknown[] = [];
    function Host() {
      const [value, setValue] = useState<string | string[] | null>(null);
      return <MediaField id="image" label="Image" value={value} rules={{ accept: ["image/*"] }}
        onChange={(next) => { changes.push(next); setValue(next); }} />;
    }
    const { container } = render(<Providers><Host /></Providers>);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(["png"], "a.png", { type: "image/png" }));
    await waitFor(() => expect(changes.at(-1)).toBe(ID));
    await userEvent.click(await screen.findByRole("button", { name: /Remove/ }));
    expect(changes.at(-1)).toBeNull();
  });

  it("reports a finished upload through the latest callback, keeping edits made meanwhile", async () => {
    let release = () => {};
    hold = new Promise((resolve) => { release = resolve; });
    function Host() {
      const [row, setRow] = useState<{ title: string; image: string | null }>({ title: "a", image: null });
      // A callback closing over the whole value, as an extension's row editor writes it.
      return (
        <>
          <input aria-label="Title" value={row.title} onChange={(e) => setRow({ ...row, title: e.target.value })} />
          <MediaField id="image" label="Image" value={row.image} onChange={(image) => setRow({ ...row, image: image as string | null })} />
          <output>{`${row.title}|${row.image ?? ""}`}</output>
        </>
      );
    }
    const { container } = render(<Providers><Host /></Providers>);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(["png"], "a.png", { type: "image/png" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "bc");
    release();
    await waitFor(() => expect(container.querySelector("output")?.textContent).toBe(`abc|${ID}`));
    hold = Promise.resolve();
  });

  it("uploads from an extension's own code, sent again after a 429", async () => {
    busyFirst = true;
    let upload: ReturnType<typeof useMediaUpload> | null = null;
    function Host() {
      upload = useMediaUpload();
      return null;
    }
    render(<Providers><Host /></Providers>);
    await waitFor(() => expect(upload).not.toBeNull());
    const item = await upload!(new File(["png"], "a.png", { type: "image/png" }), { collection: "post-content" });
    expect(item.id).toBe(ID);
    expect(uploads).toBe(2);
  });

  it("never sends a file in another session than the one it was asked in", async () => {
    busyFirst = true;
    let upload: ReturnType<typeof useMediaUpload> | null = null;
    let session: ReturnType<typeof useSession> | null = null;
    function Host() {
      upload = useMediaUpload();
      session = useSession();
      return null;
    }
    render(<Providers><Host /></Providers>);
    await waitFor(() => expect(upload).not.toBeNull());
    const pending = upload!(new File(["png"], "a.png", { type: "image/png" }));
    // Refused (429) once: while it waits to be sent again, the session changes.
    await waitFor(() => expect(uploads).toBe(1));
    session!.api.resetCsrf();
    await expect(pending).rejects.toMatchObject({ status: 409, body: { code: "session_changed" } });
    expect(uploads).toBe(1);
  });
});

describe("form parts", () => {
  it("frame a control with its label, help and error", () => {
    render(
      <FormField id="mode" label="Match" help="How answers match" error="is required" required>
        {(aria) => <select id="mode" {...aria} />}
      </FormField>,
    );
    const control = screen.getByRole("combobox", { name: /Match/ });
    expect(control.getAttribute("aria-invalid")).toBe("true");
    expect(control.getAttribute("aria-describedby")).toBe("mode-help mode-error");
    expect(screen.getByRole("alert").textContent).toBe("is required");
  });

  it("draw a repeater row's moves and removal, a missing move disabled", async () => {
    const removed = vi.fn();
    render(<RepeaterRow title="Option 1" onMoveUp={null} onMoveDown={() => {}} onRemove={removed}>body</RepeaterRow>);
    expect((screen.getByRole("button", { name: "Move up" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(removed).toHaveBeenCalled();
    render(<RepeaterRow title="Alone" />);
    expect(screen.getAllByRole("button", { name: "Move up" })).toHaveLength(1);
  });

  it("give dialogs a footer that stays and a size, the default unchanged", () => {
    render(<Dialog open onClose={() => {}} title="Plain">x</Dialog>);
    const plain = screen.getByRole("dialog", { name: "Plain" });
    expect(plain.className).toContain("max-w-md");
    expect(plain.querySelector(".border-t")).toBeNull();
    render(<Dialog open onClose={() => {}} title="Wide" size="lg" footer={<button type="button">Done</button>}>x</Dialog>);
    const wide = screen.getByRole("dialog", { name: "Wide" });
    expect(wide.className).toContain("max-w-2xl");
    expect(within(wide).getByRole("button", { name: "Done" }).parentElement?.className).toContain("border-t");
  });
});
