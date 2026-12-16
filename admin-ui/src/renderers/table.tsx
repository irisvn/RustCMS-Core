// Table cells and filters from the table schema.
import { Check, ImageOff, X } from "lucide-react";
import { useState } from "react";
import { usePanelConfig } from "@/api/context";
import { isMediaId, mediaUrl } from "@/lib/rich-text";
import { useMediaViewer } from "./media";
import { type ColumnSchema, type DateRangeSchema, type Envelope, type FilterSchema, type JsonValue, NONE_OPTION } from "@/api/types";
import { Badge, badgeColor } from "@/components/ui/badge";
import { Input, NativeSelect } from "@/components/ui/input";
import { colorOf, display, isDateKind, optionLabel } from "@/lib/wire";
import { formatWireDate, hasDateFormat, t, useT } from "@/i18n";
import { instantToWall, todayIn, wallToInstant } from "@/lib/zone";
import { addDays, resolveRange } from "@/lib/date-range";
import { Button } from "@/components/ui/button";
import { RelationSelect } from "./relation-select";
import { ScriptView } from "@/components/custom";

export const KNOWN_COLUMNS = new Set(["text", "badge", "boolean", "date", "image"]);

/** Classes of a column's header and cells: hidden below its breakpoint (static classes, CSS only). */
const HIDE_BELOW: Record<string, string> = { sm: "hidden sm:table-cell", md: "hidden md:table-cell", lg: "hidden lg:table-cell" };

export function columnClass(column: Pick<ColumnSchema, "hideBelow">): string {
  return (column.hideBelow && HIDE_BELOW[column.hideBelow]) ?? "";
}

export const KNOWN_FILTERS = new Set(["select", "ternary", "date_range"]);

/** The number a count column shows: the items of a JSON list, or the server's count of a relation. */
function countOf(column: ColumnSchema, record: Envelope): number | undefined {
  if (column.counts) return record.counts?.[column.counts];
  const value = record.data[column.name];
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return value === null ? 0 : undefined;
}

/**
 * A cell of a list. `stale`: a row of the previous query, kept on screen while
 * the next loads (not actionable: its images open no viewer).
 */
export function Cell({ column, record, stale = false }: { column: ColumnSchema; record: Envelope; stale?: boolean }) {
  useT();
  if (column.count || column.counts) {
    const count = countOf(column, record);
    return <span className="tabular-nums">{count === undefined ? "" : count.toLocaleString()}</span>;
  }
  const value = record.data[column.name] as JsonValue | undefined;
  // A registered cell draws the value; its column type is the fallback.
  if (column.cell) {
    return (
      <ScriptView kind="cell" name={column.cell} data={value ?? null} record={record.data} props={column.props}
        place={{ kind: "cell", resource: "", field: column.name }}
        fallback={<DefaultCell column={column} record={record} value={value} stale={stale} />} />
    );
  }
  return <DefaultCell column={column} record={record} value={value} stale={stale} />;
}

/** A value of a cell: its option's label, else the value itself. */
const shown = (column: ColumnSchema, value: JsonValue) => optionLabel(column.options, value) ?? display(column.valueType, value);

function DefaultCell({ column, record, value, stale }: { column: ColumnSchema; record: Envelope; value: JsonValue | undefined; stale: boolean }) {
  if (column.relationship) {
    const label = record.labels?.[column.name];
    return <span>{label ?? (value === null || value === undefined ? "" : `#${String(value)}`)}</span>;
  }
  switch (column.type) {
    case "badge": {
      if (value === null || value === undefined) return null;
      // The colors `BadgeColumn::color` documents; anything else (newer) is gray.
      const badge = (item: JsonValue, key?: number) => (
        <Badge key={key} color={badgeColor(colorOf(column.colors, item))}>{shown(column, item)}</Badge>
      );
      // A list (a checkbox list's values): one badge each.
      return Array.isArray(value) ? <span className="flex flex-wrap gap-1">{value.map((item, i) => badge(item, i))}</span> : badge(value);
    }
    case "boolean":
      if (value === null || value === undefined) return null;
      return value ? (
        <Check className="size-4 text-foreground" aria-label={t("value.yes")} />
      ) : (
        <X className="size-4 text-muted-foreground" aria-label={t("value.no")} />
      );
    case "date":
      return <span className="whitespace-nowrap"><DateValue column={column} value={value} /></span>;
    case "image":
      return <ImageCell column={column} value={value} stale={stale} />;
    default:
      // "text" and unknown (newer) column types; a list with labels as its labels.
      if (value === null || value === undefined) return <span className="line-clamp-2" />;
      // A date with a pattern (the column's or the panel's), as a date column shows it.
      if (typeof value === "string" && isDateKind(column.valueType) && hasDateFormat(column.valueType, column.format)) {
        return <span className="line-clamp-2"><DateValue column={column} value={value} /></span>;
      }
      if (Array.isArray(value) && column.options?.length) {
        return <span className="line-clamp-2">{value.map((item) => shown(column, item)).join(", ")}</span>;
      }
      return <span className="line-clamp-2">{Array.isArray(value) ? display(column.valueType, value) : shown(column, value)}</span>;
  }
}

/**
 * A date or time: with the column's pattern, else the panel's; without any,
 * instants in the user's language, local date-times as `yyyy-MM-dd HH:mm` and
 * dates as written.
 */
function DateValue({ column, value }: { column: ColumnSchema; value: unknown }) {
  if (typeof value !== "string") return null;
  const kind = column.valueType;
  let text: string;
  if (hasDateFormat(kind, column.format)) text = formatWireDate(kind, value, column.format) ?? value;
  else if (kind === "instant") text = display(kind, value);
  else if (kind === "local_datetime") text = value.replace("T", " ").slice(0, 16);
  else text = value;
  return <time dateTime={value}>{text}</time>;
}

/**
 * Images of a media field (vocabulary 29): the first `limit` of a list, then
 * `+n`. A file that does not load (not an image, not visible to the user,
 * deleted) is a gray box, with no other request. Clicking an image opens the
 * viewer over the cell's images.
 */
function ImageCell({ column, value, stale }: { column: ColumnSchema; value: JsonValue | undefined; stale: boolean }) {
  const t = useT();
  const { apiPath } = usePanelConfig();
  // Only media ids make a file URL (a malformed stored value is no path of its own).
  const ids = (Array.isArray(value) ? value : value ? [value] : []).filter((id): id is string => isMediaId(id));
  const shown = ids.slice(0, Array.isArray(value) ? Math.max(1, column.limit ?? 3) : 1);
  // The viewer goes through the images shown (those behind `+n` are not
  // loaded, so a file among them that is not an image would be a broken
  // slide), unless the field's upload has `preview(false)`.
  const viewer = useMediaViewer(shown, {}, column.preview !== false && !stale);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  if (shown.length === 0) return null;
  const size = { width: column.size ?? 40, height: column.size ?? 40 };
  return (
    <span className="flex items-center gap-1">
      {shown.map((id, i) =>
        failed.has(id) ? (
          <span key={`${id}-${i}`} role="img" aria-label={t("media.unavailable")} style={size}
            className="inline-flex shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <ImageOff className="size-4" aria-hidden="true" />
          </span>
        ) : (
          !viewer.open ? (
            <img key={`${id}-${i}`} src={mediaUrl(apiPath, id)} alt="" loading="lazy" decoding="async" style={size}
              className="shrink-0 rounded-md border border-border object-cover"
              onError={() => setFailed((all) => new Set(all).add(id))} />
          ) : (
          <button key={`${id}-${i}`} type="button" aria-label={t("viewer.open", { name: t("viewer.image") })}
            className="shrink-0 cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={(e) => {
              // The image, not the row.
              e.stopPropagation();
              viewer.open?.(id);
            }}>
            <img src={mediaUrl(apiPath, id)} alt="" loading="lazy" decoding="async" style={size}
              className="rounded-md border border-border object-cover"
              onError={() => {
                setFailed((all) => new Set(all).add(id));
                viewer.notImage(id);
              }} />
          </button>
          )
        ),
      )}
      {ids.length > shown.length && <span className="text-xs text-muted-foreground">{t("table.moreImages", { n: String(ids.length - shown.length) })}</span>}
      {viewer.viewer}
    </span>
  );
}

/** Query-string parameters of a filter, as `filter[field][op]` → value. */
export type FilterParams = Record<string, string>;

const param = (field: string, op: string) => `filter[${field}][${op}]`;

/** Query value of an option (strings raw, numbers as digits). */
const optionParam = (value: JsonValue) => (typeof value === "string" ? value : JSON.stringify(value));

const timed = (kind: string) => kind === "instant" || kind === "local_datetime";

/** The query parameters a filter's control writes and reads (`filter[field][op]`). */
export function filterKeys(filter: FilterSchema): string[] {
  const until = timed(filter.valueType) ? "lt" : "lte";
  const ops = filter.type === "select" ? ["in"] : filter.type === "ternary" ? ["eq"] : filter.type === "date_range" ? ["gte", until] : [];
  return ops.map((op) => param(filter.name, op));
}

/** The calendar day after `date` (YYYY-MM-DD). */
function nextDay(date: string): string {
  return addDays(date, 1);
}

/**
 * Start of `date` in the column's wire kind (instants in the panel's time
 * zone, else the browser's). "Until" a day is sent as `lt` the start of the
 * next day, so the whole day is included at any timestamp precision.
 */
function dayStart(kind: string, date: string): string {
  if (kind === "instant") return wallToInstant(`${date}T00:00:00`)?.toISOString() ?? "";
  if (kind === "local_datetime") return `${date}T00:00:00`;
  return date;
}

function dateOf(kind: string, bound: string | undefined, exclusiveEnd = false): string {
  if (!bound) return "";
  let date = bound.slice(0, 10);
  if (kind === "instant") {
    const d = new Date(bound);
    if (Number.isNaN(d.getTime())) return "";
    date = instantToWall(d).slice(0, 10);
  }
  if (!exclusiveEnd) return date;
  return addDays(date, -1);
}

export { dayStart, nextDay, dateOf };

/** Query parameters of a date range filter set to `range` (both bounds written, empty ones cleared). */
export function rangeParams(filter: FilterSchema, range: DateRangeSchema, today: string = todayIn()): FilterParams {
  const { from, until } = resolveRange(range, today);
  const exclusive = timed(filter.valueType);
  return {
    [param(filter.name, "gte")]: from ? dayStart(filter.valueType, from) : "",
    [param(filter.name, exclusive ? "lt" : "lte")]: !until ? "" : exclusive ? dayStart(filter.valueType, nextDay(until)) : until,
  };
}

/** Query parameters of the filters' defaults (vocabulary 29); empty when none declares one. */
export function defaultParams(filters: FilterSchema[], today: string = todayIn()): FilterParams {
  const params: FilterParams = {};
  for (const filter of filters) {
    const value = filter.default;
    if (!value) continue;
    if (filter.type === "select" && value.in?.length) params[param(filter.name, "in")] = value.in.join(",");
    else if (filter.type === "ternary" && typeof value.eq === "boolean") params[param(filter.name, "eq")] = String(value.eq);
    else if (filter.type === "date_range" && value.range) {
      for (const [key, bound] of Object.entries(rangeParams(filter, value.range, today))) if (bound) params[key] = bound;
    }
  }
  return params;
}

/** Text of a quick range button: the application's label, else the panel's name of the range. */
function presetLabel(t: ReturnType<typeof useT>, range: DateRangeSchema): string {
  if (range.label) return range.label;
  switch (range.relative) {
    case "today":
      return t("filter.preset.today");
    case "this_week":
      return t("filter.preset.thisWeek");
    case "this_month":
      return t("filter.preset.thisMonth");
    case "this_year":
      return t("filter.preset.thisYear");
    case "last_days":
      return t("filter.preset.lastDays", { count: range.days ?? 1, n: String(range.days ?? 1) });
    default:
      return t("filter.preset.range", {
        from: range.from ? (formatWireDate("date", range.from) ?? range.from) : "…",
        until: range.until ? (formatWireDate("date", range.until) ?? range.until) : "…",
      });
  }
}

export function FilterControl({
  slug,
  filter,
  params,
  onChange,
}: {
  slug: string;
  filter: FilterSchema;
  params: FilterParams;
  onChange: (changes: FilterParams) => void;
}) {
  const t = useT();
  const id = `filter-${filter.name}`;
  switch (filter.type) {
    case "ternary": {
      const key = param(filter.name, "eq");
      return (
        <label className="flex flex-col gap-1 text-xs font-medium">
          {filter.label}
          <NativeSelect id={id} value={params[key] ?? ""} onChange={(e) => onChange({ [key]: e.target.value })}>
            <option value="">{t("filter.any")}</option>
            <option value="true">{t("value.yes")}</option>
            <option value="false">{t("value.no")}</option>
          </NativeSelect>
        </label>
      );
    }
    case "select": {
      const key = param(filter.name, "in");
      const current = params[key] ?? "";
      if (filter.relationship) {
        return (
          <div className="flex flex-col gap-1 text-xs font-medium">
            <label htmlFor={id}>{filter.label}</label>
            <div className="w-full sm:w-48">
              <RelationSelect
                id={id}
                slug={slug}
                field={filter.name}
                value={current === "" ? "" : JSON.stringify(current)}
                onChange={(v) => onChange({ [key]: v === "" ? "" : optionParam(JSON.parse(v) as JsonValue) })}
              />
            </div>
          </div>
        );
      }
      return (
        <label className="flex flex-col gap-1 text-xs font-medium">
          {filter.label}
          <NativeSelect id={id} value={current} onChange={(e) => onChange({ [key]: e.target.value })}>
            <option value="">{t("filter.any")}</option>
            {(filter.options ?? []).map((o) => (
              <option key={optionParam(o.value)} value={optionParam(o.value)}>
                {o.label}
              </option>
            ))}
            {/* Records without a value (vocabulary 23). */}
            {filter.none !== undefined && <option value={NONE_OPTION}>{filter.none}</option>}
          </NativeSelect>
        </label>
      );
    }
    case "date_range": {
      const from = param(filter.name, "gte");
      // Timed columns: until = before the next day starts; dates: up to and including.
      const exclusive = timed(filter.valueType);
      const until = param(filter.name, exclusive ? "lt" : "lte");
      return (
        <fieldset className="flex min-w-0 w-full flex-col gap-1 text-xs font-medium sm:w-80">
          <legend>{filter.label}</legend>
          <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <Input
              type="date"
              aria-label={t("filter.from", { filter: filter.label })}
              value={dateOf(filter.valueType, params[from])}
              onChange={(e) => onChange({ [from]: e.target.value ? dayStart(filter.valueType, e.target.value) : "" })}
            />
            <Input
              type="date"
              aria-label={t("filter.until", { filter: filter.label })}
              value={dateOf(filter.valueType, params[until], exclusive)}
              onChange={(e) => {
                const date = e.target.value;
                const bound = !date ? "" : exclusive ? dayStart(filter.valueType, nextDay(date)) : date;
                onChange({ [until]: bound });
              }}
            />
          </div>
          {(filter.presets ?? []).length > 0 && (
            <div className="flex flex-wrap gap-1 pt-1">
              {filter.presets!.map((range, i) => (
                <Button key={i} type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => onChange(rangeParams(filter, range))}>
                  {presetLabel(t, range)}
                </Button>
              ))}
            </div>
          )}
        </fieldset>
      );
    }
    default:
      return null;
  }
}
