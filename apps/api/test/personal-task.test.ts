import { describe, expect, it } from "vitest";
import { personalTaskCondition } from "../src/personal-task";

describe("Vietnam personal task date buckets", () => {
  it("uses Vietnam midnight even when UTC is on the previous day", () => {
    const now = new Date("2026-12-02T18:00:00.000Z");
    const end = new Date("2026-12-03T17:00:00.000Z");
    expect(personalTaskCondition("today", now)).toEqual({
      completedAt: null,
      OR: [
        {
          deadlineAt: null,
          dueAt: { gte: new Date("2026-12-02T17:00:00.000Z"), lt: end },
        },
        // A timed deadline crossing midnight stays visible until it passes.
        { deadlineAt: { gt: now, lt: end } },
      ],
    });
    expect(personalTaskCondition("upcoming", now)).toEqual({
      completedAt: null,
      OR: [
        { deadlineAt: null, dueAt: { gte: end } },
        { deadlineAt: { gte: end } },
      ],
    });
    // Date-only tasks keep the Vietnam-midnight rule; timed deadlines expire at the exact time.
    expect(personalTaskCondition("overdue", now)).toEqual({
      completedAt: null,
      OR: [
        { deadlineAt: { lte: now } },
        {
          deadlineAt: null,
          dueAt: { lt: new Date("2026-12-02T17:00:00.000Z") },
        },
      ],
    });
    expect(personalTaskCondition("unscheduled", now)).toEqual({
      completedAt: null,
      dueAt: null,
    });
  });
});
