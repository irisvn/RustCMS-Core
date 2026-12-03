---
name: rustcms-resource
description: Add or change an admin resource (list, form, record page, actions) for a model in this RustCMS application. Use when the user asks for a new admin screen, field, filter, column, action or relationship in the admin panel.
---

# Admin resource (RustCMS {{ version }})

1. The model exists in `src/models` (otherwise `rustcms make:model Post -m`,
   then edit the migration and run `rustcms migrate`).
2. `rustcms make:resource Post --generate` writes `src/admin/resources/post_resource.rs`
   and registers it in `src/providers/admin_panel_provider.rs`. Add
   `--belongs-to category_id=categories` for each foreign key.
3. Declare only the columns the panel may show or write: an undeclared column
   never leaves the server.
4. Who may do what: by default the permissions `posts.*`
   (`PermissionPolicy`). For more, `rustcms make:policy PostPolicy`, then
   attach it in the resource (`fn policy()`, as the command prints: it is not
   attached for you). Per-record visibility: the resource's `scope()`. Both
   are enforced on every path, relationships and actions included.
5. Test it with `rustcms make:test PostAdminTest`: a permitted user succeeds,
   a user without the permission is refused, a record outside the scope is not
   found.

Read:
- Resources: {{ docs }}admin/resources.html
- Forms: {{ docs }}admin/forms.html, tables: {{ docs }}admin/tables.html,
  actions: {{ docs }}admin/actions.html
- Relationships: {{ docs }}admin/relationships.html
- Authorization in the panel: {{ docs }}admin/authorization.html
- Writes that lock a parent: {{ docs }}admin/resources.html#parent-locks
- Secrets in a form: {{ docs }}digging-deeper/encryption.html
