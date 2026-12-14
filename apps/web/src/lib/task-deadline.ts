import type { CoreText } from "./core-dictionary";

// Mirrors apps/api/src/task-deadline.ts; the server stays authoritative for deadlineAt.
export const dueSoonMs = 10 * 60000;
export const defaultCompletionTime = "17:00";
export const completionTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
const timeZone = "Asia/Ho_Chi_Minh";

export type ScheduleKind = "INCOMPLETE" | "SAME_DAY" | "MULTI_DAY" | "INVALID";
export type DeadlineState = "NONE" | "ON_TRACK" | "DUE_SOON" | "OVERDUE";

/** Kind of schedule from two YYYY-MM-DD values in the scheduling timezone. */
export function scheduleKind(start: string, due: string): ScheduleKind {
  if (!start || !due) return "INCOMPLETE";
  if (due < start) return "INVALID";
  return due === start ? "SAME_DAY" : "MULTI_DAY";
}

export function deadlineState(
  deadlineAt: string | null | undefined,
  completedAt: string | null | undefined,
  now: number,
): DeadlineState {
  if (!deadlineAt || completedAt) return "NONE";
  const left = Date.parse(deadlineAt) - now;
  return left <= 0 ? "OVERDUE" : left <= dueSoonMs ? "DUE_SOON" : "ON_TRACK";
}

/** Next instant after `now` where any deadline changes state, or null. */
export function nextDeadlineBoundary(
  deadlines: readonly (string | null | undefined)[],
  now: number,
) {
  let next: number | null = null;
  for (const value of deadlines) {
    if (!value) continue;
    const deadline = Date.parse(value);
    for (const boundary of [deadline - dueSoonMs, deadline])
      if (boundary > now && (next === null || boundary < next)) next = boundary;
  }
  return next;
}

function parts(value: string, locale: "vi" | "en") {
  const date = new Date(value);
  return {
    time: new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date),
    medium: new Intl.DateTimeFormat(locale, {
      timeZone,
      dateStyle: "medium",
    }).format(date),
    numeric: new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(date),
  };
}

/** "16 thg 12, 2026 · 17:30" */
export function formatDeadline(value: string, locale: "vi" | "en") {
  const { medium, time } = parts(value, locale);
  return `${medium} · ${time}`;
}

/** "17:30, 16/12/2026" */
export function formatDeadlineDetail(value: string) {
  const { numeric, time } = parts(value, "en");
  return `${time}, ${numeric}`;
}

export function formatDuration(ms: number, t: CoreText) {
  const minutes = Math.max(0, Math.ceil(ms / 60000));
  if (minutes < 60) return t.minutesValue.replace("{n}", String(minutes));
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return t.hoursMinutesValue
      .replace("{h}", String(hours))
      .replace("{m}", String(minutes % 60));
  return t.daysHoursValue
    .replace("{d}", String(Math.floor(hours / 24)))
    .replace("{h}", String(hours % 24));
}
