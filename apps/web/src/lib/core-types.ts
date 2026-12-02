export type ProjectMember = {
  userId: string;
  membership: {
    role: string;
    user: { id: string; name: string; email: string };
  };
};
export type Milestone = {
  id: string;
  name: string;
  description: string;
  dueAt: string | null;
  completedAt: string | null;
  version: number;
};
export type Project = {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  ownerId: string;
  status: string;
  priority: string;
  visibility: string;
  startAt: string | null;
  dueAt: string | null;
  archivedAt: string | null;
  version: number;
  progress: number;
  taskCount: number;
  completedCount: number;
  members: ProjectMember[];
  milestones: Milestone[];
  canManage: boolean;
  canTransfer: boolean;
};
export type PageResult<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
export type WorkspaceMember = {
  userId: string;
  role: string;
  user: { id: string; name: string; email: string };
};
export const priorities = ["LOW", "MEDIUM", "HIGH", "URGENT"];
export const projectStatuses = [
  "PLANNED",
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
  "CANCELLED",
];
export const projectTransitions: Record<string, string[]> = {
  PLANNED: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["ON_HOLD", "COMPLETED", "CANCELLED"],
  ON_HOLD: ["ACTIVE", "CANCELLED"],
  COMPLETED: ["ACTIVE"],
  CANCELLED: ["PLANNED"],
};
export function dateInput(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function dateValue(value: FormDataEntryValue | null, end = false) {
  if (!value) return null;
  const [year, month, day] = String(value).split("-").map(Number);
  return new Date(
    year!,
    month! - 1,
    day!,
    end ? 23 : 0,
    end ? 59 : 0,
    end ? 59 : 0,
    end ? 999 : 0,
  ).toISOString();
}
export function displayDate(value: string | null, locale: string) {
  return value
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
        new Date(value),
      )
    : "—";
}
export type Task = {
  id: string;
  workspaceId: string;
  projectId: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  startAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
  deletedAt: string | null;
  createdById: string | null;
  version: number;
  position: number;
  overdue: boolean;
  canEdit: boolean;
  canManage: boolean;
  project: { id: string; name: string; archivedAt: string | null };
  assignees: {
    userId: string;
    member: { membership: { user: { id: string; name: string } } };
  }[];
};
export const taskStatuses = [
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "BLOCKED",
  "DONE",
];
export const taskTransitions: Record<string, string[]> = {
  TODO: ["IN_PROGRESS", "BLOCKED"],
  IN_PROGRESS: ["TODO", "IN_REVIEW", "BLOCKED"],
  IN_REVIEW: ["IN_PROGRESS", "DONE"],
  BLOCKED: ["TODO", "IN_PROGRESS"],
  DONE: ["IN_PROGRESS"],
};
