import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
import { AuthService } from "../src/auth.service";
import { defaultPersonalTaskSettings } from "../src/domain-input";
type Item = {
  id: string;
  version: number;
  title: string;
  status: string;
  workflowStatusId: string;
  estimatedMinutes: number | null;
  progress: number;
  canEdit: boolean;
  canManage: boolean;
  labels: { labelId: string }[];
};
type Configuration = {
  statuses: {
    id: string;
    name: string;
    category: string;
    version: number;
    isDefault: boolean;
  }[];
  labels: { id: string; name: string; version: number }[];
  canManage: boolean;
};
async function run() {
  config({ path: "../../.env", quiet: true });
  if (process.env.NODE_ENV === "production")
    throw new Error("No production tests");
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const db = app.get(PrismaService),
    auth = app.get(AuthService),
    base = (await app.getUrl()) + "/api",
    suffix = randomUUID();
  const users: { id: string; token: string }[] = [],
    wids: string[] = [];
  async function req(
    path: string,
    body?: unknown,
    actor = users[0]!,
    method = body === undefined ? "GET" : "POST",
  ) {
    return fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: env.WEB_ORIGIN,
        Authorization: "Bearer " + actor.token,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  try {
    const preflight = await fetch(
      base + "/workspaces/" + randomUUID() + "/my-task-views/preference",
      {
        method: "OPTIONS",
        headers: {
          Origin: env.WEB_ORIGIN,
          "Access-Control-Request-Method": "PUT",
          "Access-Control-Request-Headers": "content-type,authorization",
        },
      },
    );
    assert.equal(preflight.status, 204);
    assert.match(
      preflight.headers.get("access-control-allow-methods") ?? "",
      /\bPUT\b/,
    );
    for (let i = 0; i < 6; i++) {
      const email = `advanced-${i}-${suffix}@example.test`;
      const session = await auth.register({
        email,
        password: "test-password-12345",
        name: "Advanced QA " + i,
        workspaceName: "Advanced QA " + i,
      });
      const user = await db.user.findUniqueOrThrow({ where: { email } });
      users.push({ id: user.id, token: session.accessToken });
      wids.push(
        (await db.membership.findFirstOrThrow({ where: { userId: user.id } }))
          .workspaceId,
      );
    }
    const [owner, manager, projectOwner, member, viewer, outside] = users as [
      (typeof users)[number],
      (typeof users)[number],
      (typeof users)[number],
      (typeof users)[number],
      (typeof users)[number],
      (typeof users)[number],
    ];
    const wid = wids[0]!,
      root = `/workspaces/${wid}`,
      projects = root + "/projects";
    for (const [person, role] of [
      [manager, "MANAGER"],
      [projectOwner, "MEMBER"],
      [member, "MEMBER"],
      [viewer, "VIEWER"],
    ] as const)
      await db.membership.create({
        data: { workspaceId: wid, userId: person.id, role },
      });
    const response = await req(projects, {
      name: "Advanced tasks",
      visibility: "PRIVATE",
      ownerId: projectOwner.id,
    });
    assert.equal(response.status, 201);
    const project = (await response.json()) as { id: string; version: number };
    const pbase = projects + "/" + project.id,
      tasks = pbase + "/tasks",
      configuration = pbase + "/task-configuration";
    for (const person of [member, viewer]) {
      const current = await db.project.findUniqueOrThrow({
        where: { id: project.id },
      });
      assert.equal(
        (
          await req(pbase + "/members", {
            version: current.version,
            userId: person.id,
          })
        ).status,
        201,
      );
    }
    async function cfg(path = configuration) {
      const res = await req(path);
      assert.equal(res.status, 200);
      return res.json() as Promise<Configuration>;
    }
    async function get(id: string) {
      const res = await req(tasks + "/" + id);
      assert.equal(res.status, 200);
      return res.json() as Promise<Item>;
    }
    async function create(
      title: string,
      fields: Record<string, unknown> = {},
      actor = owner,
    ) {
      const res = await req(tasks, { title, ...fields }, actor);
      assert.equal(res.status, 201);
      return res.json() as Promise<Item>;
    }
    async function mutate(
      id: string,
      path: string,
      body: Record<string, unknown> = {},
      actor = owner,
      method = "POST",
    ) {
      return req(
        tasks + "/" + id + path,
        { version: (await get(id)).version, ...body },
        actor,
        method,
      );
    }
    async function ok(res: Response) {
      assert.ok(
        [200, 201].includes(res.status),
        `Expected mutation success, got ${res.status}: ${await (res.ok ? Promise.resolve("") : res.text())}`,
      );
      return res.json() as Promise<Item>;
    }
    async function transition(
      id: string,
      status: string,
      fields: Record<string, unknown> = {},
      actor = owner,
    ) {
      return ok(await mutate(id, "/transition", { status, ...fields }, actor));
    }
    assert.equal((await cfg()).statuses.length, 5);
    const todo = (await cfg()).statuses.find((x) => x.category === "TODO")!;
    assert.equal(
      (
        await req(
          configuration + "/statuses/" + todo.id,
          { version: todo.version },
          owner,
          "DELETE",
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await req(
          configuration + "/statuses",
          { name: "Designing", category: "IN_PROGRESS", color: "#336699" },
          manager,
        )
      ).status,
      201,
    );
    const designing = (await cfg()).statuses.find(
      (s) => s.name === "Designing",
    )!;
    assert.equal(
      (
        await req(
          configuration + "/statuses",
          { name: "Denied", category: "TODO" },
          member,
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          configuration + "/statuses/" + designing.id,
          { version: designing.version, category: "DONE" },
          owner,
          "PATCH",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await req(
          configuration + "/labels",
          { name: "Release", color: "#ff6600" },
          projectOwner,
        )
      ).status,
      201,
    );
    const label = (await cfg()).labels[0]!;
    assert.equal(
      (await req(configuration + "/labels", { name: "Release" })).status,
      409,
    );
    assert.equal(
      (await req(configuration + "/labels", { name: "Denied" }, viewer)).status,
      403,
    );
    assert.equal((await req(configuration, undefined, outside)).status, 404);
    let task = await create("Member work", { estimatedMinutes: 90 }, member);
    assert.ok(task.canEdit);
    assert.equal(task.canManage, false);
    assert.equal(
      (await req(tasks, { title: "Invalid estimate", estimatedMinutes: -1 }))
        .status,
      400,
    );
    assert.equal(
      (
        await req(tasks, {
          title: "Initial status bypass",
          workflowStatusId: designing.id,
        })
      ).status,
      400,
    );
    task = await ok(
      await mutate(task.id, "/labels", { labelIds: [label.id] }, member),
    );
    assert.equal(task.labels.length, 1);
    assert.equal(
      (await mutate(task.id, "/labels", { labelIds: [randomUUID()] }, member))
        .status,
      400,
    );
    const stale = task.version;
    assert.equal(
      (
        await req(
          configuration + "/labels/" + label.id,
          { version: label.version, name: "Release v2" },
          owner,
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal((await get(task.id)).version, stale + 1);
    assert.equal(
      (
        await req(
          tasks + "/" + task.id,
          { version: stale, title: "Stale" },
          member,
          "PATCH",
        )
      ).status,
      409,
    );
    for (const path of ["/parent", "/dependencies", "/checklists"]) {
      assert.equal((await mutate(task.id, path)).status, 404);
    }
    assert.equal(
      (await req(tasks, { title: "Removed hierarchy", parentId: task.id }))
        .status,
      400,
    );
    assert.equal((await req(tasks + "?parentId=root")).status, 400);
    const independent = await create("Independent task");
    assert.equal(independent.progress, 0);
    assert.equal("parentId" in independent, false);
    assert.equal("checklists" in independent, false);
    assert.equal("predecessors" in independent, false);
    await transition(independent.id, "IN_PROGRESS");
    await transition(independent.id, "DONE");
    await transition(independent.id, "TODO");
    await ok(await mutate(independent.id, "", {}, owner, "DELETE"));
    await ok(await mutate(independent.id, "/restore"));
    const otherResponse = await req(projects, {
      name: "Other advanced project",
    });
    assert.equal(otherResponse.status, 201);
    const otherProject = (await otherResponse.json()) as { id: string };
    const otherTasks = projects + "/" + otherProject.id + "/tasks",
      otherConfig = projects + "/" + otherProject.id + "/task-configuration";
    const foreignTaskResponse = await req(otherTasks, { title: "Other task" });
    assert.equal(foreignTaskResponse.status, 201);
    const foreignTask = (await foreignTaskResponse.json()) as Item;
    assert.equal(
      (await mutate(independent.id, "/move", { projectId: otherProject.id }))
        .status,
      201,
    );
    assert.equal((await req(otherTasks + "/" + independent.id)).status, 200);

    assert.equal(
      (await mutate(task.id, "/move", { projectId: otherProject.id })).status,
      409,
    );
    assert.equal(
      (
        await req(
          `/workspaces/${wids[5]}/projects/${project.id}/tasks/${task.id}/labels`,
          { version: task.version, labelIds: [] },
          outside,
        )
      ).status,
      404,
    );
    const foreignStatus = (await cfg(otherConfig)).statuses.find(
      (s) => s.category === "IN_PROGRESS",
    )!;
    assert.equal(
      (
        await mutate(task.id, "/transition", {
          status: "IN_PROGRESS",
          workflowStatusId: foreignStatus.id,
        })
      ).status,
      400,
    );
    task = await transition(
      task.id,
      "IN_PROGRESS",
      { workflowStatusId: designing.id },
      member,
    );
    assert.equal(task.workflowStatusId, designing.id);
    assert.equal(
      (
        await req(
          configuration + "/statuses/" + designing.id,
          { version: designing.version },
          owner,
          "DELETE",
        )
      ).status,
      409,
    );
    assert.equal(
      (await mutate(task.id, "/transition", { status: "DONE" }, member)).status,
      403,
    );
    await transition(task.id, "IN_REVIEW", {}, member);
    assert.equal(
      (await mutate(task.id, "/transition", { status: "DONE" }, member)).status,
      403,
    );
    task = await transition(task.id, "DONE", {}, projectOwner);
    assert.equal(task.progress, 100);
    const list = await req(
      tasks +
        `?labelId=${label.id}&sort=estimatedMinutes&direction=desc&effortMin=60`,
    );
    assert.equal(list.status, 200);
    assert.deepEqual(
      ((await list.json()) as { items: Item[] }).items.map((t) => t.id),
      [task.id],
    );
    assert.equal((await req(tasks + "?sort=passwordHash")).status, 400);
    assert.equal((await req(tasks + "?effortMin=100&effortMax=1")).status, 400);
    const card = await create("Kanban source");
    const anchor = await create("Kanban anchor");
    await ok(await mutate(anchor.id, "/transition", { status: "IN_PROGRESS" }));
    assert.equal(
      (
        await mutate(card.id, "/transition", {
          status: "IN_PROGRESS",
          beforeId: foreignTask.id,
        })
      ).status,
      400,
    );
    assert.equal((await get(card.id)).status, "TODO");
    const movedCard = await ok(
      await mutate(card.id, "/transition", {
        status: "IN_PROGRESS",
        beforeId: anchor.id,
      }),
    );
    assert.equal(movedCard.status, "IN_PROGRESS");
    const orderedCards = await req(tasks + "?status=IN_PROGRESS&sort=position");
    assert.equal(orderedCards.status, 200);
    const orderedIds = (
      (await orderedCards.json()) as { items: Item[] }
    ).items.map(({ id }) => id);
    assert.ok(orderedIds.includes(card.id) && orderedIds.includes(anchor.id));
    assert.equal(
      orderedIds.indexOf(card.id) + 1,
      orderedIds.indexOf(anchor.id),
    );
    const span = await create("Calendar span", {
      startAt: "2030-01-01T17:00:00Z",
      dueAt: "2030-01-05T16:59:59.999Z",
    });
    const point = await create("Calendar point", {
      dueAt: "2030-01-04T16:59:59.999Z",
    });
    await create("Calendar outside", { startAt: "2030-01-04T17:00:00Z" });
    const calendar = new URLSearchParams({
      search: "Calendar",
      calendarFrom: "2030-01-03T17:00:00Z",
      calendarTo: "2030-01-04T16:59:59.999Z",
    });
    const calendarResponse = await req(tasks + "?" + calendar);
    assert.equal(calendarResponse.status, 200);
    const calendarItems = ((await calendarResponse.json()) as { items: Item[] })
      .items;
    assert.deepEqual(
      new Set(calendarItems.map((item) => item.id)),
      new Set([span.id, point.id]),
    );
    calendar.delete("calendarTo");
    assert.equal((await req(tasks + "?" + calendar)).status, 400);
    const unscheduled = await create("Gantt unscheduled");
    await create("Gantt scheduled", { dueAt: "2030-01-04T16:59:59.999Z" });
    const ganttResponse = await req(tasks + "?search=Gantt&unscheduled=true");
    assert.equal(ganttResponse.status, 200);
    assert.deepEqual(
      ((await ganttResponse.json()) as { items: Item[] }).items.map(
        (item) => item.id,
      ),
      [unscheduled.id],
    );
    const conflictingGantt = await req(
      tasks +
        "?" +
        new URLSearchParams({
          search: "Gantt",
          unscheduled: "true",
          dueAfter: "2030-01-01T17:00:00Z",
        }),
    );
    assert.equal(conflictingGantt.status, 200);
    assert.equal(
      ((await conflictingGantt.json()) as { total: number }).total,
      0,
    );
    const bulkA = await create("Bulk A");
    const bulkB = await create("Bulk B");
    const rows = [bulkA, bulkB].map(({ id, version }) => ({ id, version }));
    assert.equal(
      (await req(tasks + "/bulk", { rows, priority: "HIGH" }, viewer)).status,
      403,
    );
    assert.equal(
      (
        await req(tasks + "/bulk", {
          rows: [rows[0], { ...rows[1]!, version: bulkB.version + 1 }],
          priority: "HIGH",
        })
      ).status,
      409,
    );
    assert.equal((await get(bulkA.id)).version, bulkA.version);
    assert.equal(
      (
        await req(tasks + "/bulk", {
          rows: [rows[0], { id: foreignTask.id, version: foreignTask.version }],
          priority: "HIGH",
        })
      ).status,
      404,
    );
    assert.equal((await get(bulkA.id)).version, bulkA.version);
    const bulkResult = await req(tasks + "/bulk", {
      rows,
      priority: "HIGH",
      assigneeIds: [],
    });
    assert.equal(bulkResult.status, 201);
    assert.deepEqual(await bulkResult.json(), { count: 2 });
    for (const row of rows) {
      const updated = await db.task.findUniqueOrThrow({
        where: { id: row.id },
      });
      assert.equal(updated.priority, "HIGH");
      assert.equal(updated.version, row.version + 1);
    }
    const assignedBulk = await req(tasks + "/bulk", {
      rows: rows.map((row) => ({ id: row.id, version: row.version + 1 })),
      assigneeIds: [projectOwner.id],
    });
    assert.equal(assignedBulk.status, 201);
    for (const row of rows)
      assert.equal(
        await db.taskAssignee.count({
          where: { taskId: row.id, userId: projectOwner.id, workspaceId: wid },
        }),
        1,
      );
    const loose = await create("Delete and restore");
    await ok(await mutate(loose.id, "", {}, owner, "DELETE"));
    assert.equal(
      (await mutate(loose.id, "/checklists", { name: "Deleted" })).status,
      404,
    );
    await ok(await mutate(loose.id, "/restore"));
    await assert.rejects(
      db.task.update({
        where: { id: loose.id },
        data: { status: "DONE", completedAt: new Date() },
      }),
    );
    const labelNow = (await cfg()).labels.find((l) => l.id === label.id)!;
    const beforeDelete = await get(task.id);
    assert.equal(
      (
        await req(
          configuration + "/labels/" + label.id,
          { version: labelNow.version },
          owner,
          "DELETE",
        )
      ).status,
      200,
    );
    assert.equal((await get(task.id)).version, beforeDelete.version + 1);
    assert.equal((await get(task.id)).labels.length, 0);
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const todayStart = new Date(`${today}T00:00:00+07:00`);
    const todayDue = new Date(
      todayStart.getTime() + 86400000 - 1000,
    ).toISOString();
    const oldDue = new Date(todayStart.getTime() - 1000).toISOString();
    const laterDue = new Date(
      todayStart.getTime() + 3 * 86400000,
    ).toISOString();
    await create("Personal today", {
      assigneeIds: [projectOwner.id],
      dueAt: todayDue,
    });
    await create("Personal overdue", {
      assigneeIds: [projectOwner.id],
      dueAt: oldDue,
    });
    await create("Personal upcoming", {
      assigneeIds: [projectOwner.id],
      dueAt: laterDue,
    });
    await create("Personal start only", {
      assigneeIds: [projectOwner.id],
      startAt: todayStart.toISOString(),
    });
    const completed = await create("Personal completed", {
      assigneeIds: [projectOwner.id],
    });
    const doneStatus = (await cfg()).statuses.find(
      (x) => x.category === "DONE",
    )!;
    await db.task.update({
      where: { id: completed.id },
      data: {
        status: "DONE",
        workflowStatusId: doneStatus.id,
        completedAt: new Date(),
      },
    });
    const personalTasks = root + "/my-tasks";
    const personalList = await req(personalTasks, undefined, projectOwner);
    assert.equal(personalList.status, 200);
    const personalPage = (await personalList.json()) as {
      total: number;
      counts: Record<string, number>;
    };
    assert.equal(personalPage.total, 7);
    assert.deepEqual(personalPage.counts, {
      all: 7,
      today: 1,
      upcoming: 1,
      overdue: 1,
      unscheduled: 3,
      completed: 1,
    });
    for (const view of [
      "today",
      "upcoming",
      "overdue",
      "completed",
      "unscheduled",
    ])
      assert.equal(
        (
          (await (
            await req(personalTasks + "?view=" + view, undefined, projectOwner)
          ).json()) as { total: number }
        ).total,
        view === "unscheduled" ? 3 : 1,
      );
    const viewsPath = root + "/my-task-views";
    const viewSettings = {
      ...defaultPersonalTaskSettings,
      view: "today",
      groupBy: "project",
      rootOnly: true,
      effortMin: 30,
    };
    assert.equal(
      (
        await req(
          viewsPath,
          { name: "Invalid", settings: { ...viewSettings, role: "OWNER" } },
          projectOwner,
        )
      ).status,
      400,
    );
    const savedResponse = await req(
      viewsPath,
      { name: "My focus", settings: viewSettings },
      projectOwner,
    );
    assert.equal(savedResponse.status, 201);
    const saved = (await savedResponse.json()) as { id: string };
    assert.equal(
      (await req(viewsPath + "/" + saved.id, undefined, manager, "DELETE"))
        .status,
      404,
    );
    assert.equal((await req(viewsPath, undefined, outside)).status, 404);
    assert.equal(
      (
        await req(
          viewsPath + "/preference",
          { settings: viewSettings, activeViewId: saved.id },
          manager,
          "PUT",
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await req(
          viewsPath + "/preference",
          { settings: viewSettings, activeViewId: saved.id },
          projectOwner,
          "PUT",
        )
      ).status,
      200,
    );
    const ownedViews = (await (
      await req(viewsPath, undefined, projectOwner)
    ).json()) as {
      views: { id: string }[];
      preference: {
        activeViewId: string;
        settings: { view: string; effortMin: number };
      };
    };
    assert.equal(ownedViews.views.length, 1);
    assert.equal(ownedViews.preference.activeViewId, saved.id);
    assert.equal(ownedViews.preference.settings.view, "today");
    assert.equal("rootOnly" in ownedViews.preference.settings, false);
    assert.equal(ownedViews.preference.settings.effortMin, 30);
    assert.equal(
      (
        await req(
          viewsPath + "/" + saved.id,
          { name: "Renamed" },
          projectOwner,
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal(
      (await req(viewsPath + "/" + saved.id, undefined, projectOwner, "DELETE"))
        .status,
      200,
    );
    assert.equal(
      (
        (await (await req(viewsPath, undefined, projectOwner)).json()) as {
          preference: { activeViewId: null };
        }
      ).preference.activeViewId,
      null,
    );
    assert.equal(
      (await req(viewsPath + "/preference", undefined, projectOwner, "DELETE"))
        .status,
      200,
    );
    console.log(
      "PASS: personal task Vietnam date buckets/counts and saved-view validation, ownership, persistence, rename, delete and reset",
    );
    const currentProject = await db.project.findUniqueOrThrow({
      where: { id: project.id },
    });
    assert.equal(
      (await req(pbase + "/archive", { version: currentProject.version }))
        .status,
      201,
    );
    assert.equal(
      (await mutate(loose.id, "/labels", { labelIds: [] })).status,
      409,
    );
    console.log(
      "PASS: task configuration, labels, effort/filter/sort/pagination, workflow approval policy, removed relation endpoints, archived/deleted restrictions and tenant isolation",
    );
  } finally {
    await db.workspace.deleteMany({ where: { id: { in: wids } } });
    await db.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await app.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
