import { type Page, expect } from "@playwright/test";

/** A write to the admin API as the signed-in user of `page` (CSRF token and Origin of the panel). */
export async function adminApi(page: Page, method: string, path: string, body?: unknown): Promise<unknown> {
  const csrf = (await (await page.request.get("/admin/api/auth/csrf")).json()) as { csrfToken: string };
  const origin = new URL(page.url()).origin;
  const response = await page.request.fetch(`/admin/api/${path}`, {
    method,
    data: body,
    headers: { "X-CSRF-Token": csrf.csrfToken, Origin: origin, "Content-Type": "application/json" },
  });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBeTruthy();
  return response.status() === 204 ? null : response.json();
}

/** A post of this test only (the seeded ones are shared by every spec): its key. */
export async function createPost(page: Page, title: string, published: boolean): Promise<string> {
  const created = (await adminApi(page, "POST", "resources/posts/records", {
    title,
    published,
    published_at: published ? new Date().toISOString() : null,
  })) as { data: { key: string } };
  return created.data.key;
}

/** Moves the post to the trash (the seeded counts stay as other specs expect them). */
export async function trashPost(page: Page, key: string): Promise<void> {
  await adminApi(page, "DELETE", `resources/posts/records/${encodeURIComponent(key)}`);
}

/** The demo panel's zone (`AdminProvider::timezone`). */
export const DEMO_ZONE = "Asia/Ho_Chi_Minh";

/** `date`'s day (`YYYY-MM-DD`) in the demo panel's zone. */
export function demoDay(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: DEMO_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/**
 * Seeded published posts of this year in the demo's zone (the posts list's
 * default filter): post `i` (even, 2 to 30) was published `i` days before the
 * seed, so early in January some belong to last year.
 */
export function thisYearsSeededPosts(now: Date = new Date()): number {
  const year = demoDay(now).slice(0, 4);
  return Array.from({ length: 15 }, (_, k) => 2 * (k + 1)).filter((i) => demoDay(new Date(now.getTime() - i * 86_400_000)).startsWith(year)).length;
}

/** The posts list's count text for `n` records (English). */
export const recordsText = (n: number) => (n === 1 ? "1 record" : `${n} records`);
