import { z } from "zod";
export const notificationCategories = z.strictObject({
  assignment: z.boolean().default(true),
  status: z.boolean().default(true),
  mentions: z.boolean().default(true),
  comments: z.boolean().default(true),
  reminders: z.boolean().default(true),
  projects: z.boolean().default(true),
});
export function notificationEnabled(kind: string, value: unknown) {
  const p = notificationCategories.parse(value ?? {});
  const category =
    kind === "TASK_ASSIGNED" || kind === "TASK_REASSIGNED"
      ? "assignment"
      : kind === "TASK_STATUS_CHANGED"
        ? "status"
        : kind === "USER_MENTIONED"
          ? "mentions"
          : kind === "COMMENT_RECEIVED"
            ? "comments"
            : kind === "TASK_OVERDUE" || kind === "DEADLINE_APPROACHING"
              ? "reminders"
              : kind.startsWith("PROJECT_")
                ? "projects"
                : null;
  return category ? p[category] : true;
}
