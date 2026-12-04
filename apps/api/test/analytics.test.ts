import { describe, expect, it } from "vitest";
import {
  analyticsQuery,
  percentage,
  vietnamDayStart,
} from "../src/analytics-input";

describe("reporting definitions", () => {
  it("uses Vietnam midnight at the UTC day boundary", () => {
    expect(
      vietnamDayStart(new Date("2026-12-02T17:00:00Z")).toISOString(),
    ).toBe("2026-12-02T17:00:00.000Z");
    expect(
      vietnamDayStart(new Date("2026-12-02T16:59:59Z")).toISOString(),
    ).toBe("2026-12-01T17:00:00.000Z");
  });
  it("handles empty totals and rounds percentages", () => {
    expect(percentage(0, 0)).toBe(0);
    expect(percentage(1, 3)).toBe(33.33);
  });
  it("accepts only allowlisted filters and bounded valid calendar dates", () => {
    for (const query of [
      { from: "2026-02-30", to: "2026-03-01" },
      { from: "2026-12-01" },
      { from: "2026-12-02", to: "2026-12-01" },
      { from: "2024-01-01", to: "2026-12-01" },
      { sql: "SELECT 1" },
      { priority: "critical" },
    ]) {
      expect(analyticsQuery.safeParse(query).success).toBe(false);
    }
    expect(
      analyticsQuery.parse({ from: "2026-12-01", to: "2026-12-03" }).archived,
    ).toBe("exclude");
  });
});
