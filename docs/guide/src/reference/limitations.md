# Limitations

What RustCMS does not do yet, the fixed limits it enforces, and behaviours to
know before relying on it. Read it when you plan an application, so a limit
does not surprise you in production.

## Not supported yet

- Pivot columns in the record's own form (a `BelongsToManySelect` links with
  the pivot's database defaults; edit pivot columns in the relation manager),
  and a `BelongsToManySelect` for relations with required pivot fields or
  records with more than 100 links; belongs-to-many to the same resource, two
  relations over one pivot table, or to a resource declaring `lock_parent`.
- Excel files; dashboard widgets with sums or averages (widgets count or list
  records).
- The rare historic days whose midnight, in the panel's time zone, fell inside
  a change of the clocks that began the evening before: the day starts as late
  as the change is long (01:00 for a change from 23:30 to 00:30), so its first
  minutes count in the day before.
- Email verification flows (invitations mark the address verified).
- Mail rate limits shared between instances (`max_per_minute` counts per
  process); DKIM signing; attachments.
- Settings of kinds other than text, textarea, integer (`i32`), boolean, select,
  key/value, date, secret and media (one file, or a list) (store larger numbers
  or decimals as text).
- Translations of content (only the interface is translated: English, Vietnamese).
- Composite primary keys; sorting by related columns.
- Column types without a wire kind: `smallint`, `tinyint`, unsigned integers,
  `time`, binary, enums and arrays cannot be admin fields
  ([Wire format](wire-format.md#unsupported-column-types)).
- Server-side image resizing (the Media grid scales the originals in the
  browser), range requests, presigned or public media URLs (files are served
  only through the panel, after an authorization check; add your own route
  for public files).
- MariaDB; Redis Cluster.
- Idempotency keys outside resource creates (relation creates included),
  actions, media uploads, CSV import uploads and background export requests.
- Managing API-guard roles from the panel (use `rustcms role:assign`).
- Cron expressions in a time zone other than UTC.
- Reactions on inputs inside repeater rows, on settings pages and in action
  forms; computed options (`options_fn`) anywhere but a resource form's own
  inputs ([Forms](../admin/forms.md#options-computed-on-the-server)).

## Fixed limits

| Limit | Value | Where |
|---|---|---|
| Rows a list, export or dashboard count checks one by one (per-record policies, trashed lists, SQLite dated counts) | 10,000 | beyond: 422 `too_many_matches` for lists and exports at once, a background export failed as `too_many_matches`, a `too_many` widget on the dashboard ([Admin API](admin-api.md#limits)) |
| Rows of a background export | 10,000 | beyond: the export fails as `too_many_to_export` ([Import and export](../admin/import-export.md#at-once-or-in-the-background)) |
| Keys per action or lookup | 500 (100 for a field's options lookup) | [Admin API](admin-api.md#limits) |
| Keys per attach or detach | 100 | [Relationships](../admin/relationships.md) |
| `per_page` | 100 | [Admin API](admin-api.md#lists) |
| Recipients of one mail | 50 | [Mail](../digging-deeper/mail.md) |
| An encrypted value (its JSON) | 32 KiB; never searched, sorted or filtered | [Encrypted columns](../digging-deeper/encryption.md#pitfalls-and-limits) |
| Live idempotency keys per user | 1,000 (429 beyond) | [Admin API](admin-api.md#retrying-writes-safely) |
| Rows of a relationship repeater | `max_items` in the form and [`[admin] repeater_rows`](../getting-started/configuration.md#admin-configadmintoml) (default 50, at most 500): rows read, rows reordered, entries of each part of a save | more rows: the repeater is read-only; a save beyond: 422 `too_many_rows` ([Forms](../admin/forms.md#child-records)) |
| Files one save refers to | 2,000 distinct (fields, rich text and repeater rows together) | beyond: 422 `too_many_media` ([Media](../admin/media.md#media-fields)) |
| Options computed on the server (`options_fn`) | 5 s each (`.options_timeout`, at most 30 s); 500 options and 64 KiB per answer; asking shares the reactions' 120 requests a minute per user | a save that cannot check them fails with `options_failed` ([Forms](../admin/forms.md#options-computed-on-the-server)) |
| Computed values (`computed()`) | 5 s each (`.timeout`, at most 30 s); 60 view pages a minute per user, 2 at once per user, 8 at once in all | beyond: the value shows "Not available" ([Infolists](../admin/infolists.md#computed-values)) |

## Writes in flight

Signing out one session, or revoking one API token, does not abort a change
that the same credential already started. Sign-out everywhere, password
changes and disabling a user apply from the next request (with the opt-in
`auth.jwt.session_cache_ms` and `auth.permission_generation_cache_ms`, within
those times on other instances, see
[Credential revocation](../security/revocation.md#several-instances)), and changes made
through `RbacService` re-check the credential under lock. A resource write
keeps the permissions it started with.

## Background work

- Schedules run only in `rustcms serve`, never in console commands,
  `queue:work` or tests ([Scheduling](../digging-deeper/scheduling.md)).
- The auth, idempotency, media and exports clean-ups are framework
  schedules, run only by `serve` with the scheduler: a deployment without it
  runs them from cron ([Data retention](../operations/retention.md#from-cron)).
  Each instance sweeps the files it staged itself (`serve`, `queue:work`).

## Databases

- **SQLite decimals** are stored as REAL: values are shown at the column
  scale, but precision is that of a 64-bit float. Use PostgreSQL or MySQL for
  money.
- **Search** compares `LOWER(column) LIKE LOWER(pattern)`: case-insensitive
  for all of Unicode on PostgreSQL, for ASCII only on SQLite. It uses no index;
  full-text search is out of scope.
- **Named locks on MySQL**: `rustcms::db::xact_lock` works only with the names
  the framework creates (`rbac`, `lineage:<slot>`, `idem:<slot>`); other names
  fail on MySQL ([Database schema](database-schema.md#rustcms_locks)).
- MySQL specifics (collation, non-transactional DDL) are in
  [Database](../basics/database.md#mysql).

## Deployments

One instance, or several sharing one standalone Redis and shared media
storage ([Several instances](../digging-deeper/instances.md)).
Password-hashing and upload concurrency limits are per instance; runtime
branding is cached per instance, and each instance runs its own realtime
hubs.

## Size

The panel ships as one JavaScript file of about 1.36 MB (about 417 KB
gzipped) and one stylesheet of about 42 KB (about 8 KB gzipped), embedded in
the binary. The server sends them uncompressed, with a one-year immutable
cache: put a compressing reverse proxy in front if the first load matters.
Binary sizes depend on the features and drivers you build with; measure your
own release build.
