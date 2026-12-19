import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import { input, pageQuery } from "./domain-input";
import { AccessGuard, AuthRequest } from "./guards";
import { PermissionService } from "./permission.service";
import { PrismaService } from "./prisma.service";

const movedChanges = z.object({ projectId: z.array(z.uuid()) });
function movedProjects(item: { action: string; changes: unknown }) {
  if (item.action !== "task.moved") return [];
  const changes = movedChanges.safeParse(item.changes);
  return changes.success ? changes.data.projectId : [];
}

@ApiTags("activity")
@ApiBearerAuth()
@UseGuards(AccessGuard)
@Controller("workspaces/:wid/projects/:pid/tasks/:tid/activity")
export class TaskActivityController {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}

  @Get()
  list(
    @Req() r: AuthRequest,
    @Param("wid", ParseUUIDPipe) wid: string,
    @Param("pid", ParseUUIDPipe) pid: string,
    @Param("tid", ParseUUIDPipe) tid: string,
    @Query() query: unknown,
  ) {
    const q = input(
      pageQuery.pick({ page: true, pageSize: true }).strict(),
      query,
    );
    return this.db.$transaction(
      async (tx) => {
        const { project, membership } = await this.policy.project(
          tx,
          wid,
          pid,
          r.user.id,
        );
        const task = await tx.task.findFirst({
          where: { id: tid, projectId: pid, workspaceId: wid },
          select: { deletedAt: true },
        });
        if (
          !task ||
          (task.deletedAt &&
            membership.role !== "OWNER" &&
            membership.role !== "MANAGER" &&
            project.ownerId !== r.user.id)
        )
          throw new NotFoundException();
        const where = {
          workspaceId: wid,
          entityType: "task",
          entityId: tid,
        };
        const [items, total] = await Promise.all([
          tx.auditLog.findMany({
            where,
            select: {
              id: true,
              actorId: true,
              action: true,
              changes: true,
              createdAt: true,
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            skip: (q.page - 1) * q.pageSize,
            take: q.pageSize,
          }),
          tx.auditLog.count({ where }),
        ]);
        const actors = await tx.user.findMany({
          where: {
            id: { in: [...new Set(items.map((item) => item.actorId))] },
          },
          select: { id: true, name: true },
        });
        const names = new Map(actors.map((actor) => [actor.id, actor.name]));
        // A moved task keeps its history, but not access to its former projects.
        const projects = await tx.project.findMany({
          where: {
            AND: [
              this.policy.projectWhere(wid, r.user.id, membership.role),
              { id: { in: items.flatMap((item) => movedProjects(item)) } },
            ],
          },
          select: { id: true },
        });
        const visible = new Set(projects.map((row) => row.id));
        return {
          items: items.map((item) => ({
            ...item,
            ...(item.action === "task.moved"
              ? {
                  changes: {
                    projectId: movedProjects(item).map((id) =>
                      visible.has(id) ? id : null,
                    ),
                  },
                }
              : {}),
            actorName:
              item.action === "recurrence.generated"
                ? "TaskFlow"
                : (names.get(item.actorId) ?? "—"),
          })),
          total,
          page: q.page,
          pageSize: q.pageSize,
        };
      },
      { maxWait: 10000 },
    );
  }
}
