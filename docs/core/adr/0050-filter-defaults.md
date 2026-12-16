# ADR 0050: Filter defaults and date presets

- Status: accepted (unreleased)
- Date: 2026-12-14

## Context

A list always opened unfiltered. An application wanting its users to start on
"this year's records" (a school year, an accounting year) had no way to say
so, and a date range filter had to be filled in day by day.

Filament has `->default()` on filters (applied when the table opens, kept in
the session) and `DateRangePicker` presets in plugins.

## Decision

1. **`TableFilter::default(value)`**: one option of a `SelectFilter` (the
   panel's select shows one value; checked against its options at boot, no
   comma since `in` lists are split on commas, `~none` with `.none()`; refused on a
   `belongs_to` filter, which picks records), `true`/`false` of a
   `TernaryFilter`, a `DateRange` of a `DateRangeFilter`. A value that does not
   suit the filter type panics at boot.
2. **`DateRange`**: relative ranges `today()`, `this_week()` (Monday to
   Sunday), `this_month()`, `this_year()` (whole periods, later days
   included), `last_days(n)` (ending today), and fixed ones `between`, `from`,
   `until` (`NaiveDate`, both bounds included). The schema carries the range,
   not its days: the SPA works them out from today in the panel's zone (ADR
   0049; else the browser's) and turns them into `gte`/`lt` like a filter the
   user fills in. The server never computes "today" for a list.
3. **Applied by the SPA, in the address**: a list opened with no
   `filter[...]`, `search` or `trashed` parameter (a link that searches or
   opens the trash asks for all matches) gets its defaults written into the URL (replacing
   the entry) before any records are asked for. They are then ordinary
   filters: counted in the badge, exported, shared in links, changed or
   cleared by the user. The API has no defaults: a client sees what it asks
   for.
4. **Cleared stays cleared**: when a change leaves a list that has defaults
   without any filter (the user removes the last one, or erases the search of
   a list opened on a search), the URL gets `filters=none`, so reloading,
   going back or erasing a search does not apply them again. A bare link (the
   menu, a record page's way back) opens the list with its defaults again;
   the page of the unfiltered list is dropped. The import page's link back
   carries `filters=none` so freshly imported records are not hidden.
5. **Presets**: `DateRangeFilter::presets([..])` sets quick-range buttons
   (default: today, last 7 and 30 days, this month, this year; `[]` none).
   Relative ranges are named by the SPA in the user's language; a
   `DateRange::label("..")` is translated in the resource's scope like other
   labels.
6. Schema (vocabulary 29): `FilterSchema.default` (`{ in }`, `{ eq }` or
   `{ range }`) and `FilterSchema.presets`, both left out with filters of
   unreadable fields.

## Consequences

- A list waits for its schema before asking for records (one round trip on
  the first visit; the schema is cached after): it tells whether defaults
  apply and whether an image column bounds the page.
- Records outside the default are hidden until the user clears it: a demo
  default `this_year()` on `published_at` hides drafts (no date). Applications
  choose defaults knowing that.
- Relative defaults use today's date when applied, not when the schema
  loaded (a tab left open past midnight).
- Not done: defaults on `belongs_to` filters, a "reset to defaults" button,
  a server-side `custom` range.

## Review (PR #12, 2026-12-16)

- Boot checks a default as a list request reads it: a select value not
  empty, without a comma or surrounding spaces, and a value of the column; a
  ternary default on a boolean column; a range (default or presets) on a
  date, date-time or instant column; no default on a `belongs_to` filter,
  whatever its type; the defaults together at most the 10 conditions a list
  request takes (a range counts one per end).
- Whether a change leaves the list without filters counts only filters with
  a value (an empty `filter[..]` key no longer brings the defaults back).
- Image columns: a list with one offers at most 25 rows a page (each image
  is a download, 600 a minute per user); only UUIDs make a file URL; rows of
  the previous query open no viewer.
