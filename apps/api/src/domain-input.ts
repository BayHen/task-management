import { BadRequestException } from "@nestjs/common";
import { z } from "zod";
export function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BadRequestException("Invalid input");
  return parsed.data;
}
export const uuid = z.uuid();
export const name = z.string().trim().min(1).max(120);
export const description = z.string().trim().max(5000);
export const email = z
  .email()
  .max(254)
  .transform((v) => v.toLowerCase());
export const assignableRole = z.enum(["MANAGER", "MEMBER", "VIEWER"]);
export const workspaceInput = z
  .object({ name, description: description.default("") })
  .strict();

export const version = z.number().int().positive().max(2147483647);
export const date = z.iso
  .datetime({ offset: true })
  .transform((v) => new Date(v))
  .nullable();
export const priority = z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]);
export const projectStatus = z.enum([
  "PLANNED",
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
  "CANCELLED",
]);
export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(120).default(""),
});
export function dates(startAt: Date | null, dueAt: Date | null) {
  if (startAt && dueAt && startAt > dueAt)
    throw new BadRequestException("Invalid date range");
}
export const projectCreate = z
  .object({
    name,
    description: description.default(""),
    ownerId: uuid.optional(),
    status: projectStatus.default("PLANNED"),
    priority: priority.default("MEDIUM"),
    visibility: z.enum(["WORKSPACE", "PRIVATE"]).default("WORKSPACE"),
    startAt: date.default(null),
    dueAt: date.default(null),
  })
  .strict();
export const projectUpdate = z
  .object({
    name: name.optional(),
    description: description.optional(),
    status: projectStatus.optional(),
    priority: priority.optional(),
    visibility: z.enum(["WORKSPACE", "PRIVATE"]).optional(),
    startAt: date.optional(),
    dueAt: date.optional(),
    version,
  })
  .strict();
export const projectQuery = pageQuery
  .extend({
    status: projectStatus.optional(),
    priority: priority.optional(),
    archived: z.enum(["true", "false", "all"]).default("false"),
  })
  .strict();
export const milestoneCreate = z
  .object({
    name,
    description: description.default(""),
    dueAt: date.default(null),
    completed: z.boolean().default(false),
  })
  .strict();
export const milestoneUpdate = z
  .object({
    name: name.optional(),
    description: description.optional(),
    dueAt: date.optional(),
    completed: z.boolean().optional(),
    version,
  })
  .strict();
export const projectTransitions: Record<string, readonly string[]> = {
  PLANNED: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["ON_HOLD", "COMPLETED", "CANCELLED"],
  ON_HOLD: ["ACTIVE", "CANCELLED"],
  COMPLETED: ["ACTIVE"],
  CANCELLED: ["PLANNED"],
};
export function transition(
  matrix: Record<string, readonly string[]>,
  from: string,
  to: string,
) {
  if (from !== to && !matrix[from]?.includes(to))
    throw new BadRequestException("Invalid status transition");
}

export const taskStatus = z.enum([
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "BLOCKED",
  "DONE",
]);
export const assigneeIds = z
  .array(uuid)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, "Duplicate assignees");
export const estimatedMinutes = z
  .number()
  .int()
  .min(0)
  .max(10000000)
  .nullable();
export const taskCreate = z
  .object({
    title: name,
    description: description.default(""),
    priority: priority.default("MEDIUM"),
    startAt: date.default(null),
    dueAt: date.default(null),
    assigneeIds: assigneeIds.default([]),
    parentId: uuid.nullable().default(null),
    workflowStatusId: uuid.optional(),
    estimatedMinutes: estimatedMinutes.default(null),
  })
  .strict();
export const taskUpdate = z
  .object({
    estimatedMinutes: estimatedMinutes.optional(),
    title: name.optional(),
    description: description.optional(),
    priority: priority.optional(),
    startAt: date.optional(),
    dueAt: date.optional(),
    version,
  })
  .strict();
export const taskBulkUpdate = z
  .object({
    rows: z
      .array(z.object({ id: uuid, version }).strict())
      .min(1)
      .max(20)
      .refine(
        (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
      ),
    priority: priority.optional(),
    assigneeIds: assigneeIds.optional(),
  })
  .strict()
  .refine(
    (data) => data.priority !== undefined || data.assigneeIds !== undefined,
  );
export const taskQuery = pageQuery
  .extend({
    view: z
      .enum(["all", "today", "upcoming", "overdue", "completed", "unscheduled"])
      .optional(),
    workflowStatusId: uuid.optional(),
    labelId: uuid.optional(),
    parentId: z.union([uuid, z.literal("root")]).optional(),
    effortMin: z.coerce.number().int().min(0).max(10000000).optional(),
    effortMax: z.coerce.number().int().min(0).max(10000000).optional(),
    sort: z
      .enum([
        "position",
        "title",
        "dueAt",
        "priority",
        "estimatedMinutes",
        "createdAt",
        "updatedAt",
        "workflow",
      ])
      .default("position"),
    direction: z.enum(["asc", "desc"]).default("asc"),
    status: taskStatus.optional(),
    priority: priority.optional(),
    assigneeId: uuid.optional(),
    overdue: z.enum(["true", "false"]).optional(),
    unscheduled: z.enum(["true", "false"]).optional(),
    calendarFrom: date.optional(),
    calendarTo: date.optional(),
    dueBefore: date.optional(),
    dueAfter: date.optional(),
    deleted: z.enum(["true", "false"]).default("false"),
  })
  .strict();

const taskColumn = z.enum([
  "title",
  "workflow",
  "priority",
  "assignees",
  "dueAt",
  "estimatedMinutes",
]);
export const personalTaskSettings = z
  .object({
    view: z.enum([
      "all",
      "today",
      "upcoming",
      "overdue",
      "completed",
      "unscheduled",
    ]),
    groupBy: z.enum(["none", "project", "priority", "status"]),
    search: z.string().trim().max(120),
    status: taskStatus.nullable(),
    priority: priority.nullable(),
    dueAfter: z.iso.date().nullable(),
    dueBefore: z.iso.date().nullable(),
    overdue: z.boolean().default(false),
    rootOnly: z.boolean().default(false),
    effortMin: z.number().int().min(0).max(10000000).nullable().default(null),
    effortMax: z.number().int().min(0).max(10000000).nullable().default(null),
    sort: taskQuery.shape.sort,
    direction: taskQuery.shape.direction,
    columnOrder: z
      .array(taskColumn)
      .length(6)
      .refine((keys) => keys[0] === "title" && new Set(keys).size === 6),
    hiddenColumns: z
      .array(taskColumn)
      .max(5)
      .refine(
        (keys) => !keys.includes("title") && new Set(keys).size === keys.length,
      ),
    columnWidths: z
      .object({
        title: z.number().int().min(90).max(600).optional(),
        workflow: z.number().int().min(90).max(600).optional(),
        priority: z.number().int().min(90).max(600).optional(),
        assignees: z.number().int().min(90).max(600).optional(),
        dueAt: z.number().int().min(90).max(600).optional(),
        estimatedMinutes: z.number().int().min(90).max(600).optional(),
      })
      .strict(),
  })
  .strict()
  .refine((v) => !v.dueAfter || !v.dueBefore || v.dueAfter <= v.dueBefore);
export const defaultPersonalTaskSettings: z.infer<typeof personalTaskSettings> =
  {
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
export const savedTaskViewCreate = z
  .object({
    name: z.string().trim().min(1).max(80),
    settings: personalTaskSettings,
  })
  .strict();
export const savedTaskViewUpdate = savedTaskViewCreate
  .partial()
  .refine((value) => value.name !== undefined || value.settings !== undefined);
export const taskViewPreferenceInput = z
  .object({ settings: personalTaskSettings, activeViewId: uuid.nullable() })
  .strict();
export const taskTransitions: Record<string, readonly string[]> = {
  TODO: ["IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE"],
  IN_PROGRESS: ["TODO", "IN_REVIEW", "BLOCKED", "DONE"],
  IN_REVIEW: ["TODO", "IN_PROGRESS", "BLOCKED", "DONE"],
  BLOCKED: ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"],
  DONE: ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"],
};
export const taskTransition = z
  .object({
    version,
    status: taskStatus,
    workflowStatusId: uuid.optional(),
    beforeId: uuid.optional(),
  })
  .strict();
export const taskAssignment = z.object({ version, assigneeIds }).strict();
export const taskMove = z
  .object({
    version,
    projectId: uuid,
    clearAssignees: z.boolean().default(false),
  })
  .strict();
export const taskOrder = z
  .object({ version, beforeId: uuid.optional(), afterId: uuid.optional() })
  .strict()
  .refine(
    (v) => Number(!!v.beforeId) + Number(!!v.afterId) === 1,
    "Choose one anchor",
  );

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const labelDefinition = z
  .object({ name, color: color.default("#64748b") })
  .strict();
export const labelEdit = z
  .object({ version, name: name.optional(), color: color.optional() })
  .strict();
export const workflowDefinition = labelDefinition.extend({
  category: taskStatus,
});
export const workflowEdit = labelEdit.extend({
  position: z.number().int().min(0).max(1000000).optional(),
});
export const taskLabels = z
  .object({
    version,
    labelIds: z
      .array(uuid)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
export const taskParent = z
  .object({ version, parentId: uuid.nullable() })
  .strict();
export const taskDependency = z
  .object({ version, predecessorId: uuid })
  .strict();
export const checklistCreate = z.object({ version, name }).strict();
export const checklistEdit = z
  .object({
    version,
    name: name.optional(),
    position: z.number().int().min(0).max(1000000).optional(),
  })
  .strict();
export const checklistItemCreate = z
  .object({ version, text: z.string().trim().min(1).max(500) })
  .strict();
export const checklistItemEdit = z
  .object({
    version,
    text: z.string().trim().min(1).max(500).optional(),
    completed: z.boolean().optional(),
    position: z.number().int().min(0).max(1000000).optional(),
  })
  .strict();
