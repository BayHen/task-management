import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { TaskStatus } from "@prisma/client";
import { Transaction } from "./permission.service";
type ScheduledTask = {
  status: TaskStatus;
  startAt: Date | null;
  dueAt: Date | null;
  completedAt: Date | null;
};
export function validateFinishToStart(
  predecessor: ScheduledTask,
  successor: ScheduledTask,
) {
  if (
    ["IN_PROGRESS", "IN_REVIEW", "DONE"].includes(successor.status) &&
    !predecessor.completedAt
  )
    throw new ConflictException("Finish predecessor tasks first");
  const predecessorFinish = predecessor.dueAt;
  const successorStart = successor.startAt;
  if (predecessorFinish && successorStart && successorStart < predecessorFinish)
    throw new BadRequestException(
      "Successor starts before predecessor finishes",
    );
}
export async function validateTaskSchedule(
  tx: Transaction,
  workspaceId: string,
  projectId: string,
  taskId: string,
  task: ScheduledTask,
) {
  const [before, after] = await Promise.all([
    tx.taskDependency.findMany({
      where: { workspaceId, projectId, successorId: taskId },
      include: { predecessor: true },
    }),
    tx.taskDependency.findMany({
      where: { workspaceId, projectId, predecessorId: taskId },
      include: { successor: true },
    }),
  ]);
  for (const edge of before) validateFinishToStart(edge.predecessor, task);
  for (const edge of after) validateFinishToStart(task, edge.successor);
}
export async function validateParent(
  tx: Transaction,
  workspaceId: string,
  projectId: string,
  taskId: string,
  parentId: string | null,
) {
  // shortcut: hierarchy is limited to five levels; revisit with deeper navigation requirements.
  let ancestor = parentId,
    depth = 0;
  while (ancestor) {
    if (ancestor === taskId || ++depth >= 5)
      throw new BadRequestException("Invalid task hierarchy");
    const parent = await tx.task.findFirst({
      where: { id: ancestor, workspaceId, projectId, deletedAt: null },
      select: { parentId: true },
    });
    if (!parent) throw new NotFoundException();
    ancestor = parent.parentId;
  }
  const rows = await tx.$queryRaw<
    { depth: number }[]
  >`WITH RECURSIVE descendants AS (
    SELECT id, 1 AS depth FROM "Task" WHERE id=${taskId}::uuid AND "workspaceId"=${workspaceId}::uuid AND "projectId"=${projectId}::uuid
    UNION ALL SELECT t.id,d.depth+1 FROM "Task" t JOIN descendants d ON t."parentId"=d.id
    WHERE t."workspaceId"=${workspaceId}::uuid AND t."projectId"=${projectId}::uuid AND d.depth<6
  ) SELECT COALESCE(MAX(depth),1)::integer AS depth FROM descendants`;
  if (depth + (rows[0]?.depth ?? 1) > 5)
    throw new BadRequestException("Task hierarchy exceeds five levels");
}
export async function validateDependency(
  tx: Transaction,
  workspaceId: string,
  projectId: string,
  predecessorId: string,
  successorId: string,
) {
  if (predecessorId === successorId)
    throw new BadRequestException("Self dependency");
  const cycle = await tx.$queryRaw<
    { id: string }[]
  >`WITH RECURSIVE reachable(id) AS (
    SELECT "successorId" FROM "TaskDependency" WHERE "predecessorId"=${successorId}::uuid AND "workspaceId"=${workspaceId}::uuid AND "projectId"=${projectId}::uuid
    UNION SELECT d."successorId" FROM "TaskDependency" d JOIN reachable r ON d."predecessorId"=r.id
    WHERE d."workspaceId"=${workspaceId}::uuid AND d."projectId"=${projectId}::uuid
  ) SELECT id FROM reachable WHERE id=${predecessorId}::uuid LIMIT 1`;
  if (cycle.length) throw new ConflictException("Dependency cycle");
}
