# ADR 0049: The panel's time zone

- Status: accepted (unreleased)
- Date: 2026-12-13

## Context

Instants (`timestamp with time zone`, wire kind `instant`) were shown in the
browser's zone (lists, record pages, history, queue), entered in UTC (forms,
on purpose: the same text meant the same instant for every user) and filtered
by days of the browser's zone; the dashboard counted days of UTC and CSV
exports wrote UTC. An application whose users all live in one zone (a
Vietnamese school: UTC+7) saw a form 7 hours apart from its list, and the
dashboard's "today" began at 07:00.

Filament has `->timezone()` per field and a panel default
(`FilamentTimezone::set()`); Laravel has `app.timezone`.

## Decision

1. **`AdminProvider::timezone(name)`**: an IANA name, checked at boot with
   `jiff` (an unknown name panics). The database and the API keep UTC
   (ADR 0003 unchanged); the zone is the panel's way of showing and reading
   clock times.
2. **Without it nothing changes**: shown in the browser's zone, entered in
   UTC, dashboard days of UTC, exports `Z`. Existing applications see no
   difference.
3. **With it**, every place the panel turns an instant into a clock time or
   back uses the zone:
   - the SPA receives `timeZone` in its configuration (`<meta>`); lists,
     record pages, history, queue and schedules format instants in it
     (`Intl` takes IANA names, no library); patterns' `z` names it;
   - forms show and read `datetime-local` text in it and name it (`GMT+7`);
   - date filters (lists, audit log) send the zone's midnights;
   - the dashboard's buckets are calendar days of the zone (a day is not
     always 24 hours) and its counts compare instants with the zone's
     midnights; dates and local date-times, which have no zone, are compared
     with the zone's clock (`DynResource::counted` takes the zone);
   - CSV exports write instants with the zone's offset
     (`2026-12-13T09:00:00+07:00`, `CellKind::Instant`) and name the file by
     the zone's date. An import reads any offset, so a file goes back as it
     came.
4. **Clock changes**: a time the clocks skip is read as the time after the
   change (02:30 on a spring-forward day is 03:30), a repeated time as its
   first occurrence. Same rule in Rust (`PanelZone::instant`) and TypeScript
   (`wallToInstant`).
5. **Not touched**: dates and local date-times (no zone, shown and stored as
   they are), the soft-delete marker and other values the server writes
   itself (UTC), MySQL sessions (`+00:00`), the API.

## Consequences

- One zone per panel, not per user: users elsewhere see the panel's clock
  (named in forms and in the default format). A per-user zone would need a
  profile setting and is left out.
- A browser without the zone's data (none known) falls back to the old
  behavior: `setTimeZone` ignores a name `Intl` refuses.
- `DynResource::counted` gains a parameter and `CellKind` a variant; only
  code implementing or matching them is affected (the engine implements
  `DynResource`).
- New dependency `jiff` 1.0.3 (2026-11) with its embedded time zone database
  (`tzdb-bundle-always`: no lookup of the system's files, the same rules on
  every host).

## Review (PR #12, 2026-12-16)

- Repeater rows (JSON and relationship) keep, per row, the instants given to
  them (stored, or set by a reaction) that their text cannot give back
  (`~instants` in the row's form value: the second run of a repeated hour,
  fractions of a second), and send them while the text equals the one shown
  (other text is read as written: the first run). Row inputs may not start
  with `~` (checked at boot). This replaces a module-wide map by zone and
  text, which mixed up two rows showing the same hour.
- Without a zone, browser-local text is built in its own year (building it
  in 2000 first moved times that fell in that year's change of the clocks).
  Years are read with their era (year 0 is 1 BC).
- Dashboard comparisons subtract calendar days on the zone's clock
  (`PanelZone::days_before`), not 24-hour periods.
- Exports write an instant in UTC when its offset has seconds (local mean
  times: `+07:06:30` would be rounded and move the instant), its local
  year leaves 0–9999, or it is past the years the zone database reads (the
  last hours of 9999). A leap second SQLite gives back keeps the offset.
- `jiff` replaces `chrono-tz`, which the PR used: `chrono-tz` is unmaintained
  (RUSTSEC-2026-0555, refused by the `security` job), and its rules stopped
  recurring changes in 2099 while browsers go on. `PanelZone` is public
  (`rustcms_admin::PanelZone`, given to `DynResource::counted`), so no time
  zone crate is part of the API. Names are read from the embedded database
  only (`TimeZoneDatabase::bundled`: an application enabling `jiff`'s
  defaults would otherwise make the host's files win), and `Etc/Unknown`
  (no rules, unknown to browsers) is refused at boot.
- Known limits, documented: a day whose midnight falls inside a change of
  the clocks that began the evening before (Toronto, 1919: 23:30 to 00:30)
  starts as late as the change is long (01:00), as other skipped times, the
  same in the browser; SQLite rows written as text with
  another offset compare as text in lists (unchanged from before); a
  top-level field's value in a reaction's snapshot, or set by a reaction, is
  read from its text (the first run of a repeated hour); an instant of year
  0 shown in a zone west of UTC has no text the input can hold.
