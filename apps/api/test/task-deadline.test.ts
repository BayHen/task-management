import { describe, expect, it } from "vitest";
import { taskCreate, taskUpdate } from "../src/domain-input";
import {
  DeadlineFields,
  deadlineMode,
  deadlineState,
  effectiveDeadline,
  overdueWhere,
  schedulingDay,
  validateDeadline,
} from "../src/task-deadline";

const day = (value: string, end = false) =>
  new Date(`${value}T${end ? "23:59:59.999" : "00:00:00"}+07:00`);
const task = (fields: Partial<DeadlineFields>): DeadlineFields => ({
  startAt: day("2026-12-14"),
  dueAt: day("2026-12-14", true),
  estimatedMinutes: null,
  completionTime: null,
  createdAt: new Date("2026-12-14T08:00:00+07:00"),
  ...fields,
});

describe("task deadline resolver", () => {
  it("uses the Asia/Ho_Chi_Minh calendar day", () => {
    expect(schedulingDay(new Date("2026-12-13T16:59:59.999Z"))).toBe(
      "2026-12-13",
    );
    expect(schedulingDay(new Date("2026-12-13T17:00:00Z"))).toBe("2026-12-14");
  });

  it("same-day tasks count the estimate from the persisted creation time", () => {
    const same = task({ estimatedMinutes: 60 });
    expect(deadlineMode(same)).toBe("ESTIMATED_DURATION");
    expect(effectiveDeadline(same)?.toISOString()).toBe(
      "2026-12-14T02:00:00.000Z",
    );
    // A larger estimate still counts from createdAt, never from the edit time.
    expect(
      effectiveDeadline({ ...same, estimatedMinutes: 90 })?.toISOString(),
    ).toBe("2026-12-14T02:30:00.000Z");
  });

  it("creation-based deadlines may cross midnight", () => {
    const late = task({
      estimatedMinutes: 120,
      createdAt: new Date("2026-12-14T23:30:00+07:00"),
    });
    expect(effectiveDeadline(late)?.toISOString()).toBe(
      "2026-12-14T18:30:00.000Z",
    );
  });

  it("multi-day tasks use the due date and 24-hour completion time", () => {
    const multi = task({
      dueAt: day("2026-12-16", true),
      completionTime: "17:30",
      estimatedMinutes: 600,
      createdAt: new Date("2020-01-01T00:00:00Z"),
    });
    expect(deadlineMode(multi)).toBe("FIXED_COMPLETION_TIME");
    // The estimate and creation time are inactive for multi-day tasks.
    expect(effectiveDeadline(multi)?.toISOString()).toBe(
      "2026-12-16T10:30:00.000Z",
    );
    expect(
      effectiveDeadline({ ...multi, completionTime: "00:00" })?.toISOString(),
    ).toBe("2026-12-15T17:00:00.000Z");
    expect(
      effectiveDeadline({ ...multi, completionTime: "23:59" })?.toISOString(),
    ).toBe("2026-12-16T16:59:00.000Z");
  });

  it("keeps date-only behavior when a mode input or date is missing", () => {
    expect(deadlineMode(task({}))).toBe("DATE_ONLY");
    expect(deadlineMode(task({ dueAt: day("2026-12-16", true) }))).toBe(
      "DATE_ONLY",
    );
    expect(deadlineMode(task({ startAt: null, estimatedMinutes: 30 }))).toBe(
      "DATE_ONLY",
    );
    expect(deadlineMode(task({ dueAt: null, completionTime: "17:00" }))).toBe(
      "NONE",
    );
    // Same-day ignores a stored completion time.
    expect(effectiveDeadline(task({ completionTime: "17:00" }))).toBeNull();
    expect(
      effectiveDeadline(
        task({ startAt: day("2026-12-16"), dueAt: day("2026-12-14", true) }),
      ),
    ).toBeNull();
  });

  it("rejects a zero estimate for same-day tasks only", () => {
    expect(() =>
      validateDeadline(task({ estimatedMinutes: 0 }), { estimatedMinutes: 0 }),
    ).toThrow();
    expect(() =>
      validateDeadline(
        task({ dueAt: day("2026-12-16", true), estimatedMinutes: 0 }),
        { estimatedMinutes: 0 },
      ),
    ).not.toThrow();
  });

  it("derives warning states at the 10-minute and expiry boundaries", () => {
    const deadline = new Date("2026-12-16T10:30:00Z");
    const at = (iso: string) => deadlineState(deadline, null, new Date(iso));
    expect(at("2026-12-16T10:19:59.999Z")).toBe("ON_TRACK");
    expect(at("2026-12-16T10:20:00Z")).toBe("DUE_SOON");
    expect(at("2026-12-16T10:29:59.999Z")).toBe("DUE_SOON");
    expect(at("2026-12-16T10:30:00Z")).toBe("OVERDUE");
    expect(deadlineState(deadline, new Date(), new Date())).toBe("NONE");
    expect(deadlineState(null, null, new Date())).toBe("NONE");
  });

  it("validates 24-hour completion times in task input", () => {
    const base = { title: "Task" };
    for (const value of ["00:00", "09:05", "23:59"])
      expect(
        taskCreate.safeParse({ ...base, completionTime: value }).success,
      ).toBe(true);
    for (const value of ["24:00", "7:30", "12:60", "5 PM", "12:30:00", ""])
      expect(
        taskCreate.safeParse({ ...base, completionTime: value }).success,
      ).toBe(false);
    expect(
      taskUpdate.safeParse({ completionTime: null, version: 1 }).success,
    ).toBe(true);
  });

  it("overdue policy prefers the time-specific deadline", () => {
    const now = new Date("2026-12-16T10:30:00Z");
    expect(overdueWhere(now)).toEqual({
      completedAt: null,
      OR: [
        { deadlineAt: { lte: now } },
        { deadlineAt: null, dueAt: { lt: now } },
      ],
    });
  });
});
