---
name: rustcms-api
description: Add or change a JSON API endpoint in this RustCMS application (routes, controllers, validation, JSON resources, API tokens). Use when the user asks for an API route or a change to what the API returns or accepts.
---

# JSON API (RustCMS 0.16.0)

1. `rustcms make:api Post` writes a controller, a JSON resource and the list
   and show routes in `src/routes/api.rs`.
2. Every route declares its access in `ApiRoutes` (`Access::public`,
   `Access::authenticated`, `Access::can("posts.view")`): it is checked before
   any extractor reads the request. Never authorize inside a handler after
   reading the body.
3. Read the body with `Validated<T>`, lists with `Pagination`. Limit abuse
   with `Throttle<N>` on routes with `Access::authenticated()` or
   `Access::can(…)`, before the body extractor: it needs a token (a public
   route would answer 401).
4. The JSON resource lists exactly the fields to return: never serialize a
   whole model, never an `Encrypted<T>` column. 64-bit integers and decimals
   are strings on the wire.
5. Test each route: allowed, refused without access, invalid input
   (`rustcms make:test PostApiTest`). `rustcms route:list` shows every route
   with its access.

Read:
- Routing and access: https://irisvn.github.io/RustCMS/dev/basics/routing.html
- Validation and pagination: https://irisvn.github.io/RustCMS/dev/basics/validation.html
- Errors: https://irisvn.github.io/RustCMS/dev/basics/errors.html
- API tokens: https://irisvn.github.io/RustCMS/dev/api/authentication.html
- Wire format: https://irisvn.github.io/RustCMS/dev/reference/wire-format.html
