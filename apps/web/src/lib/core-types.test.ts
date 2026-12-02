import { afterEach, expect, it, vi } from "vitest";
import { dateInput, dateValue, displayDate } from "./core-types";
afterEach(() => vi.unstubAllEnvs());
it.each([
  ["Asia/Ho_Chi_Minh", "2027-01-02T16:59:59.999Z"],
  ["America/New_York", "2027-01-03T04:59:59.999Z"],
])(
  "keeps a civil deadline on the selected local day in %s",
  (timezone, expected) => {
    vi.stubEnv("TZ", timezone);
    const end = dateValue("2027-01-02", true);
    expect(end).toBe(expected);
    expect(dateInput(end)).toBe("2027-01-02");
    expect(displayDate(end, "en-US")).toBe("Jan 2, 2027");
    const start = new Date(dateValue("2027-01-02")!);
    expect(start.getHours()).toBe(0);
    expect(start.getDate()).toBe(2);
  },
);
