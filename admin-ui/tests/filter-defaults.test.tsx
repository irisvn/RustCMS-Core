import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { SessionContext } from "@/api/context";
import type { FilterSchema, ResourceSchema } from "@/api/types";
import { createAppRouter } from "@/app/router";
import { createSession } from "@/app/session";
import { addDays, resolveRange } from "@/lib/date-range";
import { setTimeZone, todayIn } from "@/lib/zone";
import { defaultParams, filterKeys, rangeParams } from "@/renderers/table";
import posts from "../../fixtures/contract/posts.schema.json";

describe("date ranges", () => {
  it("relative ranges are whole periods, last days end today", () => {
    expect(resolveRange({ relative: "today" }, "2026-03-04")).toEqual({ from: "2026-03-04", until: "2026-03-04" });
    expect(resolveRange({ relative: "this_year" }, "2026-12-31")).toEqual({ from: "2026-01-01", until: "2026-12-31" });
    expect(resolveRange({ relative: "this_year" }, "2027-01-01")).toEqual({ from: "2027-01-01", until: "2027-12-31" });
    expect(resolveRange({ relative: "this_month" }, "2028-02-10")).toEqual({ from: "2028-02-01", until: "2028-02-29" });
    expect(resolveRange({ relative: "this_month" }, "2026-02-10")).toEqual({ from: "2026-02-01", until: "2026-02-28" });
    expect(resolveRange({ relative: "this_month" }, "2026-12-31")).toEqual({ from: "2026-12-01", until: "2026-12-31" });
    // Weeks start on Monday: 2026-03-01 is a Sunday.
    expect(resolveRange({ relative: "this_week" }, "2026-03-01")).toEqual({ from: "2026-02-23", until: "2026-03-01" });
    expect(resolveRange({ relative: "this_week" }, "2026-03-02")).toEqual({ from: "2026-03-02", until: "2026-03-08" });
    expect(resolveRange({ relative: "last_days", days: 7 }, "2026-03-02")).toEqual({ from: "2026-02-24", until: "2026-03-02" });
    expect(resolveRange({ relative: "last_days", days: 1 }, "2026-01-01")).toEqual({ from: "2026-01-01", until: "2026-01-01" });
    expect(resolveRange({ from: "2026-01-01" }, "2026-03-02")).toEqual({ from: "2026-01-01", until: undefined });
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
  });

  it("today is the panel zone's, else the browser's", () => {
    // 23:30 UTC on 31 December is already 1 January in GMT+7.
    const now = new Date("2026-12-31T23:30:00Z");
    expect(todayIn("Asia/Ho_Chi_Minh", now)).toBe("2027-01-01");
    expect(todayIn("UTC", now)).toBe("2026-12-31");
    expect(todayIn(undefined, new Date(2026, 5, 15, 12))).toBe("2026-06-15");
  });

  it("bounds follow the column's kind, instants from the zone's midnights", () => {
    const filter = (valueType: string): FilterSchema => ({ type: "date_range", name: "at", label: "At", valueType });
    expect(rangeParams(filter("date"), { relative: "this_year" }, "2026-05-05")).toEqual({
      "filter[at][gte]": "2026-01-01",
      "filter[at][lte]": "2026-12-31",
    });
    expect(rangeParams(filter("local_datetime"), { relative: "today" }, "2026-05-05")).toEqual({
      "filter[at][gte]": "2026-05-05T00:00:00",
      "filter[at][lt]": "2026-05-06T00:00:00",
    });
    setTimeZone("Asia/Ho_Chi_Minh");
    try {
      expect(rangeParams(filter("instant"), { relative: "this_year" }, "2026-05-05")).toEqual({
        "filter[at][gte]": "2025-12-31T17:00:00.000Z",
        "filter[at][lt]": "2026-12-31T17:00:00.000Z",
      });
      // An open end is cleared.
      expect(rangeParams(filter("instant"), { until: "2026-01-01" }, "2026-05-05")).toEqual({
        "filter[at][gte]": "",
        "filter[at][lt]": "2026-01-01T17:00:00.000Z",
      });
    } finally {
      setTimeZone(undefined);
    }
  });

  it("defaults of each filter type", () => {
    const filters: FilterSchema[] = [
      { type: "select", name: "kind", label: "Kind", valueType: "string", default: { in: ["~none"] } },
      { type: "ternary", name: "done", label: "Done", valueType: "bool", default: { eq: false } },
      { type: "date_range", name: "day", label: "Day", valueType: "date", default: { range: { from: "2026-01-01" } } },
      { type: "ternary", name: "other", label: "Other", valueType: "bool" },
    ];
    expect(defaultParams(filters, "2026-05-05")).toEqual({
      "filter[kind][in]": "~none",
      "filter[done][eq]": "false",
      "filter[day][gte]": "2026-01-01",
    });
  });
});

describe("filter parameters", () => {
  it("are the ones each control writes and reads", () => {
    const range = (valueType: string): FilterSchema => ({ type: "date_range", name: "at", label: "At", valueType });
    expect(filterKeys(range("date"))).toEqual(["filter[at][gte]", "filter[at][lte]"]);
    // Timed columns end before the next day (`lt`); an `lte` in the address is no control's.
    expect(filterKeys(range("instant"))).toEqual(["filter[at][gte]", "filter[at][lt]"]);
    expect(filterKeys(range("local_datetime"))).toEqual(["filter[at][gte]", "filter[at][lt]"]);
    expect(filterKeys({ type: "select", name: "s", label: "S", valueType: "string" })).toEqual(["filter[s][in]"]);
    expect(filterKeys({ type: "ternary", name: "t", label: "T", valueType: "bool" })).toEqual(["filter[t][eq]"]);
  });
});

describe("the list", () => {
  const base = posts as unknown as ResourceSchema;
  const year = todayIn().slice(0, 4);
  const schema: ResourceSchema = {
    ...base,
    table: {
      ...base.table,
      filters: [
        ...base.table.filters,
        { type: "date_range", name: "day", label: "Day", valueType: "date", default: { range: { relative: "this_year" } }, presets: [{ relative: "today" }, { label: "Spring", from: `${year}-03-01`, until: `${year}-05-31` }] },
      ],
    },
  };
  const asked: string[] = [];
  // A table with an image column (some tests).
  let imageColumn = false;
  // A select filter on the field of the ternary `published` (one test).
  let sharedField = false;
  const publishedSelect: FilterSchema = { type: "select", name: "published", label: "Published state", valueType: "bool", options: [{ value: true, label: "Yes" }, { value: false, label: "No" }] };
  const cover = { type: "image", name: "cover", label: "Cover", valueType: "uuid", sortable: false, searchable: false, size: 40 };
  const server = setupServer(
    http.get("*/admin/api/auth/me", () => HttpResponse.json({ user: { id: "1", name: "A", email: "a@b.c" }, guard: "admin", permissions: [], superAdmin: true })),
    http.get("*/admin/api/auth/csrf", () => HttpResponse.json({ csrfToken: "t", userId: "1" })),
    http.get("*/admin/api/panel", () => HttpResponse.json({ brand: "T", user: { id: "1", name: "A", email: "a@b.c" }, navigation: [schema.resource] })),
    http.get("*/admin/api/resources/posts/schema", () =>
      HttpResponse.json({
        ...schema,
        table: {
          ...schema.table,
          columns: imageColumn ? [...schema.table.columns, cover] : schema.table.columns,
          filters: sharedField ? [...schema.table.filters, publishedSelect] : schema.table.filters,
        },
        operation: "view",
      })),
    http.get("*/admin/api/resources/posts/records", ({ request }) => {
      asked.push(new URL(request.url).search);
      return HttpResponse.json({ data: [], meta: { page: 1, perPage: 25, total: 0, lastPage: 1 } });
    }),
    http.get("*/admin/api/exports", () => HttpResponse.json([])),
  );
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterAll(() => server.close());
  beforeEach(() => (asked.length = 0));

  let router: ReturnType<typeof createAppRouter>;
  function mount(search = "") {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = createSession({ basePath: "", apiPath: "http://localhost/admin/api" }, queryClient, () => {});
    router = createAppRouter({ queryClient, session }, createMemoryHistory({ initialEntries: ["/r/posts" + search] }));
    render(
      <SessionContext.Provider value={session}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </SessionContext.Provider>,
    );
  }

  const thisYear = { "filter[day][gte]": `${year}-01-01`, "filter[day][lte]": `${year}-12-31` };

  it("opens with the defaults, and a cleared list stays cleared", async () => {
    mount("?sort=-title");
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: "-title", ...thisYear }));
    expect(await screen.findByLabelText("Day from")).toHaveValue(`${year}-01-01`);
    await waitFor(() => expect(asked.at(-1)).toContain(encodeURIComponent("filter[day][gte]")));
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ sort: "-title", filters: "none" }));
    expect(screen.getByLabelText("Day from")).toHaveValue("");
    // Opened again from a bare link: the defaults again.
    await act(() => router.navigate({ to: "/r/$slug", params: { slug: "posts" } }));
    await waitFor(() => expect(router.state.location.search).toEqual(thisYear));
  });

  it("keeps a filter in the address, and quick ranges fill both days", async () => {
    mount("?filter[published][eq]=true");
    await screen.findByLabelText("Day from");
    expect(router.state.location.search).toEqual({ "filter[published][eq]": "true" });
    // Every request had the address's filters (none was sent before the defaults).
    expect(asked.every((q) => !q.includes("day"))).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Spring" }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ "filter[published][eq]": "true", "filter[day][gte]": `${year}-03-01`, "filter[day][lte]": `${year}-05-31` }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(router.state.location.search["filter[day][gte]"]).toBe(todayIn()));
    // Removing the last filter one by one also marks the list cleared.
    await userEvent.selectOptions(screen.getByLabelText("Published"), "");
    await userEvent.clear(screen.getByLabelText("Day from"));
    await userEvent.clear(screen.getByLabelText("Day until"));
    await waitFor(() => expect(router.state.location.search).toEqual({ filters: "none" }));
  });

  it("a link with a search or the trash gets no defaults", async () => {
    mount("?search=Post");
    await screen.findByLabelText("Day from");
    expect(router.state.location.search).toEqual({ search: "Post" });
    expect(screen.getByLabelText("Day from")).toHaveValue("");
  });

  it("a list opened on a search stays unfiltered when the search is erased", async () => {
    mount("?search=Post");
    await userEvent.clear(await screen.findByLabelText("Search"));
    await waitFor(() => expect(router.state.location.search).toEqual({ filters: "none" }));
    expect(screen.getByLabelText("Day from")).toHaveValue("");
  });

  it("drops the page and ignores empty filters when applying the defaults", async () => {
    mount("?page=7&filter[published][eq]=");
    await waitFor(() => expect(router.state.location.search).toEqual(thisYear));
  });

  it("a search erased next to an empty filter keeps the list unfiltered", async () => {
    mount("?search=Post&filter[published][eq]=");
    await userEvent.clear(await screen.findByLabelText("Search"));
    await waitFor(() => expect(router.state.location.search).toEqual({ filters: "none" }));
    expect(screen.getByLabelText("Day from")).toHaveValue("");
  });

  it("a search erased next to a key the API is not sent keeps the list unfiltered", async () => {
    mount("?search=Post&filter[old]=x");
    await userEvent.clear(await screen.findByLabelText("Search"));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ filters: "none" }));
  });

  it("a key the API is not sent does not count as an active filter", async () => {
    mount("?filter[published][eq][x]=true");
    await waitFor(() => expect(router.state.location.search).toMatchObject(thisYear));
    // Only the default range is active: the malformed key is not sent, so not counted.
    await waitFor(() => expect(screen.getByRole("button", { name: /^Filters/ }).textContent).toBe("Filters1"));
  });

  it("two filters on one field count by the parameters each writes", async () => {
    sharedField = true;
    try {
      mount("?filter[published][eq]=true");
      await screen.findByLabelText("Published state");
      // The ternary writes `eq`, the select `in`: one filter is active.
      await waitFor(() => expect(screen.getByRole("button", { name: /^Filters/ }).textContent).toBe("Filters1"));
    } finally {
      sharedField = false;
    }
  });

  it("a table with an image column holds at most 25 rows a page", async () => {
    imageColumn = true;
    try {
      mount("?filters=none&per_page=100");
      const sizes = await screen.findByLabelText("Per page");
      await waitFor(() => expect(asked.length).toBeGreaterThan(0));
      expect(asked.every((q) => q.includes("per_page=25"))).toBe(true);
      expect([...sizes.querySelectorAll("option")].map((o) => o.getAttribute("value"))).toEqual(["10", "25"]);
    } finally {
      imageColumn = false;
    }
  });

  it("asks for no records before the defaults are applied", async () => {
    mount();
    await screen.findByLabelText("Day from");
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    expect(asked.every((q) => q.includes(encodeURIComponent("filter[day][gte]")))).toBe(true);
  });
});
