# ADR 0048: The local debug page

- Status: accepted (unreleased)
- Date: 2026-12-03
- Plan: `docs/core/plans/debug-error-page.md` (reviewed by Codex)

## Context

A 500 answered "Server error." everywhere; the developer had to find the log
line. Laravel for Rust (and Laravel) show a debug page when `APP_DEBUG` is on.
Until now `app.debug` was explicitly ignored by the framework ("error
responses never carry internal details"), and a new `.env` sets it to `true`,
so a forgotten value in production must stay harmless.

## Decision

1. **Gate.** The page exists only on a router built with `app.debug` and
   `app.env = local`, and only for a loopback client as resolved by
   `ClientIp` and socket peer (no peer means no page), that names a local
   host (one `Host`, agreeing with the URI's authority, no user info, a
   numeric port; `localhost`, `*.localhost`, a loopback address, or
   `app.url`'s host: against DNS rebinding) and carries no proxy header at
   all (`Forwarded`, `Via`, any `X-Forwarded-*`, `X-Real-IP`, …), even from a trusted proxy (a tunnel or local proxy forwards the
   Internet from 127.0.0.1). With
   `debug` in `production`, `serve` logs a warning and ignores it. Remote
   debugging is not offered.
2. **Capture.** `AppError::Internal` holds `InternalError` (message, type
   name, `#[track_caller]` location, causes, an unresolved backtrace while any
   debug router exists in the process). The debug middleware gives each
   request that may see the page a context; a layer inside the panic catcher
   makes it current while the request's service is called and polled, and a
   panic hook (installed once, chaining) writes the panic's location there.
   A panic gets a location only when exactly one panic of the request had
   its message, none was dropped past the bound, and no panic with that
   message ever happened outside a request (a spawned task's panic, even an
   old one, resumed here runs no hook): no location rather than a wrong one.
   The matched route is written there too, so both survive unwinding. Nothing
   is cut before `redact`: the report bounds messages and causes.
3. **Rendering.** `AppError::into_response` puts a `Report` in the response's
   extensions (never on the wire); the debug middleware (inside the timeout,
   outside the panic catcher) renders it as HTML for a navigation or JSON with
   `debug` otherwise, `Cache-Control: no-store`. The JSON is built from the
   report, never by parsing a body.
4. **The page is its own document**, not a panel page:
   `default-src 'none'; style-src 'sha256-…'; script-src 'sha256-…'` (the
   hashes of its constant stylesheet and script). The script only copies the
   report ("Copy as Markdown", asked by the owner for pasting into an AI
   assistant); the report is escaped text in a `<textarea>`, never script. This is not an exception to ADR 0019: no panel or custom
   HTML policy is loosened, and every piece of text is escaped.
5. **What is shown.** Allowlisted headers, query values replaced by `…`, no
   body; source read only from regular `.rs` files under fixed canonical
   roots (the current directory when it is a Cargo project, never `/` or
   `$HOME`; rustcms's workspace; Cargo's registry and git checkouts), the
   resolved file a `.rs`, opened under its root's directory handle (opened
   once, one component at a time through its parent's handle, each the very
   directory its name holds, so a link swapped in anywhere, before or after,
   changes nothing) with `cap-std`
   (no link or `..` leaves it, even if a directory was swapped meanwhile),
   without blocking (`O_NONBLOCK`), the name not followed being the very
   regular file opened (same device and inode), at most 1 MB; messages and
   causes bounded.
   `InternalError::redact` cleans the message and the causes (settings hooks
   use it).

## Consequences

- Breaking: code building or destructuring `AppError::Internal(String)`
  changes (upgrade note).
- Not covered: 408 timeouts, `/health`'s 503, hand-built responses, failures
  after a stream started.
- Messages, causes and source can quote data: documented as a tool for the
  developer's machine.
