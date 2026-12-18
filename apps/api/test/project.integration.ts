import "reflect-metadata";
import assert from "node:assert/strict";
import { AttachmentService } from "../src/attachment.service";
import { PrivateStorageService } from "../src/private-storage.service";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
config({ path: "../../.env", quiet: true });
type Project = {
  id: string;
  ownerId: string;
  version: number;
  status: string;
  progress: number;
  taskCount: number;
  archivedAt: string | null;
};
async function run() {
  if (process.env.NODE_ENV === "production")
    throw new Error("No production tests");
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated _test DB required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const base = (await app.getUrl()) + "/api",
    db = app.get(PrismaService),
    suffix = randomUUID();
  const users: string[] = [],
    workspaces: string[] = [];
  async function req(
    path: string,
    token: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) {
    return fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: env.WEB_ORIGIN,
        Authorization: "Bearer " + token,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function register(index: number) {
    const email = `project-${index}-${suffix}@example.test`;
    const response = await req("/auth/register", "", {
      email,
      password: "test-password-12345",
      name: "Project QA " + index,
      workspaceName: "Project QA " + index,
    });
    assert.equal(response.status, 201);
    const { accessToken } = (await response.json()) as { accessToken: string };
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    users.push(user.id);
    workspaces.push(
      (await db.membership.findFirstOrThrow({ where: { userId: user.id } }))
        .workspaceId,
    );
    return { user, token: accessToken };
  }
  try {
    const owner = await register(0),
      manager = await register(1),
      member = await register(2),
      viewer = await register(3),
      outsider = await register(4);
    const wid = workspaces[0]!,
      root = "/workspaces/" + wid,
      projects = root + "/projects";
    for (const [p, role] of [
      [manager, "MANAGER"],
      [member, "MEMBER"],
      [viewer, "VIEWER"],
    ] as const)
      await db.membership.create({
        data: { workspaceId: wid, userId: p.user.id, role },
      });
    assert.equal(
      (await req(projects, viewer.token, { name: "Denied" })).status,
      403,
    );
    assert.equal(
      (await req(projects, member.token, { name: "Denied" })).status,
      403,
    );
    assert.equal(
      (
        await req(projects, owner.token, {
          name: "Invalid owner",
          ownerId: viewer.user.id,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(projects, owner.token, {
          name: "Invalid owner",
          ownerId: outsider.user.id,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await req(projects, owner.token, {
          name: "Invalid dates",
          startAt: "2027-02-01T00:00:00Z",
          dueAt: "2027-01-01T00:00:00Z",
        })
      ).status,
      400,
    );
    const created = await req(projects, owner.token, {
      name: "Private plan",
      description: "Private project",
      visibility: "PRIVATE",
      priority: "HIGH",
    });
    assert.equal(created.status, 201);
    let p = (await created.json()) as Project;
    const path = projects + "/" + p.id;
    const get = async (token = owner.token) => {
      const response = await req(path, token);
      assert.equal(response.status, 200);
      return response.json() as Promise<Project>;
    };
    p = await get();
    assert.equal(p.progress, 0);
    assert.equal(p.taskCount, 0);
    assert.equal((await req(path, member.token)).status, 404);
    assert.equal((await req(path, member.token)).status, 404);
    assert.equal((await req(path, viewer.token)).status, 404);
    assert.equal((await req(path, manager.token)).status, 200);
    const privateList = await req(projects + "?search=Private", member.token);
    assert.equal(((await privateList.json()) as { total: number }).total, 0);
    const privateDashboard = await req(root + "/dashboard", member.token);
    const privateStats = (await privateDashboard.json()) as {
      projects: number;
      tasks: number;
      activity: { action: string }[];
    };
    assert.equal(privateStats.projects, 0);
    assert.equal(privateStats.tasks, 0);
    assert.equal(
      privateStats.activity.some((a) => a.action.startsWith("project.")),
      false,
    );
    assert.equal(
      (
        await req(path + "/members", owner.token, {
          version: p.version,
          userId: member.user.id,
        })
      ).status,
      201,
    );
    p = await get();
    assert.equal((await req(path, member.token)).status, 200);
    assert.equal(
      (
        await req(
          path,
          member.token,
          { version: p.version, name: "Denied" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(path + "/members", owner.token, {
          version: p.version,
          userId: viewer.user.id,
        })
      ).status,
      201,
    );
    p = await get();
    assert.equal((await req(path, viewer.token)).status, 200);
    type Person = {
      userId: string;
      membership: { user: { email?: string } };
    };
    for (const [account, seesAll] of [
      [owner, true],
      [member, false],
      [viewer, false],
    ] as const) {
      const detail = (await (await req(path, account.token)).json()) as {
        members: Person[];
      };
      const listed = (await (
        await req(path + "/members", account.token)
      ).json()) as Person[];
      assert.ok(detail.members.length > 1 && listed.length > 1);
      for (const person of [...detail.members, ...listed])
        assert.equal(
          "email" in person.membership.user,
          seesAll || person.userId === account.user.id,
        );
    }
    assert.equal(
      (
        await req(
          path,
          viewer.token,
          { version: p.version, name: "Denied" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(path + "/transfer-ownership", owner.token, {
          version: p.version,
          userId: member.user.id,
        })
      ).status,
      201,
    );
    p = await get();
    assert.equal(p.ownerId, member.user.id);
    assert.equal(
      (
        await req(
          root + "/members/" + member.user.id,
          owner.token,
          { role: "VIEWER" },
          "PATCH",
        )
      ).status,
      409,
    );
    assert.equal(
      (
        await req(
          root + "/members/" + member.user.id,
          owner.token,
          undefined,
          "DELETE",
        )
      ).status,
      409,
    );
    assert.equal((await req(root + "/leave", member.token, {})).status, 409);
    assert.equal(
      (
        await req(path + "/transfer-ownership", member.token, {
          version: p.version,
          userId: manager.user.id,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          path,
          member.token,
          { version: p.version, status: "COMPLETED" },
          "PATCH",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await req(
          path,
          member.token,
          {
            version: p.version,
            status: "ACTIVE",
            startAt: "2027-01-01T00:00:00Z",
            dueAt: "2027-02-01T23:59:59Z",
          },
          "PATCH",
        )
      ).status,
      200,
    );
    p = await get();
    const updates = await Promise.all([
      req(
        path,
        member.token,
        { version: p.version, name: "Edited private plan" },
        "PATCH",
      ),
      req(
        path,
        manager.token,
        { version: p.version, description: "Concurrent edit" },
        "PATCH",
      ),
    ]);
    assert.deepEqual(updates.map((r) => r.status).sort(), [200, 409]);
    p = await get();
    assert.equal(
      (
        await req(
          path,
          owner.token,
          { version: p.version, dueAt: "2026-01-01T00:00:00Z" },
          "PATCH",
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await req(
          path,
          owner.token,
          { version: p.version, workspaceId: workspaces[1] },
          "PATCH",
        )
      ).status,
      400,
    );
    const milestone = await req(path + "/milestones", member.token, {
      name: "Release",
      description: "Milestone",
      dueAt: "2027-02-01T23:59:59Z",
    });
    assert.equal(milestone.status, 201);
    const ms = (await milestone.json()) as { id: string; version: number };
    assert.equal(
      (
        await req(
          path + `/milestones/${ms.id}`,
          viewer.token,
          { version: ms.version, completed: true },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          path + `/milestones/${ms.id}`,
          member.token,
          { version: ms.version, completed: true },
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await req(
          path + `/milestones/${ms.id}`,
          member.token,
          { version: ms.version, name: "Stale" },
          "PATCH",
        )
      ).status,
      409,
    );
    await db.task.createMany({
      data: [
        {
          workspaceId: wid,
          projectId: p.id,
          title: "Done",
          workflowStatusId: (
            await db.projectTaskStatus.findFirstOrThrow({
              where: {
                projectId: p.id,
                workspaceId: wid,
                category: "DONE",
                isDefault: true,
              },
            })
          ).id,
          status: "DONE",
          completedAt: new Date(),
        },
        {
          workspaceId: wid,
          projectId: p.id,
          title: "Open 1",
          workflowStatusId: (
            await db.projectTaskStatus.findFirstOrThrow({
              where: {
                projectId: p.id,
                workspaceId: wid,
                category: "TODO",
                isDefault: true,
              },
            })
          ).id,
        },
        {
          workspaceId: wid,
          projectId: p.id,
          title: "Open 2",
          workflowStatusId: (
            await db.projectTaskStatus.findFirstOrThrow({
              where: {
                projectId: p.id,
                workspaceId: wid,
                category: "TODO",
                isDefault: true,
              },
            })
          ).id,
        },
      ],
    });
    p = await get();
    assert.equal(p.progress, 33);
    assert.equal(p.taskCount, 3);
    const listProgress = await req(projects + "?priority=HIGH", owner.token);
    assert.equal(
      ((await listProgress.json()) as { items: Project[] }).items[0]!.progress,
      33,
    );
    const dashboard = await req(root + "/dashboard", member.token);
    assert.equal(((await dashboard.json()) as { tasks: number }).tasks, 3);
    const archived = await req(path + "/archive", member.token, {
      version: p.version,
    });
    assert.equal(archived.status, 201);
    p = await get();
    assert.ok(p.archivedAt);
    assert.equal(
      (
        await req(
          path,
          member.token,
          { version: p.version, name: "Archived edit" },
          "PATCH",
        )
      ).status,
      409,
    );
    assert.equal(
      (await req(path + "/milestones", member.token, { name: "No" })).status,
      409,
    );
    assert.equal(
      ((await (await req(projects, owner.token)).json()) as { total: number })
        .total,
      0,
    );
    assert.equal(
      (
        (await (await req(root + "/dashboard", member.token)).json()) as {
          tasks: number;
        }
      ).tasks,
      0,
    );
    assert.equal(
      (await req(path + "/restore", member.token, { version: p.version }))
        .status,
      201,
    );
    p = await get();
    assert.equal(p.status, "ACTIVE");
    assert.equal(p.taskCount, 3);
    const second = await req(projects, manager.token, {
      name: "Public project",
    });
    assert.equal(second.status, 201);
    const sibling = (await second.json()) as Project;
    assert.equal(
      (
        await req(
          projects + `/${sibling.id}/milestones/${ms.id}`,
          owner.token,
          { version: 2, name: "Wrong parent" },
          "PATCH",
        )
      ).status,
      404,
    );
    assert.equal(
      (await req(projects + "/" + sibling.id, viewer.token)).status,
      200,
    );
    assert.equal(
      (await req(projects + "?pageSize=101", owner.token)).status,
      400,
    );
    assert.equal(
      (await req(projects + "?sort=untrusted", owner.token)).status,
      400,
    );
    const firstPage = (await (
      await req(projects + "?pageSize=1&page=1", owner.token)
    ).json()) as { items: Project[]; total: number };
    const secondPage = (await (
      await req(projects + "?pageSize=1&page=2", owner.token)
    ).json()) as { items: Project[] };
    assert.equal(firstPage.total, 2);
    assert.notEqual(firstPage.items[0]!.id, secondPage.items[0]!.id);
    for (const [url, body, method] of [
      [path, undefined, "GET"],
      [path, { version: p.version, name: "Cross" }, "PATCH"],
      [path + "/archive", { version: p.version }, "POST"],
      [
        path + "/members",
        { version: p.version, userId: outsider.user.id },
        "POST",
      ],
      [path + "/milestones", { name: "Cross" }, "POST"],
    ] as const)
      assert.equal((await req(url, outsider.token, body, method)).status, 404);
    assert.equal(
      (
        await req(
          `/workspaces/${workspaces[4]}/projects/${p.id}`,
          outsider.token,
        )
      ).status,
      404,
    );
    await assert.rejects(
      db.projectMember.create({
        data: {
          projectId: p.id,
          workspaceId: workspaces[4]!,
          userId: outsider.user.id,
        },
      }),
      (e) =>
        typeof e === "object" &&
        e !== null &&
        "code" in e &&
        e.code === "P2003",
    );
    assert.equal(
      (
        await req(
          path + `/members/${viewer.user.id}`,
          owner.token,
          { version: p.version },
          "DELETE",
        )
      ).status,
      200,
    );
    p = await get();
    assert.equal((await req(path, viewer.token)).status, 404);
    assert.equal(
      (
        await req(path + "/transfer-ownership", owner.token, {
          version: p.version,
          userId: owner.user.id,
        })
      ).status,
      201,
    );
    p = await get();
    assert.equal(
      (
        await req(
          root + "/members/" + member.user.id,
          owner.token,
          undefined,
          "DELETE",
        )
      ).status,
      200,
    );
    assert.equal((await req(path, member.token)).status, 404);
    assert.equal(
      (
        await req(
          path + `/milestones/${ms.id}`,
          owner.token,
          { version: 2 },
          "DELETE",
        )
      ).status,
      200,
    );
    assert.equal(
      await db.milestone.count({
        where: { id: ms.id, workspaceId: wid, projectId: p.id },
      }),
      0,
    );
    assert.equal((await req(path, member.token)).status, 404);
    assert.equal(
      (await req(path, owner.token, { version: p.version }, "DELETE")).status,
      200,
    );
    p = await get();
    assert.ok(p.archivedAt);
    assert.equal(
      await db.task.count({ where: { projectId: p.id, workspaceId: wid } }),
      3,
    );
    const deletionResponse = await req(projects, manager.token, {
      name: "Creator-owned deletion",
      ownerId: owner.user.id,
    });
    assert.equal(deletionResponse.status, 201);
    const deletionProject = (await deletionResponse.json()) as Project;
    const deletionPath = `${projects}/${deletionProject.id}`;
    const deletionBody = {
      version: deletionProject.version,
      name: "Creator-owned deletion",
    };
    assert.equal(
      (await req(deletionPath + "/purge", member.token, deletionBody)).status,
      404,
    );
    await db.membership.create({
      data: { workspaceId: wid, userId: member.user.id, role: "MEMBER" },
    });
    assert.equal(
      (await req(deletionPath + "/purge", owner.token, deletionBody)).status,
      403,
    );
    assert.equal(
      (await req(deletionPath + "/purge", member.token, deletionBody)).status,
      403,
    );
    assert.equal(
      (await req(deletionPath + "/purge", viewer.token, deletionBody)).status,
      403,
    );
    assert.equal(
      (await req(deletionPath + "/purge", outsider.token, deletionBody)).status,
      404,
    );
    assert.equal(
      (
        await req(
          `/workspaces/${workspaces[4]}/projects/${deletionProject.id}/purge`,
          outsider.token,
          deletionBody,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await req(deletionPath + "/purge", manager.token, {
          ...deletionBody,
          name: "Wrong project",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(deletionPath + "/purge", manager.token, {
          ...deletionBody,
          version: 999,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        (await (await req(deletionPath, owner.token)).json()) as {
          canDelete: boolean;
        }
      ).canDelete,
      false,
    );
    assert.equal(
      (
        (await (await req(deletionPath, manager.token)).json()) as {
          canDelete: boolean;
        }
      ).canDelete,
      true,
    );
    const workflow = await db.projectTaskStatus.findFirstOrThrow({
      where: {
        workspaceId: wid,
        projectId: deletionProject.id,
        category: "TODO",
        isDefault: true,
      },
    });
    const deletionTask = await db.task.create({
      data: {
        workspaceId: wid,
        projectId: deletionProject.id,
        title: "Delete children",
        workflowStatusId: workflow.id,
      },
    });
    const storage = app.get(PrivateStorageService);
    const storageKey = storage.newKey();
    await storage.put(
      storageKey,
      Buffer.from("Project attachment"),
      "text/plain",
    );
    await db.taskAttachment.create({
      data: {
        workspaceId: wid,
        projectId: deletionProject.id,
        taskId: deletionTask.id,
        uploaderId: manager.user.id,
        storageKey,
        fileName: "project.txt",
        mimeType: "text/plain",
        size: 18,
        sha256: "0".repeat(64),
        status: "READY",
      },
    });
    const remove = storage.remove.bind(storage);
    storage.remove = async () => {
      throw new Error("Synthetic storage outage");
    };
    try {
      assert.equal(
        (await req(deletionPath + "/purge", manager.token, deletionBody))
          .status,
        201,
      );
      assert.equal(
        await db.project.count({ where: { id: deletionProject.id } }),
        0,
      );
      assert.equal(await db.task.count({ where: { id: deletionTask.id } }), 0);
      assert.equal(await db.taskAttachment.count({ where: { storageKey } }), 0);
      assert.equal(
        await db.storageCleanup.count({
          where: { workspaceId: wid, storageKey },
        }),
        1,
      );
    } finally {
      storage.remove = remove;
    }
    await app.get(AttachmentService).reconcile();
    assert.equal(await db.storageCleanup.count({ where: { storageKey } }), 0);
    await assert.rejects(() => storage.get(storageKey));
    assert.equal(
      (await req(deletionPath + "/purge", manager.token, deletionBody)).status,
      404,
    );
    assert.equal(
      (
        await req(path + "/purge", owner.token, {
          version: p.version,
          name: (await db.project.findUniqueOrThrow({ where: { id: p.id } }))
            .name,
        })
      ).status,
      201,
    );
    assert.equal(
      await db.task.count({ where: { workspaceId: wid, projectId: p.id } }),
      0,
    );
    let limited = false;
    for (let attempt = 0; attempt < 301; attempt++) {
      const response = await req(projects, owner.token);
      if (response.status === 429) {
        limited = true;
        break;
      }
      assert.equal(response.status, 200);
    }
    assert.equal(
      limited,
      true,
      "Workspace reads must retain the 300-request account budget",
    );
    assert.equal(
      (await req(projects, manager.token)).status,
      200,
      "Another account on the same IP must have its own workspace budget",
    );
    console.log(
      "PASS: creator-only permanent project deletion, assigned-owner/member/viewer denial, tenant isolation, exact name/version, replay denial, cascading tasks and attachments, durable storage outage cleanup",
    );
    console.log(
      "PASS: project CRUD/archive/restore preserves tasks, private visibility across list/detail/dashboard/audit, project owner/member policy and protection, milestones CRUD/version/parent scope, status/date validation, concurrent optimistic edits, bounded stable search/filter/pagination, cross-workspace API and composite FK denials",
    );
  } finally {
    await db.workspace.deleteMany({ where: { id: { in: workspaces } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
