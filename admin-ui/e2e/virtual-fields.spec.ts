import { expect, signIn, test } from "./fixtures";
import { adminApi } from "./records";

// A virtual field (ADR 0046) in the real panel: the demo's category
// highlights, drawn by its React extension (`registerField`), stored in their
// own table with the category's save. The CSP watcher of `fixtures.ts` fails
// the test on any violation.
test("a category's highlights are edited in its form and saved with it", async ({ page, watch: _ }) => {
  await signIn(page, "admin@example.test");
  try {
    await page.goto("/admin/r/categories/create");
    await page.getByRole("textbox", { name: "Name *" }).fill("Highlighted");
    // The field reads the form's values as they are typed.
    await expect(page.getByText("Highlights of Highlighted")).toBeVisible();
    // The slug follows the name (a form reaction).
    await expect(page.getByRole("textbox", { name: "Slug *" })).toHaveValue("highlighted");

    // A highlight without a title: the server's error lands under its part.
    const field = page.locator(".demo-highlights");
    await page.getByRole("button", { name: "Add a highlight" }).click();
    await page.getByRole("button", { name: "Create" }).click();
    await expect(field.getByRole("alert")).toHaveText("is required");

    await page.getByRole("textbox", { name: "Title *" }).fill("First");
    await page.getByRole("textbox", { name: "Text" }).click();
    await page.keyboard.type("Why it matters");
    await page.getByRole("button", { name: "Add a highlight" }).click();
    await page.getByRole("textbox", { name: "Title *" }).nth(1).fill("Second");
    expect(await page.locator("[style]").count(), "no inline styles").toBe(0);
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { name: "Highlighted" })).toBeVisible();

    // The view page draws them with the field's `view`.
    const main = page.getByRole("main");
    await expect(main.getByText("First", { exact: true })).toBeVisible();
    await expect(main.getByText("Why it matters")).toBeVisible();
    await expect(main.getByText("Second", { exact: true })).toBeVisible();

    // Edited in one save: the second moved up, the first removed.
    await page.getByRole("link", { name: "Edit" }).click();
    await expect(page.getByRole("textbox", { name: "Title *" }).first()).toHaveValue("First");
    await page.getByRole("button", { name: "Move up" }).nth(1).click();
    await expect(page.getByRole("textbox", { name: "Title *" }).first()).toHaveValue("Second");
    await page.getByRole("button", { name: "Remove" }).nth(1).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(main.getByText("Second", { exact: true })).toBeVisible();
    await expect(main.getByText("First", { exact: true })).toHaveCount(0);

    // A link category hides the field (its highlights are kept, not sent).
    await page.getByRole("link", { name: "Edit" }).click();
    await page.getByLabel("Layout").selectOption({ label: "A link" });
    await expect(page.getByText("Highlights of Highlighted")).toHaveCount(0);
  } finally {
    // Leave no record behind (its highlights go with it).
    const left = (await (await page.request.get("/admin/api/resources/categories/records?search=Highlighted")).json()) as {
      data?: { key: string }[];
    };
    for (const { key } of left.data ?? []) await adminApi(page, "DELETE", `resources/categories/records/${encodeURIComponent(key)}`);
  }
});
