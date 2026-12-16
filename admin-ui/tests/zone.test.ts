import { afterEach, describe, expect, it } from "vitest";
import { instantToWall, setTimeZone, timeZone, todayIn, wallToInstant, zoneName } from "@/lib/zone";
import { fromText, toText } from "@/lib/wire";
import { dateOf, dayStart, nextDay } from "@/renderers/table";
import { formatDateTime, formatWireDate, setLocale } from "@/i18n";
import { readConfig } from "@/lib/config";
import type { InputSchema } from "@/api/types";
import { STORED_INSTANTS, keepInstant, parseRows, repeaterFormValue, rowOf, rowValue, wireRows } from "@/schema/repeater";
import { type RelationRow, rowWire } from "@/schema/relation-rows";
import type { RepeaterSchema } from "@/api/types";

const iso = (d: Date | null) => d?.toISOString();

afterEach(() => setTimeZone(undefined));

describe("panel time zone", () => {
  it("reads and writes the clock of a zone", () => {
    expect(iso(wallToInstant("2026-12-13T09:00", "Asia/Ho_Chi_Minh"))).toBe("2026-12-13T02:00:00.000Z");
    expect(iso(wallToInstant("2026-12-13", "Asia/Ho_Chi_Minh"))).toBe("2026-12-12T17:00:00.000Z");
    expect(instantToWall(new Date("2026-12-12T17:30:05Z"), "Asia/Ho_Chi_Minh")).toBe("2026-12-13T00:30:05");
    expect(instantToWall(new Date("0099-03-01T00:00:00Z"), "UTC")).toBe("0099-03-01T00:00:00");
    expect(wallToInstant("13/12/2026", "Asia/Ho_Chi_Minh")).toBeNull();
    // Not a real time: refused, never rolled over.
    expect(wallToInstant("2026-02-10T24:30", "Asia/Ho_Chi_Minh")).toBeNull();
    expect(wallToInstant("2026-02-30", "Asia/Ho_Chi_Minh")).toBeNull();
    expect(wallToInstant("2026-02-10T10:60")).toBeNull();
  });

  it("moves a skipped time forward and takes the first of a repeated one", () => {
    // New York: clocks go 02:00 → 03:00 on 2026-03-08, 02:00 → 01:00 on 2026-11-01.
    expect(iso(wallToInstant("2026-03-08T02:30", "America/New_York"))).toBe("2026-03-08T07:30:00.000Z");
    expect(instantToWall(new Date("2026-03-08T07:30:00Z"), "America/New_York")).toBe("2026-03-08T03:30:00");
    expect(iso(wallToInstant("2026-11-01T01:30", "America/New_York"))).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(wallToInstant("2026-11-01T00:00", "America/New_York"))).toBe("2026-11-01T04:00:00.000Z");
    // Berlin midnight in summer and winter.
    expect(iso(wallToInstant("2026-07-01", "Europe/Berlin"))).toBe("2026-06-30T22:00:00.000Z");
    expect(iso(wallToInstant("2026-01-01", "Europe/Berlin"))).toBe("2025-12-31T23:00:00.000Z");
  });

  it("knows today and names the zone", () => {
    const late = new Date("2026-12-12T23:30:00Z");
    expect(todayIn("Asia/Ho_Chi_Minh", late)).toBe("2026-12-13");
    expect(todayIn("UTC", late)).toBe("2026-12-12");
    expect(zoneName("Asia/Ho_Chi_Minh", late)).toBe("GMT+7");
    // The zone's name at the time shown, not today's.
    expect(zoneName("America/New_York", new Date("2026-07-04T14:00:00Z"))).toBe("EDT");
    expect(zoneName("America/New_York", new Date("2026-12-04T14:00:00Z"))).toBe("EST");
  });

  it("ignores a zone the browser does not know", () => {
    setTimeZone("Mars/Olympus");
    expect(timeZone()).toBeUndefined();
    setTimeZone("Asia/Ho_Chi_Minh");
    expect(timeZone()).toBe("Asia/Ho_Chi_Minh");
  });

  it("reads the zone from the configuration", () => {
    const doc = (content: object) => {
      const d = document.implementation.createHTMLDocument();
      const meta = d.createElement("meta");
      meta.name = "rustcms-admin";
      meta.content = JSON.stringify(content);
      d.head.append(meta);
      return d;
    };
    expect(readConfig(doc({ timeZone: "Asia/Ho_Chi_Minh" })).timeZone).toBe("Asia/Ho_Chi_Minh");
    expect(readConfig(doc({ timeZone: "<script>" })).timeZone).toBeUndefined();
    expect(readConfig(doc({})).timeZone).toBeUndefined();
  });

  it("enters instants in the zone, else in UTC", () => {
    expect(toText("instant", "2026-12-13T02:00:00Z")).toBe("2026-12-13T02:00");
    expect(fromText("instant", "2026-12-13T09:00")).toBe("2026-12-13T09:00:00Z");
    setTimeZone("Asia/Ho_Chi_Minh");
    expect(toText("instant", "2026-12-13T02:00:00Z")).toBe("2026-12-13T09:00");
    expect(toText("instant", "2026-12-13T02:00:07Z")).toBe("2026-12-13T09:00:07");
    expect(fromText("instant", "2026-12-13T09:00")).toBe("2026-12-13T02:00:00Z");
    expect(fromText("instant", "2026-12-13T09:00:07")).toBe("2026-12-13T02:00:07Z");
    // Typed text in the hour the clocks repeat is its first run.
    setTimeZone("America/New_York");
    expect(toText("instant", "2026-11-01T06:30:00Z")).toBe("2026-11-01T01:30");
    expect(fromText("instant", "2026-11-01T01:30")).toBe("2026-11-01T05:30:00Z");
    // Local date-times have no zone.
    expect(fromText("local_datetime", "2026-12-13T09:00")).toBe("2026-12-13T09:00:00");
  });

  it("sends untouched instants of repeater rows back as stored", () => {
    setTimeZone("America/New_York");
    const at = { name: "at", label: "At", type: "date_time_picker", valueType: "instant", nullable: true, disabled: false, rules: [], columnSpan: 1 };
    const note = { ...at, name: "note", type: "text_input", valueType: "string" };
    const input = {
      name: "rows", label: "Rows", type: "repeater", valueType: "json", nullable: true, disabled: false, rules: [], columnSpan: 1,
      repeater: { components: [at, note] },
    } as unknown as InputSchema;
    // Both runs of 01:30, and a fraction of a second the input does not show.
    const stored = [
      { at: "2026-11-01T05:30:00Z" },
      { at: "2026-11-01T06:30:00Z" },
      { at: "2026-12-13T02:00:00.123456Z" },
    ];
    const form = repeaterFormValue(input, stored) as string;
    const rows = parseRows(form)!;
    expect(rows.map((r) => r.at)).toEqual(["2026-11-01T01:30", "2026-11-01T01:30", "2026-12-12T21:00"]);
    // Another cell edited: the instants go back unchanged, in any order of rows.
    rows[0]!.note = "edited";
    expect(wireRows(input, JSON.stringify(rows))).toEqual([{ at: "2026-11-01T05:30:00Z", note: "edited" }, ...stored.slice(1)]);
    expect(wireRows(input, JSON.stringify([...rows].reverse()))).toEqual([...stored.slice(1)].reverse().concat({ at: "2026-11-01T05:30:00Z", note: "edited" } as never));
    // Text typed again is read as written: the first run.
    rows[1]!.at = "2026-11-01T01:45";
    rows[1]!.at = "2026-11-01T01:30";
    expect((wireRows(input, JSON.stringify(rows)) as { at: string }[])[1]!.at).toBe("2026-11-01T06:30:00Z");
    rows[1]!.at = "2026-11-01T01:31";
    expect((wireRows(input, JSON.stringify(rows)) as { at: string }[])[1]!.at).toBe("2026-11-01T05:31:00Z");
    // A new row keeps nothing.
    expect(rowOf(input.repeater!, {})).not.toHaveProperty(STORED_INSTANTS);
  });

  it("keeps given instants in relationship rows and reaction patches", () => {
    setTimeZone("America/New_York");
    const at = { name: "at", label: "At", type: "date_time_picker", valueType: "instant", nullable: true, disabled: false, rules: [], columnSpan: 1 } as unknown as InputSchema;
    const repeater = { components: [at] } as unknown as RepeaterSchema;
    // A child row, or a row a reaction adds: the second run of 01:30.
    const row = rowOf(repeater, { at: "2026-11-01T06:30:00Z" });
    expect(row.at).toBe("2026-11-01T01:30");
    expect(rowWire(repeater, { key: "1", values: row, changed: [] } as RelationRow)).toEqual({ at: "2026-11-01T06:30:00Z" });
    // A reaction sets another one: kept the same way; one that reads back drops the entry.
    row.at = "2026-11-01T01:45";
    keepInstant(row, at, "2026-11-01T06:45:00Z");
    expect(rowValue(at, row, row.at)).toBe("2026-11-01T06:45:00Z");
    row.at = "2026-11-02T09:00";
    keepInstant(row, at, "2026-11-02T14:00:00Z");
    expect(row).not.toHaveProperty(STORED_INSTANTS);
  });

  it("reads browser-local text on days the clocks changed in other years", () => {
    // Without a zone, the browser's: 8 October was a skipped midnight in Sao Paulo in 2000, not in 2026.
    const tz = process.env.TZ;
    process.env.TZ = "America/Sao_Paulo";
    try {
      expect(iso(wallToInstant("2026-10-08T00:00", undefined))).toBe(new Date(2026, 9, 8, 0, 0).toISOString());
      expect(iso(wallToInstant("2026-10-08T00:00", undefined))).toBe("2026-10-08T03:00:00.000Z");
      expect(iso(wallToInstant("0050-03-01T00:00", undefined))?.startsWith("0050-03-01")).toBe(true);
      // A midnight whose day started with a change of the clocks the evening before (Azores, 1916).
      process.env.TZ = "Atlantic/Azores";
      expect(iso(wallToInstant("1916-06-17T00:00", undefined))).toBe(new Date(1916, 5, 17, 0, 0).toISOString());
    } finally {
      process.env.TZ = tz;
    }
  });

  it("knows year 0 and before", () => {
    expect(instantToWall(new Date("0000-06-15T12:00:00Z"), "UTC")).toBe("0000-06-15T12:00:00");
    expect(iso(wallToInstant("0000-01-01T00:00", "UTC"))).toBe("0000-01-01T00:00:00.000Z");
  });

  it("writes years past 9999 as digits", () => {
    expect(instantToWall(new Date("+010000-01-01T00:00:00Z"), "Asia/Ho_Chi_Minh")).toBe("10000-01-01T07:00:00");
  });

  it("filters whole days of the zone", () => {
    setTimeZone("Asia/Ho_Chi_Minh");
    expect(dayStart("instant", "2026-12-13")).toBe("2026-12-12T17:00:00.000Z");
    expect(dayStart("local_datetime", "2026-12-13")).toBe("2026-12-13T00:00:00");
    expect(dateOf("instant", "2026-12-12T17:00:00.000Z")).toBe("2026-12-13");
    expect(dateOf("instant", "2026-12-13T17:00:00.000Z", true)).toBe("2026-12-13");
    // Calendar days in any year, across months and leap days.
    expect(nextDay("2026-02-28")).toBe("2026-03-01");
    expect(nextDay("2028-02-28")).toBe("2028-02-29");
    expect(nextDay("0099-12-31")).toBe("0100-01-01");
    expect(dateOf("date", "0099-03-01", true)).toBe("0099-02-28");
  });

  it("shows instants in the zone", () => {
    setLocale("en");
    setTimeZone("Asia/Ho_Chi_Minh");
    expect(formatWireDate("instant", "2026-12-13T02:00:00Z")).toContain("9:00:00");
    expect(formatWireDate("instant", "2026-12-13T02:00:00Z")).toContain("GMT+7");
    expect(formatWireDate("instant", "2026-12-13T02:00:00Z", "dd/MM/yyyy HH:mm z")).toBe("13/12/2026 09:00 GMT+7");
    expect(formatDateTime(new Date("2026-12-12T17:30:00Z"))).toContain("Dec 13, 2026");
    // Dates and local date-times stay as written.
    expect(formatWireDate("local_datetime", "2026-12-13T09:00:00", "dd/MM/yyyy HH:mm")).toBe("13/12/2026 09:00");
    expect(formatWireDate("date", "2026-12-13", "dd/MM/yyyy")).toBe("13/12/2026");
  });
});
