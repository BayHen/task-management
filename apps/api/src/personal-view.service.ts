import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "./prisma.service";
import { PermissionService } from "./permission.service";
import {
  defaultPersonalTaskSettings,
  input,
  personalTaskSettings,
  savedTaskViewCreate,
  savedTaskViewUpdate,
  taskViewPreferenceInput,
} from "./domain-input";

@Injectable()
export class PersonalViewService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}

  list(wid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      await this.policy.workspace(tx, wid, uid);
      const [views, preference] = await Promise.all([
        tx.savedTaskView.findMany({
          where: { workspaceId: wid, userId: uid },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        }),
        tx.taskViewPreference.findUnique({
          where: { userId_workspaceId: { userId: uid, workspaceId: wid } },
        }),
      ]);
      const activeViewId = views.some(
        (view) => view.id === preference?.activeViewId,
      )
        ? preference!.activeViewId
        : null;
      return {
        views: views.map((view) => ({
          ...view,
          settings: input(personalTaskSettings, view.settings),
        })),
        preference: {
          settings: preference
            ? input(personalTaskSettings, preference.settings)
            : defaultPersonalTaskSettings,
          activeViewId,
        },
      };
    });
  }

  savePreference(wid: string, uid: string, body: unknown) {
    const data = input(taskViewPreferenceInput, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.workspace(tx, wid, uid);
      if (
        data.activeViewId &&
        !(await tx.savedTaskView.findFirst({
          where: { id: data.activeViewId, workspaceId: wid, userId: uid },
          select: { id: true },
        }))
      )
        throw new NotFoundException();
      return tx.taskViewPreference.upsert({
        where: { userId_workspaceId: { userId: uid, workspaceId: wid } },
        create: {
          userId: uid,
          workspaceId: wid,
          settings: data.settings,
          activeViewId: data.activeViewId,
        },
        update: { settings: data.settings, activeViewId: data.activeViewId },
      });
    });
  }

  resetPreference(wid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      await this.policy.workspace(tx, wid, uid);
      await tx.taskViewPreference.deleteMany({
        where: { workspaceId: wid, userId: uid },
      });
      return { settings: defaultPersonalTaskSettings, activeViewId: null };
    });
  }

  create(wid: string, uid: string, body: unknown) {
    const data = input(savedTaskViewCreate, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.workspace(tx, wid, uid);
      await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId" = ${uid}::uuid AND "workspaceId" = ${wid}::uuid FOR UPDATE`;
      if (
        (await tx.savedTaskView.count({
          where: { workspaceId: wid, userId: uid },
        })) >= 30
      )
        throw new ConflictException("Too many saved views");
      if (
        await tx.savedTaskView.findFirst({
          where: { workspaceId: wid, userId: uid, name: data.name },
          select: { id: true },
        })
      )
        throw new ConflictException("Saved view name already exists");
      return tx.savedTaskView.create({
        data: { workspaceId: wid, userId: uid, ...data },
      });
    });
  }

  update(wid: string, uid: string, id: string, body: unknown) {
    const data = input(savedTaskViewUpdate, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.workspace(tx, wid, uid);
      const view = await tx.savedTaskView.findFirst({
        where: { id, workspaceId: wid, userId: uid },
      });
      if (!view) throw new NotFoundException();
      if (
        data.name &&
        data.name !== view.name &&
        (await tx.savedTaskView.findFirst({
          where: { workspaceId: wid, userId: uid, name: data.name },
          select: { id: true },
        }))
      )
        throw new ConflictException("Saved view name already exists");
      try {
        return await tx.savedTaskView.update({
          where: { id },
          data: {
            ...data,
            settings: data.settings as Prisma.InputJsonValue | undefined,
          },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          throw new ConflictException("Saved view name already exists");
        throw error;
      }
    });
  }

  remove(wid: string, uid: string, id: string) {
    return this.db.$transaction(async (tx) => {
      await this.policy.workspace(tx, wid, uid);
      const deleted = await tx.savedTaskView.deleteMany({
        where: { id, workspaceId: wid, userId: uid },
      });
      if (!deleted.count) throw new NotFoundException();
      await tx.taskViewPreference.updateMany({
        where: { workspaceId: wid, userId: uid, activeViewId: id },
        data: { activeViewId: null },
      });
      return { removed: true };
    });
  }
}
