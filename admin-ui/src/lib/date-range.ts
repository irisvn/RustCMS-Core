/**
 * Ranges of days of date range filters (vocabulary 29): relative ones are
 * worked out from today in the panel's time zone (else the browser's);
 * weeks start on Monday. A week, month or year is the whole period (later
 * days included); `last_days` ends today. Days are `YYYY-MM-DD`, both bounds included.
 */
import type { DateRangeSchema } from "@/api/types";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** The calendar day `days` after `date` (YYYY-MM-DD), in UTC (years 0–99 as they are). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(0);
  day.setUTCFullYear(y!, m! - 1, d! + days);
  return `${pad(day.getUTCFullYear(), 4)}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
}

/** Monday of the week of `date`. */
function monday(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(0);
  day.setUTCFullYear(y!, m! - 1, d!);
  // getUTCDay: Sunday 0 … Saturday 6; Monday-based offset.
  return addDays(date, -((day.getUTCDay() + 6) % 7));
}

/** The days `range` covers when `today` is the given day. */
export function resolveRange(range: DateRangeSchema, today: string): { from?: string; until?: string } {
  switch (range.relative) {
    case "today":
      return { from: today, until: today };
    case "this_week": {
      const from = monday(today);
      return { from, until: addDays(from, 6) };
    }
    case "this_month": {
      const from = `${today.slice(0, 7)}-01`;
      // The day before the first of next month.
      const [y, m] = from.split("-").map(Number);
      const next = m === 12 ? `${pad(y! + 1, 4)}-01-01` : `${today.slice(0, 4)}-${pad(m! + 1)}-01`;
      return { from, until: addDays(next, -1) };
    }
    case "this_year":
      return { from: `${today.slice(0, 4)}-01-01`, until: `${today.slice(0, 4)}-12-31` };
    case "last_days":
      return { from: addDays(today, -(Math.max(1, range.days ?? 1) - 1)), until: today };
    case undefined:
      return { from: range.from, until: range.until };
    default:
      // A range this client does not know: nothing.
      return {};
  }
}
