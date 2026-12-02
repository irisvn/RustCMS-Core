---
name: rustcms-extension
description: Customize the RustCMS admin panel in this application with custom pages, slots, widgets, React pages, admin routes or realtime events. Use when the user asks for a screen or behaviour that resources alone do not give.
---

# Extending the admin panel (RustCMS 0.15.0)

1. Pick the smallest tool: a template page (`rustcms make:page ReportPage`),
   a script page (`--script`), or a React page (`--react`, built with npm in
   `resources/admin`). Widgets: `rustcms make:widget acme/color`.
2. Templates are escaped, then sanitized on the server: never mark output as
   safe, never loosen the Content Security Policy.
3. JSON for a page: `AdminRoutes` with an explicit `AdminAccess` per route.
   Streams and sockets only through `AdminRoutes::events` and
   `AdminRoutes::socket`.
4. React pages use the SDK in `resources/admin/sdk` (`rustcms make:sdk`
   updates it; edited files are kept). Commit the built
   `resources/admin/{js,css}`.

Read:
- Customizing the panel: https://irisvn.github.io/RustCMS/dev/admin/customizing.html
- React pages: https://irisvn.github.io/RustCMS/dev/admin/react-pages.html
- Admin routes: https://irisvn.github.io/RustCMS/dev/admin/admin-routes.html
- Realtime: https://irisvn.github.io/RustCMS/dev/admin/realtime.html
- Custom fields: https://irisvn.github.io/RustCMS/dev/admin/custom-fields.html
