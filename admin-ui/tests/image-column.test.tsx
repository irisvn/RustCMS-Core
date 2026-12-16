// Image columns (vocabulary 29): a media field's images in a list, the first
// `limit` of a list then "+n", a gray box for a file that does not load (no
// other request), and the viewer opened without reaching the row.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { SessionContext } from "@/api/context";
import type { ColumnSchema, Envelope } from "@/api/types";
import { createSession } from "@/app/session";
import { Cell } from "@/renderers/table";

const API = "http://localhost/admin/api";
const ids = ["a", "b", "c", "d", "e"].map((c) => `0199d3a4-1b2c-7d3e-8f40-00000000000${c}`);
const asked: string[] = [];

const server = setupServer(
  http.get("*/admin/api/auth/csrf", () => HttpResponse.json({ csrfToken: "t", userId: "1" })),
  http.get("*/admin/api/resources/media/records/:id", ({ params }) => {
    asked.push(String(params.id));
    return HttpResponse.json({ data: { key: params.id, title: "cover.png", abilities: {}, data: { name: "cover.png", mime: "image/png", size: "10", width: 10, height: 10, alt: null } } });
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
beforeEach(() => (asked.length = 0));

function Providers({ children }: { children: React.ReactNode }) {
  const client = new QueryClient();
  const session = createSession({ basePath: "/admin", apiPath: API }, client, () => {});
  return (
    <SessionContext.Provider value={session}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </SessionContext.Provider>
  );
}

const column = (extra: Partial<ColumnSchema>): ColumnSchema =>
  ({ type: "image", name: "cover", label: "Cover", valueType: "uuid", sortable: false, searchable: false, size: 40, ...extra }) as ColumnSchema;
const record = (value: unknown): Envelope => ({ key: "1", title: "Post", abilities: {}, data: { cover: value } }) as unknown as Envelope;

describe("image column", () => {
  it("shows one image, lazily, at its size", () => {
    render(<Providers><Cell column={column({ size: 64 })} record={record(ids[0])} /></Providers>);
    const image = document.querySelector("img")!;
    expect(image.getAttribute("src")).toBe(`${API}/media/${ids[0]}/file`);
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("alt", "");
    expect(image.style.width).toBe("64px");
  });

  it("shows the first images of a list, then how many more", () => {
    render(<Providers><Cell column={column({ valueType: "json", limit: 2 })} record={record(ids)} /></Providers>);
    expect(document.querySelectorAll("img")).toHaveLength(2);
    expect(screen.getByText("+3")).toBeInTheDocument();
  });

  it("shows nothing without a value", () => {
    const { container } = render(<Providers><Cell column={column({})} record={record(null)} /></Providers>);
    expect(container.querySelector("img")).toBeNull();
  });

  it("a file that does not load is a gray box that opens nothing", () => {
    render(<Providers><Cell column={column({})} record={record(ids[0])} /></Providers>);
    fireEvent.error(document.querySelector("img")!);
    expect(screen.getByRole("img", { name: "File unavailable" })).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the images still with preview(false)", () => {
    render(<Providers><Cell column={column({ preview: false })} record={record(ids[0])} /></Providers>);
    expect(document.querySelector("img")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the viewer goes through the images shown, not those behind +n", async () => {
    render(<Providers><Cell column={column({ valueType: "json", limit: 2 })} record={record(ids)} /></Providers>);
    await userEvent.click(screen.getAllByRole("button", { name: "View image" })[0]!);
    expect(await screen.findByText("1 / 2")).toBeInTheDocument();
  });

  it("only media ids make a file URL", () => {
    render(<Providers><Cell column={column({ valueType: "json", limit: 5 })} record={record(["..", ".", "x/y", ids[0]])} /></Providers>);
    const images = [...document.querySelectorAll("img")];
    expect(images.map((i) => i.getAttribute("src"))).toEqual([`${API}/media/${ids[0]}/file`]);
  });

  it("takes UUIDs written as 32 digits", () => {
    const simple = ids[0]!.replaceAll("-", "");
    render(<Providers><Cell column={column({})} record={record(simple)} /></Providers>);
    expect(document.querySelector("img")!.getAttribute("src")).toBe(`${API}/media/${simple}/file`);
  });

  it("rows of the previous query open no viewer", () => {
    render(<Providers><Cell column={column({})} record={record(ids[0])} stale /></Providers>);
    expect(document.querySelector("img")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("opens the viewer without reaching the row", async () => {
    const row = vi.fn();
    render(
      <Providers>
        <div onClick={row}><Cell column={column({})} record={record(ids[0])} /></div>
      </Providers>,
    );
    await userEvent.click(screen.getByRole("button", { name: "View image" }));
    expect(await screen.findByLabelText("Image viewer")).toBeInTheDocument();
    expect(row).not.toHaveBeenCalled();
  });
});
