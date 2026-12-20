import { afterEach, expect, it, vi } from "vitest";
import { dateInput, dateValue, displayDate, workflowName } from "./core-types";
afterEach(() => vi.unstubAllEnvs());
it.each([
  ["Asia/Ho_Chi_Minh", "2027-01-02T16:59:59.999Z"],
  ["America/New_York", "2027-01-02T16:59:59.999Z"],
])(
  "keeps a civil deadline on the selected Vietnam day in %s",
  (timezone, expected) => {
    vi.stubEnv("TZ", timezone);
    const end = dateValue("2027-01-02", true);
    expect(end).toBe(expected);
    expect(dateInput(end)).toBe("2027-01-02");
    expect(displayDate(end, "en-US")).toBe("Jan 2, 2027");
    const start = new Date(dateValue("2027-01-02")!);
    expect(start.toISOString()).toBe("2027-01-01T17:00:00.000Z");
  },
);

it("localizes default workflow names while preserving custom names", () => {
  const status = {
    id: "synthetic",
    name: "TODO",
    category: "TODO",
    isDefault: true,
    color: "#64748b",
    position: 0,
    version: 1,
  };
  expect(workflowName(status, { TODO: "Cần làm" })).toBe("Cần làm");
  expect(
    workflowName({ ...status, name: "Backlog" }, { TODO: "Cần làm" }),
  ).toBe("Backlog");
  expect(
    workflowName({ ...status, isDefault: false }, { TODO: "Cần làm" }),
  ).toBe("TODO");
});

it.each(["UTC", "America/New_York", "Asia/Ho_Chi_Minh"])(
  "formats invitation expiry in the selected language and Vietnam timezone when the browser is in %s",
  (timezone) => {
    vi.stubEnv("TZ", timezone);
    const expiry = "2026-12-22T18:30:00.000Z";
    expect(displayDate(expiry, "vi")).toBe("23 thg 12, 2026");
    expect(displayDate(expiry, "en")).toBe("Dec 23, 2026");
  },
);
