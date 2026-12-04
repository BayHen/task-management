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
  canDelete: boolean;
};
export type PageResult<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
export type PersonalTaskView =
  | "all"
  | "today"
  | "upcoming"
  | "overdue"
  | "unscheduled"
  | "completed";
export type PersonalTaskSettings = {
  view: PersonalTaskView;
  groupBy: "none" | "project" | "priority" | "status";
  search: string;
  status: string | null;
  priority: string | null;
  dueAfter: string | null;
  dueBefore: string | null;
  overdue: boolean;
  rootOnly: boolean;
  effortMin: number | null;
  effortMax: number | null;
  sort: string;
  direction: "asc" | "desc";
  columnOrder: string[];
  hiddenColumns: string[];
  columnWidths: Record<string, number>;
};
export type SavedTaskView = {
  id: string;
  name: string;
  settings: PersonalTaskSettings;
};
export type PersonalViews = {
  views: SavedTaskView[];
  preference: { settings: PersonalTaskSettings; activeViewId: string | null };
};
export const defaultPersonalTaskSettings: PersonalTaskSettings = {
  view: "all",
  groupBy: "none",
  search: "",
  status: null,
  priority: null,
  dueAfter: null,
  dueBefore: null,
  overdue: false,
  rootOnly: false,
  effortMin: null,
  effortMax: null,
  sort: "position",
  direction: "asc",
  columnOrder: [
    "title",
    "workflow",
    "priority",
    "assignees",
    "dueAt",
    "estimatedMinutes",
  ],
  hiddenColumns: [],
  columnWidths: {},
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
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(new Date(value));
}
export function dateValue(value: FormDataEntryValue | null, end = false) {
  if (!value) return null;
  return new Date(
    String(value) + (end ? "T23:59:59.999+07:00" : "T00:00:00+07:00"),
  ).toISOString();
}
export function displayDate(value: string | null, locale: string) {
  return value
    ? new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeZone: "Asia/Ho_Chi_Minh",
      }).format(new Date(value))
    : "—";
}
export type TaskSummary = {
  parentId: string | null;
  parent: { id: string; title: string; status: string } | null;
  estimatedMinutes: number | null;
  workflowStatusId: string;
  workflowStatus: WorkflowStatus;
  labels: { labelId: string; label: TaskLabel }[];
  checklistProgress: number;
  checklistTotal: number;
  checklistCompleted: number;
  subtaskProgress: number;
  subtaskTotal: number;
  commentCount: number;
  attachmentCount: number;
  subtaskCompleted: number;
  progress: number;
  blockedBy: string[];
  dependencyIds: string[];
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
export type Task = TaskSummary & {
  checklists: TaskChecklist[];
  predecessors: { predecessorId: string; predecessor: RelatedTask }[];
  successors: { successorId: string; successor: RelatedTask }[];
};

export const taskStatuses = [
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "BLOCKED",
  "DONE",
];
export const taskTransitions: Record<string, string[]> = {
  TODO: ["IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE"],
  IN_PROGRESS: ["TODO", "IN_REVIEW", "BLOCKED", "DONE"],
  IN_REVIEW: ["TODO", "IN_PROGRESS", "BLOCKED", "DONE"],
  BLOCKED: ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"],
  DONE: ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"],
};

export type WorkflowStatus = {
  id: string;
  name: string;
  color: string;
  category: string;
  position: number;
  version: number;
  isDefault: boolean;
};
export type TaskLabel = {
  id: string;
  name: string;
  color: string;
  version: number;
};
export type TaskChecklist = {
  id: string;
  name: string;
  position: number;
  items: {
    id: string;
    text: string;
    completedAt: string | null;
    position: number;
  }[];
};
export type RelatedTask = {
  id: string;
  title: string;
  status: string;
  startAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
};
export type TaskConfiguration = {
  statuses: WorkflowStatus[];
  labels: TaskLabel[];
  canManage: boolean;
};
export function workflowName(
  status: WorkflowStatus,
  text: Record<string, string>,
) {
  return status.isDefault && status.name === status.category
    ? (text[status.category] ?? status.name)
    : status.name;
}
