import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { ApiClient, ApiError } from "@/api/client";
import { setLocale } from "@/i18n";

const calls: { method: string; path: string; csrf: string | null }[] = [];
let csrfToken = "t1";
let meStatus = 200;

const server = setupServer(
  http.all("http://localhost/admin/api/*", ({ request }) => {
    const url = new URL(request.url);
    calls.push({ method: request.method, path: url.pathname, csrf: request.headers.get("x-csrf-token") });
    if (url.pathname.endsWith("/auth/csrf")) return HttpResponse.json({ csrfToken });
    if (url.pathname.endsWith("/auth/me")) {
      return meStatus === 200 ? HttpResponse.json({ user: {} }) : HttpResponse.json({ message: "Unauthenticated.", code: "unauthenticated" }, { status: 401 });
    }
    if (url.pathname.endsWith("/stale")) {
      return HttpResponse.json({ message: "CSRF token mismatch.", code: "csrf_mismatch" }, { status: 403 });
    }
    if (url.pathname.endsWith("/slow")) return new HttpResponse(null, { status: 408 });
    if (url.pathname.endsWith("/debugged")) {
      return HttpResponse.json({
        message: "Server error.", code: "internal_error",
        debug: { type: "blog::StoreDown", message: "the store is down", location: "src/http/posts.rs:42", causes: [], panic: false },
      }, { status: 500 });
    }
    if (url.pathname.endsWith("/gateway")) {
      return HttpResponse.json({ message: "Server error.", code: "internal_error" }, { status: 504 });
    }
    if (url.pathname.endsWith("/busy")) {
      return HttpResponse.json({ message: "x", code: "too_many_requests" }, { status: 429, headers: { "Retry-After": "30" } });
    }
    if (url.pathname.endsWith("/coded")) {
      return HttpResponse.json({
        message: "The given data was invalid.", code: "validation_failed",
        errors: { title: ["may not be longer than 5 characters", "Mine"] }, formErrors: ["conflicts with existing data"],
        issues: { title: [{ code: "max_length", params: { max: "5" } }, { code: "custom", params: { message: "Mine" } }] },
        formIssues: [{ code: "conflicts", params: {} }],
      }, { status: 422 });
    }
    if (url.pathname.endsWith("/conflict")) {
      return HttpResponse.json({ message: "The upload took too long; send it again.", code: "write_conflict", reason: "upload_expired" }, { status: 409 });
    }
    if (url.pathname.endsWith("/invalid")) {
      return HttpResponse.json({ message: "The given data was invalid.", code: "validation_failed", errors: { title: ["is required"] }, formErrors: ["conflict"] }, { status: 422 });
    }
    if (url.pathname.endsWith("/gone")) return HttpResponse.json({ message: "Unauthenticated.", code: "unauthenticated" }, { status: 401 });
    if (url.pathname.endsWith("/down")) return HttpResponse.error();
    if (url.pathname.endsWith("/truncated")) {
      return new HttpResponse('{"data": {"key"', { status: 201, headers: { "Content-Type": "application/json" } });
    }
    return request.method === "DELETE" ? new HttpResponse(null, { status: 204 }) : HttpResponse.json({ ok: true });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  calls.length = 0;
  csrfToken = "t1";
  meStatus = 200;
});

/** The error a request fails with. */
const refused = (request: Promise<unknown>) =>
  request.then(
    () => { throw new Error("expected a failure"); },
    (e: unknown) => e as ApiError,
  );

const client = (onUnauthenticated = vi.fn()) => new ApiClient({ apiPath: "http://localhost/admin/api", onUnauthenticated });

describe("ApiClient", () => {
  it("fetches the CSRF token once and sends it on writes only", async () => {
    const api = client();
    await api.get("/panel");
    await Promise.all([api.post("/a", {}), api.patch("/b", {})]);
    await api.delete("/c");
    expect(calls.filter((c) => c.path.endsWith("/auth/csrf"))).toHaveLength(1);
    expect(calls.find((c) => c.path.endsWith("/panel"))?.csrf).toBeNull();
    expect(calls.filter((c) => ["POST", "PATCH", "DELETE"].includes(c.method)).every((c) => c.csrf === "t1")).toBe(true);
  });

  it("refetches the token after a reset (login/logout rotate it)", async () => {
    const api = client();
    await api.post("/a", {});
    api.resetCsrf();
    csrfToken = "t2";
    await api.post("/a", {});
    expect(calls.at(-1)?.csrf).toBe("t2");
  });

  it("reports 401 once per response and forgets the token", async () => {
    const onUnauthenticated = vi.fn();
    const api = client(onUnauthenticated);
    await expect(api.get("/gone")).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it("on a stale CSRF token probes the session and never replays the write", async () => {
    const onUnauthenticated = vi.fn();
    const api = client(onUnauthenticated);
    meStatus = 401;
    const error = await api.post("/stale", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("csrf_mismatch");
    expect(calls.filter((c) => c.path.endsWith("/stale"))).toHaveLength(1);
    expect(calls.some((c) => c.path.endsWith("/auth/me"))).toBe(true);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it("hands the probed identity to the session after a CSRF failure", async () => {
    const onSessionProbe = vi.fn();
    const api = new ApiClient({ apiPath: "http://localhost/admin/api", onSessionProbe });
    await api.post("/stale", {}).catch(() => undefined);
    expect(onSessionProbe).toHaveBeenCalledWith({ user: {} });
  });

  it("maps validation, throttling, empty and network errors", async () => {
    const api = client();
    const invalid = (await api.post("/invalid", {}).catch((e: unknown) => e)) as ApiError;
    expect(invalid.fieldErrors).toEqual({ title: ["is required"] });
    expect(invalid.formErrors).toEqual(["conflict"]);
    const busy = (await api.get("/busy").catch((e: unknown) => e)) as ApiError;
    expect(busy.message).toContain("30 s");
    const slow = (await api.get("/slow").catch((e: unknown) => e)) as ApiError;
    expect(slow.code).toBe("timeout");
    const down = (await api.post("/down", {}).catch((e: unknown) => e)) as ApiError;
    expect(down.code).toBe("network_error");
    expect(down.message).toContain("may have been applied");
  });

  it("adds a local debug server's details after the message", () => {
    const debug = { type: "blog::StoreDown", message: "the store is down", location: "src/http/posts.rs:42", causes: ["refused"], panic: false };
    const error = new ApiError(500, { message: "Server error.", code: "internal_error", debug });
    expect(error.message).toMatch(/ \[blog::StoreDown @ src\/http\/posts\.rs:42\] the store is down$/);
    const plain = new ApiError(500, { message: "Server error.", code: "internal_error" });
    expect(plain.message).not.toContain("[");
    const nowhere = new ApiError(500, { message: "Server error.", code: "internal_error", debug: { ...debug, location: null } });
    expect(nowhere.message).toMatch(/\[blog::StoreDown\] the store is down$/);
  });

  it("keeps a local debug server's details on a write whose outcome is unknown", async () => {
    const error = (await client().post("/debugged", {}).catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe("outcome_unknown");
    expect(error.body.debug?.type).toBe("blog::StoreDown");
    expect(error.message).toContain("may have been applied");
    expect(error.message).toMatch(/\[blog::StoreDown @ src\/http\/posts\.rs:42\] the store is down$/);
    const read = (await client().get("/debugged").catch((e: unknown) => e)) as ApiError;
    expect(read.code).toBe("internal_error");
    expect(read.body.debug?.location).toBe("src/http/posts.rs:42");
  });

  it("reports a cut-off success body of a write as possibly applied", async () => {
    const error = (await client().post("/truncated", {}).catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("incomplete_response");
    expect(error.message).toContain("may have been applied");
  });

  it("never sends a write prepared before the session was reset", async () => {
    let release: () => void = () => {};
    server.use(
      http.get("http://localhost/admin/api/auth/csrf", async () => {
        await new Promise<void>((r) => (release = r));
        return HttpResponse.json({ csrfToken: "B's token", userId: null });
      }),
    );
    const api = client();
    const write = api.post("/a", { draft: "A" }).catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 10));
    api.resetCsrf(); // e.g. a 401 on another request
    release();
    const error = (await write) as ApiError;
    expect(error.code).toBe("session_changed");
    expect(calls.some((c) => c.path.endsWith("/a"))).toBe(false);
    server.resetHandlers();
  });

  it("ignores a 401 that answers a request from before the current sign-in", async () => {
    let release: () => void = () => {};
    server.use(
      http.get("http://localhost/admin/api/old", async () => {
        await new Promise<void>((r) => (release = r));
        return HttpResponse.json({ message: "Unauthenticated.", code: "unauthenticated" }, { status: 401 });
      }),
    );
    const onUnauthenticated = vi.fn();
    const api = client(onUnauthenticated);
    const old = api.get("/old").catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 10));
    api.resetCsrf(); // signed in again meanwhile
    release();
    expect(((await old) as ApiError).code).toBe("session_changed");
    expect(onUnauthenticated).not.toHaveBeenCalled();
    server.resetHandlers();
  });

  it("treats a failed write's 500 as possibly applied", async () => {
    server.use(http.post("http://localhost/admin/api/boom", () => HttpResponse.json({ message: "Server error.", code: "internal_error" }, { status: 500 })));
    const error = (await client().post("/boom", {}).catch((e: unknown) => e)) as ApiError;
    expect(error.maybeApplied).toBe(true);
    server.resetHandlers();
  });

  it("treats a write timeout as possibly applied, a read timeout as a plain error", async () => {
    const write = (await client().post("/gateway", {}).catch((e: unknown) => e)) as ApiError;
    expect(write.code).toBe("outcome_unknown");
    expect(write.maybeApplied).toBe(true);
    const read = (await client().get("/gateway").catch((e: unknown) => e)) as ApiError;
    expect(read.maybeApplied).toBe(false);
  });

  it("a cut-off read (e.g. the CSRF token) is not a possibly applied write", async () => {
    server.use(
      http.get("http://localhost/admin/api/auth/csrf", () =>
        new HttpResponse('{"csrfToken": "t', { status: 200, headers: { "Content-Type": "application/json" } }),
      ),
    );
    const error = (await client().post("/never-sent", {}).catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe("incomplete_read");
    expect(error.maybeApplied).toBe(false);
    expect(calls.some((c) => c.path.endsWith("/never-sent"))).toBe(false);
    server.resetHandlers();
  });

  it("after a credential rotation, a late 401 for the old credentials is ignored", async () => {
    let release: () => void = () => {};
    server.use(
      http.get("http://localhost/admin/api/slow-read", async () => {
        await new Promise<void>((r) => (release = r));
        return HttpResponse.json({ message: "Unauthenticated.", code: "unauthenticated" }, { status: 401 });
      }),
    );
    const onUnauthenticated = vi.fn();
    const api = client(onUnauthenticated);
    const read = api.get("/slow-read").catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 10));
    await api.post("/auth/password", {}); // succeeds; the hook then starts a new epoch
    api.resetCsrf();
    csrfToken = "rotated";
    release();
    await read;
    expect(onUnauthenticated).not.toHaveBeenCalled();
    await api.post("/a", {});
    expect(calls.at(-1)?.csrf).toBe("rotated");
    server.resetHandlers();
  });

  it("returns undefined for 204", async () => {
    await expect(client().delete("/x")).resolves.toBeUndefined();
  });

  it("shows server messages in the panel's language, by code", async () => {
    setLocale("vi");
    try {
      const api = client();
      const invalid = await refused(api.post("/coded", {}));
      expect(invalid.fieldErrors.title).toEqual(["không được dài quá 5 ký tự", "Mine"]);
      expect(invalid.formErrors).toEqual(["xung đột với dữ liệu hiện có"]);
      expect(invalid.message).toBe("Dữ liệu không hợp lệ.");
      const conflict = await refused(api.post("/conflict", {}));
      expect(conflict.message).toBe("Tải lên mất quá nhiều thời gian; hãy gửi lại.");
      const busy = await refused(api.get("/busy"));
      expect(busy.message).toBe("Thử quá nhiều lần. Hãy thử lại sau 30 giây.");
      expect(busy.code).toBe("too_many_requests");
    } finally {
      setLocale("en");
    }
  });

  it("knows a failed write may have been applied in every language", async () => {
    for (const locale of ["en", "vi"] as const) {
      setLocale(locale);
      const api = client();
      const write = await refused(api.post("/down", {}));
      const read = await refused(api.get("/down"));
      expect([write.maybeApplied, read.maybeApplied], locale).toEqual([true, false]);
    }
    setLocale("en");
  });
});

