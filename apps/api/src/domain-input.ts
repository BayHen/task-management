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
    archived: z.enum(["true", "false"]).default("false"),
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
export const taskCreate = z
  .object({
    title: name,
    description: description.default(""),
    priority: priority.default("MEDIUM"),
    startAt: date.default(null),
    dueAt: date.default(null),
    assigneeIds: assigneeIds.default([]),
  })
  .strict();
export const taskUpdate = z
  .object({
    title: name.optional(),
    description: description.optional(),
    priority: priority.optional(),
    startAt: date.optional(),
    dueAt: date.optional(),
    version,
  })
  .strict();
export const taskQuery = pageQuery
  .extend({
    status: taskStatus.optional(),
    priority: priority.optional(),
    assigneeId: uuid.optional(),
    overdue: z.enum(["true", "false"]).optional(),
    dueBefore: date.optional(),
    dueAfter: date.optional(),
    deleted: z.enum(["true", "false"]).default("false"),
  })
  .strict();
export const taskTransitions: Record<string, readonly string[]> = {
  TODO: ["IN_PROGRESS", "BLOCKED"],
  IN_PROGRESS: ["TODO", "IN_REVIEW", "BLOCKED"],
  IN_REVIEW: ["IN_PROGRESS", "DONE"],
  BLOCKED: ["TODO", "IN_PROGRESS"],
  DONE: ["IN_PROGRESS"],
};
export const taskTransition = z
  .object({ version, status: taskStatus })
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
