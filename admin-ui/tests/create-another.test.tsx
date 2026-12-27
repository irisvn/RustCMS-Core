// "Create & continue" (`Form::create_another`): the record is saved, then an
// empty create form opens in place with the declared values kept and sent
// again; a refused save keeps the form; without the declaration, no button.
// The schema is the server's contract.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { SessionContext } from "@/api/context";
import type { ResourceSchema } from "@/api/types";
import { createAppRouter } from "@/app/router";
import { createSession } from "@/app/session";
import contract from "../../fixtures/contract/options-fn.schema.create.json";
import answered from "../../fixtures/contract/options-fn.options.json";

const fixture = contract as unknown as ResourceSchema;
// Keeps two of the inputs the contract names.
const resource: ResourceSchema = { ...fixture, form: { ...fixture.form, createAnother: ["category", "topic"] } };
let schema: unknown;
let sent: Array<Record<string, unknown>>;
let refuse: boolean;

const server = setupServer(
  http.get("*/admin/api/auth/me", () => HttpResponse.json({ user: { id: "1", name: "A", email: "a@b.c" }, guard: "admin", permissions: [], superAdmin: true })),
  http.get("*/admin/api/auth/csrf", () => HttpResponse.json({ csrfToken: "t", userId: "1" })),
  http.get("*/admin/api/panel", () =>
    HttpResponse.json({ brand: "Test", user: { id: "1", name: "Ada", email: "a@b.c" }, navigation: [resource.resource] }),
  ),
  http.get("*/admin/api/resources/option_entries/schema", () => HttpResponse.json(schema as object)),
  http.get("*/admin/api/resources/:slug/fields/:field/options", () => HttpResponse.json({ data: [] })),
  http.post("*/admin/api/resources/option_entries/form/options", () => HttpResponse.json({ options: answered.options })),
  http.post("*/admin/api/resources/option_entries/records", async ({ request }) => {
    const body = (await request.json()) as { data?: Record<string, unknown> };
    sent.push(body.data ?? (body as Record<string, unknown>));
    if (refuse) {
      return HttpResponse.json({ message: "Invalid.", code: "validation_failed", errors: { title: ["is taken"] } }, { status: 422 });
    }
    return HttpResponse.json(
      { data: { key: String(sent.length), title: "x", data: {}, abilities: { view: true, update: true, delete: true } } },
      { status: 201 },
    );
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());
beforeEach(() => {
  schema = resource;
  sent = [];
  refuse = false;
});

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = createSession({ basePath: "", apiPath: "http://localhost/admin/api" }, queryClient, () => {});
  const router = createAppRouter({ queryClient, session }, createMemoryHistory({ initialEntries: ["/r/option_entries/create"] }));
  render(
    <SessionContext.Provider value={session}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </SessionContext.Provider>,
  );
  return router;
}
const title = () => screen.getByLabelText(/^Title/);
const category = () => screen.getByLabelText(/^Category/);
const topic = () => screen.getByLabelText(/^Topic/);
const fill = async () => {
  await userEvent.type(await screen.findByLabelText(/^Title/), "One");
  await userEvent.type(screen.getByLabelText(/^Hint/), "h");
  await userEvent.selectOptions(category(), "Fruit");
  await waitFor(() => expect(topic()).toHaveTextContent("Pear"));
  await userEvent.selectOptions(topic(), "Pear");
};
const again = () => userEvent.click(screen.getByRole("button", { name: "Create & continue" }));

it("saves, then opens an empty form with the kept values, sent again untouched", async () => {
  const router = mount();
  await fill();
  await again();
  await waitFor(() => expect(title()).toHaveValue(""));
  expect(router.state.location.pathname).toBe("/r/option_entries/create");
  expect(screen.getByLabelText(/^Hint/)).toHaveValue("");
  expect(category()).toHaveDisplayValue("Fruit");
  await waitFor(() => expect(topic()).toHaveDisplayValue("Pear"));
  expect(title()).toHaveFocus();
  expect(await screen.findByText("Created. You can enter the next one.")).toBeInTheDocument();

  await userEvent.type(title(), "Two");
  await again();
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]).toMatchObject({ title: "One", hint: "h", category: "fruit", topic: "pear" });
  expect(sent[1]).toMatchObject({ title: "Two", category: "fruit", topic: "pear" });
  expect(sent[1]).not.toHaveProperty("hint");
  // A third form keeps them too; leaving it untouched asks nothing.
  await waitFor(() => expect(title()).toHaveValue(""));
  expect(category()).toHaveDisplayValue("Fruit");
  await userEvent.click(screen.getByRole("link", { name: "Cancel" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/r/option_entries"));
});

it("keeps the form when the save is refused; Create then goes to the record", async () => {
  refuse = true;
  const router = mount();
  await fill();
  await again();
  expect(await screen.findByText(/is taken/)).toBeInTheDocument();
  expect(title()).toHaveValue("One");
  refuse = false;
  await userEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/r/option_entries/records/2"));
});

it("focuses past inputs hidden by a condition", async () => {
  const rank = resource.form.components.find((c) => "name" in c && c.name === "rank")!;
  // Shown unless the category is veg: first in the form, hidden in the next one.
  const components = [rank, ...resource.form.components.filter((c) => c !== rank)];
  schema = { ...resource, form: { ...resource.form, components } };
  mount();
  await userEvent.type(await screen.findByLabelText(/^Title/), "One");
  await userEvent.selectOptions(category(), "Veg");
  await again();
  await waitFor(() => expect(title()).toHaveValue(""));
  expect(category()).toHaveDisplayValue("Veg");
  expect(title()).toHaveFocus();
});

it("sends an untouched default as declared each time", async () => {
  const at = "2026-01-01T00:00:00.500";
  const hint = resource.form.components.find((c) => "name" in c && c.name === "hint")!;
  const starts = { ...hint, name: "starts_at", label: "Starts", type: "date_time_picker", valueType: "local_datetime", default: at };
  schema = { ...resource, form: { ...resource.form, components: [...resource.form.components, starts], createAnother: ["starts_at"] } };
  mount();
  for (const name of ["One", "Two"]) {
    await userEvent.type(await screen.findByLabelText(/^Title/), name);
    await again();
    await waitFor(() => expect(title()).toHaveValue(""));
  }
  expect(sent.map((s) => s.starts_at)).toEqual([at, at]);
});

it("has no such button without the declaration", async () => {
  schema = { ...resource, form: { ...resource.form, createAnother: undefined } };
  mount();
  await screen.findByLabelText(/^Title/);
  expect(screen.getByRole("button", { name: "Create" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create & continue" })).toBeNull();
});
