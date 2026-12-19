import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { AnalyticsService } from "../src/analytics.service";
import { personalTaskCondition } from "../src/personal-task";
import { PrismaService } from "../src/prisma.service";
import { PermissionService } from "../src/permission.service";
import { defaultTaskStatuses } from "../src/task-workflow";
import { WorkloadService } from "../src/workload.service";
import { ProjectService } from "../src/project.service";
import { ReportService } from "../src/report.service";
import ExcelJS from "exceljs";
import { SearchService } from "../src/search.service";
import { ProfileWorkService } from "../src/profile-work.service";
import { TaskService } from "../src/task.service";
import { vietnamDayStart } from "../src/analytics-input";
import type { Env } from "../src/config";

config({ path: "../../.env", quiet: true });
async function run() {
  if (
    process.env.NODE_ENV === "production" ||
    !new URL(process.env.DATABASE_URL!).pathname.endsWith("_test")
  )
    throw new Error("Dedicated test database required");
  const db = new PrismaService();
  const service = new AnalyticsService(db, new PermissionService());
  const workload = new WorkloadService(db, new PermissionService());
  const reports = new ReportService(
    db,
    new PermissionService(),
    service,
    workload,
  );
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const wid = randomUUID(),
    otherWid = randomUUID();
  const now = new Date("2026-12-03T06:00:00Z");
  try {
    await db.user.createMany({
      data: ids.map((id) => ({
        id,
        name: "Analytics QA",
        email: `${id}@example.test`,
        passwordHash: "synthetic-not-a-login",
      })),
    });
    await db.workspace.createMany({
      data: [
        { id: wid, name: "Analytics QA" },
        { id: otherWid, name: "Other QA" },
      ],
    });
    await db.membership.createMany({
      data: [
        { workspaceId: wid, userId: ids[0]!, role: "OWNER" },
        { workspaceId: wid, userId: ids[1]!, role: "MEMBER" },
        { workspaceId: otherWid, userId: ids[2]!, role: "OWNER" },
      ],
    });
    const projectIds: string[] = [];
    const taskIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const workspaceId = i === 3 ? otherWid : wid;
      const ownerId = i === 3 ? ids[2]! : ids[0]!;
      const project = await db.project.create({
        data: {
          workspaceId,
          ownerId,
          name: `Project ${i}`,
          status: "ACTIVE",
          visibility: i === 1 ? "PRIVATE" : "WORKSPACE",
          archivedAt: i === 2 ? now : null,
        },
      });
      projectIds.push(project.id);
      await db.projectTaskStatus.createMany({
        data: defaultTaskStatuses(project.id, workspaceId),
      });
      const todo = await db.projectTaskStatus.findFirstOrThrow({
        where: { projectId: project.id, category: "TODO" },
      });
      const done = await db.projectTaskStatus.findFirstOrThrow({
        where: { projectId: project.id, category: "DONE" },
      });
      await db.projectMember.createMany({
        data: [
          { projectId: project.id, workspaceId, userId: ownerId },
          ...(i === 0
            ? [{ projectId: project.id, workspaceId, userId: ids[1]! }]
            : []),
        ],
      });
      const task = await db.task.create({
        data: {
          workspaceId,
          projectId: project.id,
          title: "Overdue",
          workflowStatusId: todo.id,
          dueAt: new Date("2026-12-01T17:00:00Z"),
          estimatedMinutes: 60,
        },
      });
      taskIds.push(task.id);
      await db.projectTaskStatus.update({
        where: { id: todo.id },
        data: { name: "Custom queue", color: "#f97316" },
      });
      await db.milestone.createMany({
        data: [
          {
            workspaceId,
            projectId: project.id,
            name: "Open milestone",
            dueAt: now,
          },
          {
            workspaceId,
            projectId: project.id,
            name: "Completed milestone",
            dueAt: now,
            completedAt: now,
          },
        ],
      });
      await db.task.createMany({
        data: [
          {
            workspaceId,
            projectId: project.id,
            title: "Completed",
            workflowStatusId: done.id,
            status: "DONE",
            completedAt: new Date("2026-12-02T17:01:00Z"),
            dueAt: new Date("2026-12-02T17:00:00Z"),
            estimatedMinutes: 0,
          },
          {
            workspaceId,
            projectId: project.id,
            title: "Due today",
            workflowStatusId: todo.id,
            dueAt: new Date("2026-12-02T17:00:00Z"),
          },
          {
            workspaceId,
            projectId: project.id,
            title: "Deleted",
            workflowStatusId: todo.id,
            deletedAt: now,
          },
        ],
      });
    }
    await db.taskAssignee.createMany({
      data: ids.slice(0, 2).map((userId) => ({
        workspaceId: wid,
        projectId: projectIds[0]!,
        taskId: taskIds[0]!,
        userId,
      })),
    });
    await db.auditLog.createMany({
      data: [
        { workspaceId: wid, actorId: ids[0]!, action: "workspace.created" },
        {
          workspaceId: wid,
          projectId: projectIds[1]!,
          actorId: ids[0]!,
          action: "private.project.activity",
        },
      ],
    });
    const owner = await service.dashboard(wid, ids[0]!, {}, now);
    const projectService = new ProjectService(db, new PermissionService(), {
      reconcile: async () => {
        throw new Error("Read-only analytics must not clean attachments");
      },
    });
    assert.equal(
      (await projectService.list(wid, ids[0]!, { archived: "all" })).total,
      3,
    );
    assert.equal(
      (await projectService.list(wid, ids[1]!, { archived: "all" })).total,
      2,
    );
    assert.equal((await projectService.list(wid, ids[0]!, {})).total, 2);
    assert.equal(owner.projects, 2);
    assert.equal(owner.tasks, 6);
    assert.equal(owner.overdue, 2);
    assert.equal(owner.upcoming, 2);
    assert.equal(owner.completed, 2);
    assert.equal(owner.onTimeRate, 100);
    assert.equal(owner.estimatedMinutes, 120);
    assert.equal(owner.missingEstimates, 2);
    assert.equal(owner.completionRate, 33.33);
    assert.equal(
      new Date(owner.deadlines[0]!.dueAt).toISOString(),
      "2026-12-02T17:00:00.000Z",
    );
    assert.equal(
      new Date(owner.milestones[0]!.dueAt!).toISOString(),
      now.toISOString(),
    );
    assert.equal(
      new Date(
        owner.milestones.find((m) => m.completedAt)!.completedAt!,
      ).toISOString(),
      now.toISOString(),
    );
    assert.ok(
      owner.activity.every((activity) =>
        /(?:Z|[+-]\d\d:\d\d)$/.test(activity.createdAt),
      ),
    );
    assert.ok(
      owner.activity.some(
        (activity) => activity.action === "workspace.created",
      ),
    );
    assert.equal(owner.milestoneCount, 4);
    assert.equal(owner.completedMilestones, 2);
    assert.ok(
      owner.status
        .filter((status) => status.name === "Custom queue")
        .every((status) => status.color === "#f97316"),
    );
    assert.equal(
      owner.status
        .filter((status) => status.name === "Custom queue")
        .reduce((sum, status) => sum + status.count, 0),
      4,
    );
    assert.equal(owner.trends.find((day) => day.count > 0)!.day, "2026-12-03");
    const member = await service.dashboard(wid, ids[1]!, {}, now);
    assert.equal(member.tasks, 3);
    assert.equal(member.projects, 1);
    assert.ok(
      member.activity.every(
        (activity) => activity.action !== "private.project.activity",
      ),
    );
    assert.equal(member.milestoneCount, 2);
    assert.equal(
      (await reports.preview(wid, ids[0]!, { kind: "overdue" }, now)).total,
      2,
    );
    assert.equal(
      (await reports.preview(wid, ids[1]!, { kind: "overdue" }, now)).total,
      1,
    );
    assert.equal(
      (
        await reports.preview(
          wid,
          ids[0]!,
          { kind: "task-completion", from: "2026-12-03", to: "2026-12-03" },
          now,
        )
      ).total,
      2,
    );
    assert.equal(
      (
        await reports.preview(
          wid,
          ids[0]!,
          { kind: "project-progress", archived: "include" },
          now,
        )
      ).total,
      3,
    );
    assert.equal(
      (
        await reports.preview(
          wid,
          ids[0]!,
          { kind: "overdue", priority: "URGENT" },
          now,
        )
      ).total,
      0,
    );
    assert.equal(
      (await reports.preview(wid, ids[0]!, { kind: "overview" }, now)).rows[0]!
        .tasks,
      6,
    );
    await assert.rejects(
      reports.preview(wid, ids[1]!, { kind: "team-metrics" }, now),
    );
    await assert.rejects(
      reports.export(wid, ids[1]!, { kind: "workload" }, "xlsx"),
    );
    await assert.rejects(
      reports.export(wid, ids[2]!, { kind: "overview" }, "csv"),
    );
    const csv = (
      await reports.export(wid, ids[1]!, { kind: "project-progress" }, "csv")
    ).toString("utf8");
    assert.ok(csv.includes("Project 0"));
    assert.ok(!csv.includes("Project 1"));
    const book = new ExcelJS.Workbook();
    const workbookBytes = await reports.export(
      wid,
      ids[1]!,
      { kind: "project-progress" },
      "xlsx",
    );
    await book.xlsx.load(
      workbookBytes.buffer.slice(
        workbookBytes.byteOffset,
        workbookBytes.byteOffset + workbookBytes.byteLength,
      ),
    );
    assert.equal(book.getWorksheet(1)!.rowCount, 2);
    for (const role of ["VIEWER", "MANAGER", "MEMBER"] as const) {
      await db.membership.update({
        where: { userId_workspaceId: { workspaceId: wid, userId: ids[1]! } },
        data: { role },
      });
      const expectedProjects = await db.project.count({
        where: {
          ...new PermissionService().projectWhere(wid, ids[1]!, role),
          archivedAt: null,
        },
      });
      assert.equal(
        (await service.dashboard(wid, ids[1]!, {}, now)).projects,
        expectedProjects,
      );
    }
    await assert.rejects(
      service.dashboard(wid, ids[1]!, { projectId: projectIds[1] }, now),
    );
    assert.equal(
      (await service.dashboard(wid, ids[0]!, { archived: "include" }, now))
        .tasks,
      9,
    );
    assert.equal(
      (await service.dashboard(wid, ids[0]!, { archived: "only" }, now)).tasks,
      3,
    );
    assert.equal(
      (await service.dashboard(wid, ids[0]!, { assigneeId: ids[1] }, now))
        .tasks,
      1,
    );
    assert.equal(
      (
        await service.dashboard(
          wid,
          ids[0]!,
          { from: "2026-12-03", to: "2026-12-03" },
          now,
        )
      ).tasks,
      4,
    );
    await assert.rejects(
      service.dashboard(wid, ids[0]!, { projectId: projectIds[3] }, now),
    );
    await assert.rejects(service.dashboard(wid, ids[2]!, {}, now));
    await workload.capacity(wid, ids[0]!, ids[1]!, {
      capacityMinutesPerWeek: 70,
    });
    const team = await workload.list(
      wid,
      ids[0]!,
      { from: "2026-12-02", to: "2026-12-02" },
      now,
    );
    assert.equal(team.items.length, 2);
    assert.equal(
      team.items.reduce((sum, m) => sum + m.allocatedTasks, 0),
      1,
    );
    assert.equal(
      team.items.reduce((sum, m) => sum + (m.allocatedMinutes ?? 0), 0),
      60,
    );
    assert.equal(
      team.items.find((m) => m.userId === ids[1])!.capacityState,
      "over",
    );
    assert.equal(
      team.items.find((m) => m.userId === ids[1])!.capacityMinutes,
      10,
    );
    assert.equal(team.items[0]!.days[0]!.count, 1);
    for (const kind of ["workload", "team-metrics"] as const) {
      const report = await reports.preview(
        wid,
        ids[0]!,
        {
          kind,
          from: "2026-12-02",
          to: "2026-12-02",
        },
        now,
      );
      assert.equal(report.total, 2);
      assert.equal(
        report.rows.reduce((sum, row) => sum + Number(row.allocatedTasks), 0),
        1,
      );
      assert.equal(
        report.rows.reduce((sum, row) => sum + Number(row.allocatedMinutes), 0),
        60,
      );
      assert.ok(report.rows.some((row) => row.capacityMinutes === 10));
    }
    const search = new SearchService(db, new PermissionService());
    assert.equal(
      (await search.search(wid, ids[0]!, { q: "Overdue" })).filter(
        (hit) => hit.kind === "tasks",
      ).length,
      2,
    );
    assert.equal(
      (await search.search(wid, ids[1]!, { q: "Overdue" })).filter(
        (hit) => hit.kind === "tasks",
      ).length,
      1,
    );
    assert.equal(
      (await search.search(wid, ids[1]!, { q: "Project" })).length,
      1,
    );
    assert.deepEqual(await search.search(wid, ids[0]!, { q: "Deleted" }), []);
    assert.deepEqual(await search.search(wid, ids[0]!, { q: "%%" }), []);
    await assert.rejects(search.search(wid, ids[2]!, { q: "Project" }));
    await assert.rejects(search.search(wid, ids[0]!, { q: "x" }));
    await assert.rejects(search.search(wid, ids[0]!, { q: "x".repeat(121) }));
    const queue = await db.projectTaskStatus.findFirstOrThrow({
      where: { projectId: projectIds[0]!, category: "TODO" },
    });
    await db.task.create({
      data: {
        workspaceId: wid,
        projectId: projectIds[0]!,
        workflowStatusId: queue.id,
        title: "Công việc <img src=x onerror=alert(1)>",
      },
    });
    assert.equal(
      (await search.search(wid, ids[1]!, { q: "cong viec" }))[0]!.kind,
      "tasks",
    );
    for (const projectId of projectIds.slice(0, 2))
      await db.label.create({
        data: { projectId, workspaceId: wid, name: "Nhãn ưu tiên" },
      });
    assert.equal(
      (await search.search(wid, ids[1]!, { q: "nhan uu tien" })).length,
      1,
    );
    await assert.rejects(workload.list(wid, ids[1]!, {}, now));
    await assert.rejects(
      workload.capacity(wid, ids[1]!, ids[0]!, { capacityMinutesPerWeek: 70 }),
    );
    await assert.rejects(
      workload.capacity(wid, ids[0]!, ids[2]!, { capacityMinutesPerWeek: 70 }),
    );
    assert.throws(() =>
      workload.capacity(wid, ids[0]!, ids[1]!, { capacityMinutesPerWeek: -1 }),
    );
    await assert.rejects(
      db.membership.update({
        where: { userId_workspaceId: { workspaceId: wid, userId: ids[1]! } },
        data: { capacityMinutesPerWeek: 10081 },
      }),
    );
    await db.membership.delete({
      where: { userId_workspaceId: { userId: ids[1]!, workspaceId: wid } },
    });
    await assert.rejects(service.dashboard(wid, ids[1]!, {}, now));
    await db.task.deleteMany({ where: { workspaceId: wid } });
    const empty = await service.dashboard(wid, ids[0]!, {}, now);
    assert.equal(empty.tasks, 0);
    assert.equal(empty.completionRate, 0);
    assert.equal(empty.onTimeRate, null);
    assert.equal(empty.estimatedMinutes, null);
    assert.deepEqual(empty.trends, []);

    // P2-04: single punctuality policy. Created 08:00 VN (01:00Z), 60 min => deadlineAt 02:00Z.
    const punctuality = async (
      name: string,
      completedAt: string,
      deadlineAt: string | null,
    ) => {
      const project = await db.project.create({
        data: {
          workspaceId: wid,
          ownerId: ids[0]!,
          name,
          status: "ACTIVE",
          visibility: "WORKSPACE",
        },
      });
      await db.projectTaskStatus.createMany({
        data: defaultTaskStatuses(project.id, wid),
      });
      const done = await db.projectTaskStatus.findFirstOrThrow({
        where: { projectId: project.id, category: "DONE" },
      });
      const task = await db.task.create({
        data: {
          workspaceId: wid,
          projectId: project.id,
          title: name,
          workflowStatusId: done.id,
          status: "DONE",
          createdAt: new Date("2026-12-02T01:00:00Z"),
          startAt: new Date("2026-12-01T17:00:00Z"),
          dueAt: new Date("2026-12-02T16:59:59.999Z"),
          estimatedMinutes: 60,
          deadlineAt: deadlineAt ? new Date(deadlineAt) : null,
          completedAt: new Date(completedAt),
        },
      });
      await db.projectMember.create({
        data: { projectId: project.id, workspaceId: wid, userId: ids[0]! },
      });
      await db.taskAssignee.create({
        data: {
          taskId: task.id,
          projectId: project.id,
          workspaceId: wid,
          userId: ids[0]!,
        },
      });
      return (
        await service.dashboard(wid, ids[0]!, { projectId: project.id }, now)
      ).onTimeRate;
    };
    assert.equal(
      await punctuality(
        "Late after deadlineAt",
        "2026-12-02T03:00:00Z",
        "2026-12-02T02:00:00Z",
      ),
      0,
    );
    assert.equal(
      await punctuality(
        "Exactly at deadlineAt",
        "2026-12-02T02:00:00Z",
        "2026-12-02T02:00:00Z",
      ),
      100,
    );
    assert.equal(
      await punctuality(
        "Historical date-only, later same VN day",
        "2026-12-02T15:00:00Z",
        null,
      ),
      100,
    );
    // The profile summary applies the same policy: 2 of 3 on time.
    const profile = new ProfileWorkService(
      db,
      new PermissionService(),
      {} as Env,
    );
    const summary = await profile.summary(wid, ids[0]!, {
      from: "2026-12-02T00:00:00.000Z",
      to: "2026-12-03T00:00:00.000Z",
    });
    assert.equal(summary.withDeadline, 3);
    assert.equal(summary.onTime, 2);
    await db.task.deleteMany({ where: { workspaceId: wid } });
    // Profile uses database NOW(), so place the effective deadline tomorrow in VN.
    const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const createdAt = new Date(day + "T23:30:00+07:00");
    const deadlineAt = new Date(createdAt.getTime() + 90 * 60000);
    const before = new Date(createdAt.getTime() + 45 * 60000);
    const todo = await db.projectTaskStatus.findFirstOrThrow({
      where: {
        project: { workspaceId: wid, name: "Late after deadlineAt" },
        category: "TODO",
      },
    });
    const crossing = await db.task.create({
      data: {
        title: "Across midnight",
        workspaceId: wid,
        projectId: todo.projectId,
        workflowStatusId: todo.id,
        createdAt,
        estimatedMinutes: 90,
        deadlineAt,
        startAt: new Date(day + "T00:00:00+07:00"),
        dueAt: new Date(day + "T23:59:59.999+07:00"),
      },
    });
    await db.taskAssignee.create({
      data: {
        taskId: crossing.id,
        projectId: todo.projectId,
        workspaceId: wid,
        userId: ids[0]!,
      },
    });
    const pending = await profile.summary(wid, ids[0]!, {});
    assert.equal(pending.upcoming, 1);
    assert.equal(pending.dueToday, 0);
    assert.equal(pending.deadlines[0]?.id, crossing.id);
    for (const instant of [before, deadlineAt]) {
      const overdue = Number(instant === deadlineAt);
      for (const view of ["today", "overdue"] as const) {
        assert.equal(
          await db.task.count({
            where: { id: crossing.id, ...personalTaskCondition(view, instant) },
          }),
          view === "today" ? 1 - overdue : overdue,
        );
      }
      const dashboard = await service.dashboard(wid, ids[0]!, {}, instant);
      assert.equal(dashboard.upcoming, 1 - overdue);
      assert.equal(dashboard.overdue, overdue);
      assert.equal(dashboard.deadlines.length, 1 - overdue);
      const member = (await workload.list(wid, ids[0]!, {}, instant)).items[0]!;
      assert.equal(member.upcoming, 1 - overdue);
      assert.equal(member.overdue, overdue);
      assert.equal(
        (await reports.preview(wid, ids[0]!, { kind: "overdue" }, instant))
          .total,
        overdue,
      );
    }
    const nextDay = new Date(deadlineAt.getTime() + 7 * 3600000)
      .toISOString()
      .slice(0, 10);
    const filtered = await service.dashboard(
      wid,
      ids[0]!,
      { from: nextDay, to: nextDay },
      before,
    );
    const heatmap = (await workload.list(wid, ids[0]!, {}, before)).items[0]!
      .days;
    assert.deepEqual(
      { upcoming: filtered.upcoming, heatmap },
      { upcoming: 1, heatmap: [{ day: nextDay, count: 1 }] },
    );
    // A date-only task due today (instant already passed) is not overdue in any view.
    await db.task.deleteMany({ where: { workspaceId: wid } });
    const realNow = new Date();
    const dueToday = await db.task.create({
      data: {
        title: "Date-only due today",
        workspaceId: wid,
        projectId: todo.projectId,
        workflowStatusId: todo.id,
        dueAt: vietnamDayStart(realNow),
      },
    });
    await db.taskAssignee.create({
      data: {
        taskId: dueToday.id,
        projectId: todo.projectId,
        workspaceId: wid,
        userId: ids[0]!,
      },
    });
    const tasks = new TaskService(db, new PermissionService());
    const listed = await tasks.list(wid, ids[0]!, {}, todo.projectId);
    const mine = await tasks.list(wid, ids[0]!, { view: "overdue" });
    assert.deepEqual(
      {
        dto: listed.items[0]?.overdue,
        projectFilter: (
          await tasks.list(wid, ids[0]!, { overdue: "true" }, todo.projectId)
        ).total,
        myTasks: mine.total,
        dashboard: (await service.dashboard(wid, ids[0]!, {}, realNow)).overdue,
        workload: (await workload.list(wid, ids[0]!, {}, realNow)).items[0]!
          .overdue,
        report: (
          await reports.preview(wid, ids[0]!, { kind: "overdue" }, realNow)
        ).total,
        profile: (await profile.summary(wid, ids[0]!, {})).overdue,
      },
      {
        dto: false,
        projectFilter: 0,
        myTasks: 0,
        dashboard: 0,
        workload: 0,
        report: 0,
        profile: 0,
      },
    );
    await db.task.deleteMany({ where: { workspaceId: wid } });
    if (process.env.ANALYTICS_BENCHMARK === "1") {
      const status = await db.projectTaskStatus.findFirstOrThrow({
        where: { projectId: projectIds[0]!, category: "TODO" },
      });
      let created = 0;
      for (const count of [100, 1000, 10000]) {
        while (created < count) {
          const batch = Math.min(1000, count - created);
          await db.task.createMany({
            data: Array.from({ length: batch }, (_, index) => ({
              workspaceId: wid,
              projectId: projectIds[0]!,
              workflowStatusId: status.id,
              title: `Synthetic ${created + index}`,
              dueAt: now,
            })),
          });
          created += batch;
        }
        const durations: number[] = [];
        const memoryBefore = process.memoryUsage().rss;
        for (let sample = 0; sample < 6; sample++) {
          const started = performance.now();
          const snapshot = await service.dashboard(wid, ids[0]!, {}, now);
          assert.equal(snapshot.tasks, count);
          if (sample > 0) durations.push(performance.now() - started);
        }
        durations.sort((a, b) => a - b);
        console.log(
          JSON.stringify({
            benchmark: "dashboard",
            tasks: count,
            samples: 5,
            medianMs: Math.round(durations[2]! * 100) / 100,
            maxMs: Math.round(durations[4]! * 100) / 100,
            rssDeltaBytes: process.memoryUsage().rss - memoryBefore,
          }),
        );
      }
    }
    console.log(
      "PASS: analytics/workload correctness, six report kinds and real CSV/XLSX, authorized accent-insensitive search, archived/deleted exclusion, multi-assignee counts, Vietnam boundaries, tenant isolation and membership revocation",
    );
  } finally {
    await db.taskAssignee.deleteMany({
      where: { workspaceId: { in: [wid, otherWid] } },
    });
    await db.workspace.deleteMany({ where: { id: { in: [wid, otherWid] } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
}
void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
