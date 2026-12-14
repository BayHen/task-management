import { describe, expect, it } from "vitest";
import { coreDictionary } from "./core-dictionary";
import {
  deadlineState,
  formatDeadline,
  formatDeadlineDetail,
  formatDuration,
  nextDeadlineBoundary,
  scheduleKind,
} from "./task-deadline";

describe("task deadline helpers", () => {
  it("switches inputs by schedule kind", () => {
    expect(scheduleKind("2026-12-14", "2026-12-14")).toBe("SAME_DAY");
    expect(scheduleKind("2026-12-14", "2026-12-16")).toBe("MULTI_DAY");
    expect(scheduleKind("", "2026-12-16")).toBe("INCOMPLETE");
    expect(scheduleKind("2026-12-14", "")).toBe("INCOMPLETE");
    expect(scheduleKind("2026-12-16", "2026-12-14")).toBe("INVALID");
  });

  it("uses the 10-minute warning and exact expiry", () => {
    const deadline = "2026-12-16T10:30:00.000Z";
    const at = (iso: string) => deadlineState(deadline, null, Date.parse(iso));
    expect(at("2026-12-16T10:19:59Z")).toBe("ON_TRACK");
    expect(at("2026-12-16T10:20:00Z")).toBe("DUE_SOON");
    expect(at("2026-12-16T10:30:00Z")).toBe("OVERDUE");
    expect(deadlineState(deadline, "2026-12-16T09:00:00Z", Date.now())).toBe(
      "NONE",
    );
  });

  it("schedules the next shared boundary", () => {
    const deadlines = ["2026-12-16T10:30:00Z", null, "2026-12-16T12:00:00Z"];
    expect(
      nextDeadlineBoundary(deadlines, Date.parse("2026-12-16T10:00:00Z")),
    ).toBe(Date.parse("2026-12-16T10:20:00Z"));
    expect(
      nextDeadlineBoundary(deadlines, Date.parse("2026-12-16T10:20:00Z")),
    ).toBe(Date.parse("2026-12-16T10:30:00Z"));
    expect(
      nextDeadlineBoundary(deadlines, Date.parse("2026-12-16T13:00:00Z")),
    ).toBeNull();
  });

  it("formats deadlines in Asia/Ho_Chi_Minh with a 24-hour clock", () => {
    expect(formatDeadline("2026-12-16T10:30:00Z", "vi")).toBe(
      "16 thg 12, 2026 · 17:30",
    );
    expect(formatDeadlineDetail("2026-12-14T09:00:00Z")).toBe(
      "16:00, 14/12/2026",
    );
    expect(formatDeadlineDetail("2026-12-14T17:00:00Z")).toBe(
      "00:00, 15/12/2026",
    );
    expect(formatDeadline("2026-12-16T13:45:00Z", "en")).not.toMatch(/AM|PM/);
  });

  it("formats remaining time", () => {
    const vi = coreDictionary.vi;
    expect(formatDuration(8 * 60000, vi)).toBe("8 phút");
    expect(formatDuration(7.5 * 60000, vi)).toBe("8 phút");
    expect(formatDuration(125 * 60000, coreDictionary.en)).toBe("2 h 5 min");
    expect(formatDuration(26 * 3600000, vi)).toBe("1 ngày 2 giờ");
  });
});
