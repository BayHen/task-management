import {
  ForbiddenException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, WorkspaceRole } from "@prisma/client";
export type Transaction = Prisma.TransactionClient;
@Injectable()
export class PermissionService {
  projectVisibilitySql(workspaceId: string, userId: string) {
    // Resolve current membership in the same statement as the protected aggregates.
    return Prisma.sql`p."workspaceId" = ${workspaceId}::uuid AND EXISTS (
      SELECT 1 FROM "Membership" m
      WHERE m."workspaceId" = p."workspaceId" AND m."userId" = ${userId}::uuid
      AND (m.role IN ('OWNER', 'MANAGER') OR p.visibility = 'WORKSPACE' OR EXISTS (
        SELECT 1 FROM "ProjectMember" pm WHERE pm."projectId" = p.id
        AND pm."workspaceId" = p."workspaceId" AND pm."userId" = m."userId"
      ))
    )`;
  }
  async workspace(tx: Transaction, workspaceId: string, userId: string) {
    const membership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId, workspaceId } },
    });
    if (!membership) throw new NotFoundException();
    return membership;
  }
  manage(role: WorkspaceRole) {
    if (role !== "OWNER" && role !== "MANAGER") throw new ForbiddenException();
  }
  /** Only workspace managers see the email addresses of other members. */
  visibleContact(
    viewer: { userId: string; role: WorkspaceRole },
    user: { id: string; name: string; email: string },
  ) {
    const { email, ...contact } = user;
    return viewer.role === "OWNER" ||
      viewer.role === "MANAGER" ||
      viewer.userId === user.id
      ? { ...contact, email }
      : contact;
  }
  memberChange(
    actor: WorkspaceRole,
    target: WorkspaceRole,
    next?: WorkspaceRole,
  ) {
    this.manage(actor);
    if (
      target === "OWNER" ||
      next === "OWNER" ||
      (actor === "MANAGER" && (target === "MANAGER" || next === "MANAGER"))
    )
      throw new ForbiddenException("Owner approval required");
  }
  /** Permanent deletion: the original creator, and only while they still manage the project. */
  canPurge(
    membership: { userId: string; role: WorkspaceRole },
    project: { ownerId: string },
    creatorId: string | null | undefined,
  ) {
    return (
      creatorId === membership.userId &&
      membership.role !== "VIEWER" &&
      (membership.role === "OWNER" ||
        membership.role === "MANAGER" ||
        project.ownerId === membership.userId)
    );
  }
  async clearTaskAssignments(
    tx: Transaction,
    workspaceId: string,
    userId: string,
    projectId?: string,
  ) {
    // Callers hold the workspace lock, serializing assignment edits and membership changes.
    const where = { workspaceId, userId, ...(projectId ? { projectId } : {}) };
    await tx.task.updateMany({
      where: {
        workspaceId,
        ...(projectId ? { projectId } : {}),
        assignees: { some: where },
      },
      data: { version: { increment: 1 } },
    });
    await tx.taskAssignee.deleteMany({ where });
  }
  async lockWorkspace(tx: Transaction, id: string) {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${id}::uuid FOR UPDATE`;
  }

  projectWhere(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Prisma.ProjectWhereInput {
    return {
      workspaceId,
      ...(role === "OWNER" || role === "MANAGER"
        ? {}
        : {
            OR: [
              { visibility: "WORKSPACE" },
              { members: { some: { userId, workspaceId } } },
            ],
          }),
    };
  }
  async project(
    tx: Transaction,
    workspaceId: string,
    projectId: string,
    userId: string,
    write = false,
    allowArchived = false,
  ) {
    const membership = await this.workspace(tx, workspaceId, userId);
    const project = await tx.project.findFirst({
      where: {
        id: projectId,
        ...this.projectWhere(workspaceId, userId, membership.role),
      },
    });
    if (!project) throw new NotFoundException();
    if (write) {
      if (
        membership.role === "VIEWER" ||
        !(
          membership.role === "OWNER" ||
          membership.role === "MANAGER" ||
          project.ownerId === userId
        )
      )
        throw new ForbiddenException();
      if (project.archivedAt && !allowArchived)
        throw new ConflictException("Archived project is read-only");
    }
    return { project, membership };
  }
  async lockProject(tx: Transaction, workspaceId: string, projectId: string) {
    await this.lockWorkspace(tx, workspaceId);
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId}::uuid AND "workspaceId"=${workspaceId}::uuid FOR UPDATE`;
  }
}
