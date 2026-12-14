// Wire format (docs/core/admin-protocol.md, ADR 0003). Values stay in wire form
// inside forms: i64 and decimal are strings and never pass through `Number`.

import { formatDateTime, t } from "@/i18n";
import type { JsonValue } from "@/api/types";
import { instantToWall, timeZone, wallToInstant } from "./zone";

export type WireKind =
  | "string"
  | "i32"
  | "i64"
  | "f64"
  | "bool"
  | "decimal"
  | "uuid"
  | "date"
  | "local_datetime"
  | "instant"
  | "json";

/** Whether values of `kind` are dates or times (shown in the user's language). */
export const isDateKind = (kind: string | undefined): kind is "date" | "local_datetime" | "instant" => kind === "date" || kind === "local_datetime" || kind === "instant";

/** Whether two wire values are the same (options and colors are sent in canonical wire form). */
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The label of the option holding `value`, if any. */
export function optionLabel(options: readonly { value: JsonValue; label: string }[] | undefined, value: unknown): string | undefined {
  return options?.find((o) => sameValue(o.value, value))?.label;
}

/** The badge color given to `value`, if any. */
export function colorOf(colors: readonly { value: JsonValue; color: string }[] | undefined, value: unknown): string | undefined {
  return colors?.find((c) => sameValue(c.value, value))?.color;
}

const I64 = /^-?\d{1,19}$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?$/;

export const isNumericString = (kind: WireKind) => kind === "i64" || kind === "decimal";

/**
 * What a native number input holds when the browser cannot read what was
 * typed (`1e`, `1.5.`, `abc`): its value is then "", which would clear the
 * field. This text is no number of any kind, so the form reports it.
 */
export const UNREADABLE_NUMBER = "NaN";

/** Checks a non-empty text entry for `kind`; returns an error message or null. */
export function checkText(kind: WireKind, text: string): string | null {
  switch (kind) {
    case "i32":
      return /^-?\d+$/.test(text) && Number(text) >= -(2 ** 31) && Number(text) <= 2 ** 31 - 1 ? null : t("issue.integer");
    case "i64":
      return I64.test(text) ? null : t("issue.integer");
    case "f64":
      return text.trim() !== "" && Number.isFinite(Number(text)) ? null : t("issue.number");
    case "decimal":
      return DECIMAL.test(text) ? null : t("wire.decimal");
    case "date":
      return DATE.test(text) ? null : t("issue.date");
    case "local_datetime":
      return LOCAL_DATETIME.test(text) ? null : t("wire.datetime");
    default:
      return null;
  }
}

/**
 * Converts what an input holds (text) to the wire value. Empty text is `null`.
 * Numbers that JavaScript cannot hold exactly (i64, decimal) stay strings.
 */
export function fromText(kind: WireKind, text: string): unknown {
  if (text === "") return null;
  switch (kind) {
    case "i32":
    case "f64":
      return Number(text);
    case "instant":
      return localInputToInstant(text);
    case "local_datetime":
      // <input type="datetime-local"> omits seconds.
      return /T\d{2}:\d{2}$/.test(text) ? `${text}:00` : text;
    default:
      return text;
  }
}

/** Converts a wire value to the text an input shows. */
export function toText(kind: WireKind, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (kind === "instant" && typeof value === "string") return instantToLocalInput(value);
  // `datetime-local` (step 1) takes seconds, not fractions.
  if (kind === "local_datetime" && typeof value === "string") return value.slice(0, 19);
  return String(value);
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Instants whose text reads back as another instant (the second run of a
 * repeated hour, fractions of a second), by zone and text: those of the
 * record a form shows, forgotten when a form loads another record
 * ([`forgetShownInstants`]), so text typed elsewhere is read as written.
 */
const repeated = new Map<string, Date>();

/** Forgets the instants remembered for the forms shown before (a form loads a record). */
export function forgetShownInstants() {
  repeated.clear();
}

function remember(key: string, instant: Date) {
  if (repeated.size >= 64) repeated.delete(repeated.keys().next().value!);
  repeated.set(key, instant);
}

/**
 * RFC 3339 instant → `YYYY-MM-DDTHH:MM` for `datetime-local` inputs, in the
 * panel's zone (ADR 0049), else **in UTC**: the browser's local time would
 * differ between users, and the input says which zone it is in. Seconds are
 * kept when present.
 */
export function instantToLocalInput(instant: string): string {
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return "";
  const zone = timeZone();
  if (zone) {
    const wall = instantToWall(d, zone);
    const text = wall.endsWith(":00") ? wall.slice(0, 16) : wall;
    // The second run of an hour the clocks repeat: its text reads back as the
    // first run, so it is remembered and sent back unchanged while untouched.
    const key = `${zone} ${text}`;
    if (wallToInstant(text, zone)?.getTime() !== d.getTime()) remember(key, d);
    else repeated.delete(key);
    return text;
  }
  const seconds = d.getUTCSeconds() ? `:${pad(d.getUTCSeconds())}` : "";
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds}`;
}

/**
 * `datetime-local` text → RFC 3339, read in the panel's zone (a time the clocks
 * skip moves forward, one they repeat is its first occurrence), else as UTC.
 */
export function localInputToInstant(text: string): string | null {
  const zone = timeZone();
  const d = zone
    ? (repeated.get(`${zone} ${text}`) ?? wallToInstant(text, zone))
    : new Date(/T\d{2}:\d{2}$/.test(text) ? `${text}:00Z` : `${text}Z`);
  return !d || Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.000Z$/, "Z");
}

/** Human display of a wire value in tables and read-only views. */
export function display(kind: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (kind === "instant" && typeof value === "string") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? value : formatDateTime(d);
  }
  if (kind === "bool") return value ? t("value.yes") : t("value.no");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
