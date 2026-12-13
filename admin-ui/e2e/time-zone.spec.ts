import type { Page } from "@playwright/test";
import { expect, signIn, test } from "./fixtures";

// The demo's panel is in Asia/Ho_Chi_Minh (`AdminProvider::timezone`, ADR 0049):
// instants are entered, shown and filtered in it, whatever the browser's zone.
test.use({ timezoneId: "America/New_York" });

async function adminApi(page: Page, method: string, path: string, body?: unknown): Promise<unknown> {
  const csrf = (await (await page.request.get("/admin/api/auth/csrf")).json()) as { csrfToken: string };
  const response = await page.request.fetch(`/admin/api/${path}`, {
    method,
    data: body,
    headers: { "X-CSRF-Token": csrf.csrfToken, Origin: new URL(page.url()).origin, "Content-Type": "application/json" },
  });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBeTruthy();
  return response.status() === 204 ? null : response.json();
}

async function createPost(page: Page, title: string, publishedAt: string): Promise<string> {
  const body = { title, published: true, published_at: publishedAt };
  return ((await adminApi(page, "POST", "resources/posts/records", body)) as { data: { key: string } }).data.key;
}

test("instants are entered, shown and filtered in the panel's time zone", async ({ page, watch: _ }) => {
  const tag = Date.now().toString(36);
  await signIn(page, "admin@example.test");
  // 09:00 and 00:30 on 13 December in Hanoi; the second is still the 12th in UTC.
  const morning = await createPost(page, `Zoned morning ${tag}`, "2026-12-13T02:00:00Z");
  const night = await createPost(page, `Zoned night ${tag}`, "2026-12-12T17:30:00Z");
  try {
    // The form shows the zone's clock and names it.
    await page.goto(`/admin/r/posts/records/${morning}/edit`);
    await page.getByRole("tab", { name: "Publishing" }).click();
    const date = page.getByLabel("Published at");
    await expect(date).toHaveValue("2026-12-13T09:00");
    await expect(page.getByText("GMT+7")).toBeVisible();
    // A time typed in is read in the zone.
    await date.fill("2026-12-13T10:15");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(async () => {
      const record = (await (await page.request.get(`/admin/api/resources/posts/records/${morning}`)).json()) as {
        data: { data: { published_at: string } };
      };
      return new Date(record.data.data.published_at).toISOString();
    }).toBe("2026-12-13T03:15:00.000Z");

    // The list shows the zone's clock (`MMM d, yyyy, h:mm a`).
    await page.goto(`/admin/r/posts?search=${tag}`);
    await expect(page.getByRole("row", { name: /Zoned morning/ }).locator("time")).toHaveText("Dec 13, 2026, 10:15 AM");
    await expect(page.getByRole("row", { name: /Zoned night/ }).locator("time")).toHaveText("Dec 13, 2026, 12:30 AM");

    // A day of the zone: both posts are on the 13th, none on the 12th.
    // The filters are open by default.
    await page.getByLabel("Published at from").fill("2026-12-13");
    await page.getByLabel("Published at until").fill("2026-12-13");
    await expect(page.getByRole("row", { name: /Zoned (morning|night)/ })).toHaveCount(2);
    await page.getByLabel("Published at from").fill("2026-12-12");
    await page.getByLabel("Published at until").fill("2026-12-12");
    await expect(page.getByRole("row", { name: /Zoned (morning|night)/ })).toHaveCount(0);
  } finally {
    await adminApi(page, "DELETE", `resources/posts/records/${morning}`);
    await adminApi(page, "DELETE", `resources/posts/records/${night}`);
  }
});
