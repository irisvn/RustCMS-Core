import { afterEach, describe, expect, it } from "vitest";
import { instantToWall, setTimeZone, timeZone, todayIn, wallToInstant, zoneName } from "@/lib/zone";
import { fromText, toText } from "@/lib/wire";
import { dateOf, dayStart, nextDay } from "@/renderers/table";
import { formatDateTime, formatWireDate, setLocale } from "@/i18n";
import { readConfig } from "@/lib/config";
import type { InputSchema } from "@/api/types";
import { defaultValues } from "@/schema/form";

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
    // The second 01:30 of a night the clocks go back reads back as itself while untouched.
    setTimeZone("America/New_York");
    expect(toText("instant", "2026-11-01T06:30:00Z")).toBe("2026-11-01T01:30");
    expect(fromText("instant", "2026-11-01T01:30")).toBe("2026-11-01T06:30:00Z");
    expect(toText("instant", "2026-11-01T05:30:00Z")).toBe("2026-11-01T01:30");
    expect(fromText("instant", "2026-11-01T01:30")).toBe("2026-11-01T05:30:00Z");
    // Local date-times have no zone.
    expect(fromText("local_datetime", "2026-12-13T09:00")).toBe("2026-12-13T09:00:00");
  });

  it("remembers instants of the record a form shows only", () => {
    setTimeZone("America/New_York");
    const input = { name: "at", label: "At", type: "date_time_picker", valueType: "instant", nullable: true, disabled: false, rules: [], columnSpan: 1 } as unknown as InputSchema;
    // Record A, shown in the second run of 01:30, then record B's form.
    expect(defaultValues([input], { at: "2026-11-01T06:30:00Z" })).toEqual({ at: "2026-11-01T01:30" });
    defaultValues([input], { at: null });
    // Typed in B: the first run, as documented.
    expect(fromText("instant", "2026-11-01T01:30")).toBe("2026-11-01T05:30:00Z");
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
