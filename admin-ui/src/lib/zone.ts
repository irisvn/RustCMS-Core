// The panel's time zone (`AdminProvider::timezone`, ADR 0049): instants are
// shown, entered and filtered in it. Without one, the panel keeps its old
// behavior (shown in the browser's zone, entered in UTC).

let panelZone: string | undefined;

/** Whether `zone` is a time zone this browser knows. */
function known(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Sets the panel's zone (from its configuration); one the browser does not know is ignored. */
export function setTimeZone(zone: string | undefined) {
  panelZone = zone && known(zone) ? zone : undefined;
}

/** The panel's zone, if it has one. */
export function timeZone(): string | undefined {
  return panelZone;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallFormatter(zone: string): Intl.DateTimeFormat {
  let found = formatters.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, era: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23",
    });
    formatters.set(zone, found);
  }
  return found;
}

const DAY = 86_400_000;

/** The clock of `zone` at `ms` as if it were UTC (milliseconds). */
function wallMs(ms: number, zone: string): number {
  const parts = wallFormatter(zone).formatToParts(new Date(ms));
  const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  // Years of an era: 1 BC is year 0.
  const bc = parts.find((p) => p.type === "era")?.value === "BC";
  const wall = new Date(Date.UTC(2000, n("month") - 1, n("day"), n("hour") % 24, n("minute"), n("second")));
  wall.setUTCFullYear(bc ? 1 - n("year") : n("year"));
  return wall.getTime() + (ms % 1000 + 1000) % 1000;
}

/** The offset of `zone` at `ms`, in milliseconds. */
function offsetAt(ms: number, zone: string): number {
  return wallMs(ms, zone) - ms;
}

const WALL = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * The instant at the clock time `wall` (`YYYY-MM-DD[THH:MM[:SS]]`) in `zone`
 * (the browser's when absent). A time skipped by a change of the clocks moves
 * forward by the change; a time that happens twice is its first occurrence.
 */
export function wallToInstant(wall: string, zone: string | undefined = panelZone): Date | null {
  const m = WALL.exec(wall);
  if (!m) return null;
  const parts = m.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number, number, number];
  const [y, mo, d, h, mi, s] = parts;
  // The clock time as if it were UTC; text that is not a real time (24:30, 31 February) is refused.
  const asUtc = new Date(Date.UTC(2000, mo - 1, d, h, mi, s));
  asUtc.setUTCFullYear(y);
  const read = [asUtc.getUTCFullYear(), asUtc.getUTCMonth() + 1, asUtc.getUTCDate(), asUtc.getUTCHours(), asUtc.getUTCMinutes(), asUtc.getUTCSeconds()];
  if (Number.isNaN(asUtc.getTime()) || read.some((n, i) => n !== parts[i])) return null;
  if (!zone) {
    // Built in one step, in its own year (a day built in another year, or a
    // time set on another day, could fall in a change of the clocks there).
    // `Date` reads years 0-99 as 1900-1999: those are built 400 years later
    // (the calendar repeats, and no zone changed its clocks then) and moved back.
    if (y >= 100) return new Date(y, mo - 1, d, h, mi, s);
    const local = new Date(y + 400, mo - 1, d, h, mi, s);
    local.setFullYear(local.getFullYear() - 400);
    return local;
  }
  const target = asUtc.getTime();
  // The offsets around it: a time has at most these two.
  const before = offsetAt(target - DAY, zone);
  const after = offsetAt(target + DAY, zone);
  const valid = [before, after].map((offset) => target - offset).filter((ms) => wallMs(ms, zone) === target);
  if (valid.length > 0) return new Date(Math.min(...valid));
  // Skipped: the offset before the change carries it past the gap.
  return new Date(target - before);
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** `date` as the clock of `zone` shows it (`YYYY-MM-DDTHH:MM:SS`), the browser's when absent. */
export function instantToWall(date: Date, zone: string | undefined = panelZone): string {
  if (!zone) {
    return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }
  // From the parts: `toISOString` writes years past 9999 as `+010000`.
  const wall = new Date(wallMs(date.getTime(), zone));
  return `${pad(wall.getUTCFullYear(), 4)}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}T${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}:${pad(wall.getUTCSeconds())}`;
}

/** Today's date (`YYYY-MM-DD`) in `zone`, the browser's when absent. */
export function todayIn(zone: string | undefined = panelZone, now: Date = new Date()): string {
  return instantToWall(now, zone).slice(0, 10);
}

/** The short name of `zone` at `date` (`GMT+7`, `EST`), for labels. */
export function zoneName(zone: string, date: Date = new Date(), locale = "en-US"): string {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" })
      .formatToParts(date).find((p) => p.type === "timeZoneName")?.value ?? zone;
  } catch {
    return zone;
  }
}
