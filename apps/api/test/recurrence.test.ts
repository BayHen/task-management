import { describe, expect, it } from "vitest";
import { localDate, nextRecurrenceDate } from "../src/recurrence.service";

describe("recurrence date boundaries", () => {
  it("keeps the anchor day across short months and leap years", () => {
    expect(nextRecurrenceDate("2026-01-31", "MONTHLY", 1, 31)).toBe(
      "2026-02-28",
    );
    expect(nextRecurrenceDate("2026-02-28", "MONTHLY", 1, 31)).toBe(
      "2026-03-31",
    );
    expect(nextRecurrenceDate("2028-01-31", "MONTHLY", 1, 31)).toBe(
      "2028-02-29",
    );
    expect(nextRecurrenceDate("2028-02-29", "MONTHLY", 12, 29)).toBe(
      "2029-02-28",
    );
  });
  it("uses the local date at the Vietnam midnight boundary", () => {
    const now = new Date("2026-12-02T17:30:00.000Z");
    expect(localDate(now, "UTC")).toBe("2026-12-02");
    expect(localDate(now, "Asia/Ho_Chi_Minh")).toBe("2026-12-03");
  });
  it("supports custom day and week intervals", () => {
    expect(nextRecurrenceDate("2026-12-03", "DAILY", 3, 3)).toBe("2026-12-06");
    expect(nextRecurrenceDate("2026-12-03", "WEEKLY", 2, 3)).toBe("2026-12-17");
  });
});
