import { expect, signIn, test } from "./fixtures";
import { adminApi } from "./records";

// Rich text version 4 in the real panel: a fraction inside the text and a
// formula on its own line, written with the dialog's palette, saved (the
// server checks them), drawn as MathML on the view page and in the editor
// again. The CSP watcher of `fixtures.ts` fails the test on any violation.
test("formulas are inserted from the dialog, saved and shown as MathML", async ({ page, watch: _ }) => {
  await signIn(page, "admin@example.test");
  try {
    await page.goto("/admin/r/posts/create");
    await page.getByLabel("Title").fill("Formula post");
    const editor = page.getByRole("textbox", { name: "Content" });
    await editor.click();
    await page.keyboard.type("Compute ");

    // A mixed number from the palette, completed by typing.
    await page.getByRole("button", { name: "Formula" }).click();
    let dialog = page.getByRole("dialog", { name: "Formula" });
    const source = dialog.getByLabel("Formula (LaTeX)");
    await dialog.getByRole("button", { name: "Fraction" }).click();
    await expect(source).toHaveValue("\\frac{}{}");
    // Empty parts: refused with the character where they are.
    await expect(dialog.getByText(/character 6/)).toBeVisible();
    await source.fill("\\frac{3}{4} + 2\\frac{1}{2}");
    await expect(dialog.locator("math mfrac")).toHaveCount(2);
    await dialog.getByRole("button", { name: "Insert" }).click();
    await expect(editor.locator("math mfrac")).toHaveCount(2);

    // A formula on its own line.
    await page.keyboard.press("End");
    await page.keyboard.type(".");
    await page.getByRole("button", { name: "Formula" }).click();
    dialog = page.getByRole("dialog", { name: "Formula" });
    await dialog.getByLabel("Formula (LaTeX)").fill("10^{2} = 100");
    await dialog.getByRole("radio", { name: "On its own line" }).check();
    await dialog.getByRole("button", { name: "Insert" }).click();
    await expect(editor.locator('math[display="block"] msup')).toHaveCount(1);

    expect(await page.locator("[style]").count(), "no inline styles").toBe(0);
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { name: "Formula post" })).toBeVisible();

    // The view page draws the same document.
    const main = page.getByRole("main");
    await expect(main.locator('math[display="inline"] mfrac')).toHaveCount(2);
    await expect(main.locator('math[display="block"] msup')).toHaveText("102");

    // Stored as version 4, the LaTeX as written.
    const key = new URL(page.url()).pathname.split("/").pop()!;
    const record = (await (await page.request.get(`/admin/api/resources/posts/records/${key}`)).json()) as { data: { data: Record<string, unknown> } };
    const raw = record.data.data.content;
    const content = (typeof raw === "string" ? JSON.parse(raw) : raw) as { version: number; content: unknown[] };
    expect(content.version).toBe(4);
    type Part = { type: string; attrs?: { latex?: string }; content?: Part[] };
    const latex = (parts: Part[]): string[] => parts.flatMap((p) => (p.type.startsWith("math") ? [String(p.attrs?.latex)] : latex(p.content ?? [])));
    expect(latex(content.content as Part[])).toEqual(["\\frac{3}{4} + 2\\frac{1}{2}", "10^{2} = 100"]);

    // The edit form opens it as it is: double-clicking a formula edits it.
    await page.getByRole("link", { name: "Edit" }).click();
    const again = page.getByRole("textbox", { name: "Content" });
    await again.locator(".rich-math-node").first().dblclick();
    await expect(page.getByRole("dialog", { name: "Edit the formula" }).getByLabel("Formula (LaTeX)")).toHaveValue("\\frac{3}{4} + 2\\frac{1}{2}");
    await page.getByRole("dialog", { name: "Edit the formula" }).getByRole("button", { name: "Cancel" }).click();
  } finally {
    // Leave no record behind (count-based specs read the posts).
    const left = (await (await page.request.get("/admin/api/resources/posts/records?search=Formula%20post&trashed=with")).json()) as {
      data?: { key: string; trashed?: boolean }[];
    };
    for (const { key, trashed } of left.data ?? []) {
      const path = `resources/posts/records/${encodeURIComponent(key)}`;
      // Deleted permanently from the trash only.
      if (!trashed) await adminApi(page, "DELETE", path);
      await adminApi(page, "DELETE", `${path}/force`);
    }
  }
});
