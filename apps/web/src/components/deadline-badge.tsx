import { AlertTriangle, Clock } from "lucide-react";
import type { CoreText } from "@/lib/core-dictionary";
import { deadlineState, formatDeadline } from "@/lib/task-deadline";

/** Due-soon / overdue warning for time-specific deadlines; nothing while on track. */
export function DeadlineBadge({
  deadlineAt,
  completedAt,
  now,
  t,
  locale,
}: {
  deadlineAt: string | null;
  completedAt: string | null;
  now: number;
  t: CoreText;
  locale: "vi" | "en";
}) {
  const state = deadlineState(deadlineAt, completedAt, now);
  if (!deadlineAt || (state !== "DUE_SOON" && state !== "OVERDUE")) return null;
  const overdue = state === "OVERDUE";
  const label = overdue ? t.overdue : t.dueSoon;
  const exact = `${t.effectiveDeadline}: ${formatDeadline(deadlineAt, locale)}`;
  const Icon = overdue ? AlertTriangle : Clock;
  return (
    <span
      className="deadline-badge"
      data-state={overdue ? "overdue" : "due-soon"}
      title={exact}
    >
      <Icon size={12} aria-hidden />
      {label}
      <span className="sr-only">. {exact}</span>
    </span>
  );
}
