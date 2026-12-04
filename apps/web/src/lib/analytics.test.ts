import { describe, expect, it } from "vitest";
import { analyticsText, reportingRange } from "./analytics";

describe("reporting presets", () => {
  it("keeps Vietnamese and English reporting labels in parity", () => {
    expect(Object.keys(analyticsText.vi).sort()).toEqual(
      Object.keys(analyticsText.en).sort(),
    );
  });
  it("uses Vietnam today and Monday-based calendar weeks", () => {
    const now = new Date("2026-12-02T17:00:00Z");
    expect(reportingRange("today", now)).toEqual({
      from: "2026-12-03",
      to: "2026-12-03",
    });
    expect(reportingRange("week", now)).toEqual({
      from: "2026-11-30",
      to: "2026-12-06",
    });
  });
  it("handles month boundaries, leap years and Sunday", () => {
    expect(reportingRange("month", new Date("2024-02-14T00:00:00Z"))).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(reportingRange("week", new Date("2026-12-06T00:00:00Z"))).toEqual({
      from: "2026-11-30",
      to: "2026-12-06",
    });
  });
});
