import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
import { PrivateStorageService } from "../src/private-storage.service";
config({ path: "../../.env", quiet: true });
type Item = {
  id: string;
  workspaceId: string;
  projectId: string;
  title: string;
  status: string;
  version: number;
  position: number;
  completedAt: string | null;
  hiddenFromKanban: boolean;
  deletedAt: string | null;
  overdue: boolean;
  commentCount: number;
  attachmentCount: number;
  assignees: { userId: string }[];
};
type Project = {
  id: string;
  version: number;
  taskCount: number;
  completedCount: number;
  progress: number;
};
async function run() {
  if (process.env.NODE_ENV === "production")
    throw new Error("No production tests");
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated _test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const base = (await app.getUrl()) + "/api",
    db = app.get(PrismaService),
    suffix = randomUUID();
  const users: string[] = [],
    wids: string[] = [];
  let attachmentKey: string | null = null;
  async function req(
    path: string,
    token: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
    extra: Record<string, string> = {},
  ) {
    return fetch(base + path, {
      method,
      headers: {
        ...extra,
        "Content-Type": "application/json",
        Origin: env.WEB_ORIGIN,
        Authorization: "Bearer " + token,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function upload(
    path: string,
    token: string,
    name: string,
    bytes: Buffer,
  ) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)]), name);
    return fetch(base + path, {
      method: "POST",
      headers: { Origin: env.WEB_ORIGIN, Authorization: "Bearer " + token },
      body: form,
    });
  }
  async function register(i: number) {
    const email = `task-${i}-${suffix}@example.test`;
    const res = await req("/auth/register", "", {
      email,
      password: "test-password-12345",
      name: "Task QA " + i,
      workspaceName: "Task QA " + i,
    });
    assert.equal(res.status, 201);
    const { accessToken } = (await res.json()) as { accessToken: string };
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    users.push(user.id);
    wids.push(
      (await db.membership.findFirstOrThrow({ where: { userId: user.id } }))
        .workspaceId,
    );
    return { user, token: accessToken };
  }
  try {
    const owner = await register(0),
      member = await register(1),
      second = await register(2),
      viewer = await register(3),
      outside = await register(4);
    const wid = wids[0]!,
      root = `/workspaces/${wid}`,
      projects = root + "/projects";
    for (const [person, role] of [
      [member, "MEMBER"],
      [second, "MEMBER"],
      [viewer, "VIEWER"],
    ] as const)
      await db.membership.create({
        data: { workspaceId: wid, userId: person.user.id, role },
      });
    async function makeProject(name: string) {
      const res = await req(projects, owner.token, {
        name,
        visibility: "PRIVATE",
      });
      assert.equal(res.status, 201);
      return res.json() as Promise<Project>;
    }
    const source = await makeProject("Task source"),
      destination = await makeProject("Task destination");
    const sourcePath = projects + "/" + source.id,
      targetPath = projects + "/" + destination.id;
    async function addMember(pid: string, uid: string) {
      const p = (await (
        await req(projects + "/" + pid, owner.token)
      ).json()) as Project;
      assert.equal(
        (
          await req(projects + `/${pid}/members`, owner.token, {
            version: p.version,
            userId: uid,
          })
        ).status,
        201,
      );
    }
    for (const person of [member, second, viewer])
      await addMember(source.id, person.user.id);
    const tasks = sourcePath + "/tasks";
    async function create(
      title: string,
      body: Record<string, unknown> = {},
      token = owner.token,
    ) {
      const res = await req(tasks, token, { title, ...body });
      assert.equal(res.status, 201);
      return res.json() as Promise<Item>;
    }
    async function get(path: string, token = owner.token) {
      const res = await req(path, token);
      assert.equal(res.status, 200);
      return res.json() as Promise<Item>;
    }
    let main = await create("Main task", {
      assigneeIds: [member.user.id],
      dueAt: "2020-01-01T23:59:59Z",
      priority: "HIGH",
    });
    const mainPath = tasks + "/" + main.id;
    const comments = mainPath + "/comments";
    const attachments = mainPath + "/attachments";
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    assert.equal(
      (await upload(attachments, viewer.token, "image.png", png)).status,
      403,
    );
    assert.equal(
      (await upload(attachments, outside.token, "image.png", png)).status,
      404,
    );
    assert.equal(
      (await upload(attachments, owner.token, "image.html", png)).status,
      400,
    );
    assert.equal(
      (
        await upload(
          attachments,
          owner.token,
          "page.txt",
          Buffer.from("<script>x</script>"),
        )
      ).status,
      400,
    );
    const uploaded = await upload(attachments, owner.token, "image.png", png);
    assert.equal(uploaded.status, 201);
    const attachment = (await uploaded.json()) as { id: string };
    attachmentKey = (
      await db.taskAttachment.findUniqueOrThrow({
        where: { id: attachment.id },
      })
    ).storageKey;
    assert.equal((await get(mainPath)).attachmentCount, 1);
    assert.equal((await req(attachments, viewer.token)).status, 200);
    assert.equal(
      (await req(attachments + "/" + attachment.id, outside.token)).status,
      404,
    );
    const downloaded = await req(
      attachments + "/" + attachment.id,
      owner.token,
    );
    assert.equal(downloaded.status, 200);
    assert.equal(
      downloaded.headers.get("content-disposition")?.startsWith("attachment"),
      true,
    );
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
    const preview = await req(
      attachments + "/" + attachment.id + "/preview",
      owner.token,
    );
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/png");
    assert.equal(preview.headers.get("content-disposition"), "inline");
    const activity = mainPath + "/activity";
    assert.equal((await req(activity, outside.token)).status, 404);
    assert.equal((await req(activity, viewer.token)).status, 200);
    const initialActivityResponse = await req(activity, owner.token);
    assert.equal(initialActivityResponse.status, 200);
    const initialActivity = (await initialActivityResponse.json()) as {
      total: number;
      items: { action: string }[];
    };
    assert.equal(initialActivity.total, 2);
    assert.equal(initialActivity.items[0]?.action, "attachment.uploaded");
    const mentionable = await req(
      comments + "/mentionable?search=Task",
      member.token,
    );
    assert.equal(mentionable.status, 200);
    assert.ok(
      ((await mentionable.json()) as { id: string }[]).some(
        (person) => person.id === second.user.id,
      ),
    );
    assert.equal((await req(comments, outside.token)).status, 404);
    assert.equal((await req(comments, viewer.token)).status, 200);
    assert.equal(
      (await req(comments + "/mentionable", viewer.token)).status,
      403,
    );
    const privateTaskResponse = await req(targetPath + "/tasks", owner.token, {
      title: "Private mention test",
    });
    assert.equal(privateTaskResponse.status, 201);
    const privateTask = (await privateTaskResponse.json()) as { id: string };
    assert.equal(
      (
        await req(
          targetPath + "/tasks/" + privateTask.id + "/comments",
          owner.token,
          { body: "Private", mentions: [member.user.id] },
        )
      ).status,
      400,
    );
    await db.task.delete({ where: { id: privateTask.id } });
    assert.equal(
      (await req(comments, viewer.token, { body: "Denied" })).status,
      403,
    );
    assert.equal(
      (
        await req(comments, member.token, {
          body: "Wrong mention",
          mentions: [outside.user.id],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(comments, member.token, {
          body: "Wrong parent",
          parentId: randomUUID(),
        })
      ).status,
      400,
    );
    const firstCommentResponse = await req(comments, member.token, {
      body: "<script>alert(1)</script> @Task QA 2",
      mentions: [second.user.id],
    });
    assert.equal(firstCommentResponse.status, 201);
    const firstComment = (await firstCommentResponse.json()) as {
      id: string;
      authorId: string;
    };
    assert.equal(firstComment.authorId, member.user.id);
    const replyResponse = await req(comments, owner.token, {
      body: "Reply",
      parentId: firstComment.id,
    });
    assert.equal(replyResponse.status, 201);
    const reply = (await replyResponse.json()) as {
      id: string;
      parentId: string;
    };
    assert.equal(reply.parentId, firstComment.id);
    assert.equal(
      (
        await req(
          comments + "/" + firstComment.id,
          owner.token,
          { body: "Cannot edit" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          comments + "/" + firstComment.id,
          member.token,
          { body: "Edited", mentions: [] },
          "PATCH",
        )
      ).status,
      200,
    );
    const page = await req(comments + "?page=1&pageSize=1", owner.token);
    assert.equal(page.status, 200);
    assert.equal(
      ((await page.json()) as { total: number; items: unknown[] }).total,
      2,
    );
    assert.equal((await get(mainPath)).commentCount, 2);
    assert.equal(
      (
        await req(
          comments + "/" + firstComment.id,
          owner.token,
          undefined,
          "DELETE",
        )
      ).status,
      200,
    );
    const removed = await req(comments, owner.token);
    assert.equal(removed.status, 200);
    const removedItems = (await removed.json()) as {
      items: { id: string; deletedAt: string | null; body: string }[];
      total: number;
    };
    assert.equal(
      removedItems.items.some((item) => item.id === firstComment.id),
      false,
    );
    assert.equal(removedItems.total, 1);
    assert.equal(removedItems.items.length, 1);
    assert.equal((await get(mainPath)).commentCount, 1);
    const activityResponse = await req(activity, owner.token);
    assert.equal(activityResponse.status, 200);
    const activityPage = (await activityResponse.json()) as {
      total: number;
      items: { action: string; changes: unknown }[];
    };
    assert.equal(activityPage.total, 6);
    assert.deepEqual(
      activityPage.items.map((entry) => entry.action),
      [
        "comment.deleted",
        "comment.edited",
        "comment.replied",
        "comment.created",
        "attachment.uploaded",
        "task.created",
      ],
    );
    assert.ok(!JSON.stringify(activityPage).includes("<script>"));
    assert.equal(
      (
        await req(
          comments + "/" + firstComment.id,
          member.token,
          { body: "After delete" },
          "PATCH",
        )
      ).status,
      404,
    );
    assert.equal(main.overdue, true);
    assert.equal(
      (await req(tasks, viewer.token, { title: "Denied" })).status,
      403,
    );
    assert.equal(
      (
        await req(tasks, member.token, {
          title: "No self assignment",
          assigneeIds: [member.user.id],
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(tasks, owner.token, {
          title: "Bad viewer",
          assigneeIds: [viewer.user.id],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(tasks, owner.token, {
          title: "Bad tenant",
          assigneeIds: [outside.user.id],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(tasks, owner.token, {
          title: "Duplicate",
          assigneeIds: [member.user.id, member.user.id],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(tasks, owner.token, {
          title: "Bad dates",
          startAt: "2027-02-01T00:00:00Z",
          dueAt: "2027-01-01T00:00:00Z",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(tasks, owner.token, {
          title: "Forged completion",
          status: "DONE",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req(
          mainPath,
          second.token,
          { version: main.version, title: "Not assigned" },
          "PATCH",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await req(
          mainPath,
          member.token,
          { version: main.version, title: "Assigned edit" },
          "PATCH",
        )
      ).status,
      200,
    );
    main = await get(mainPath);
    assert.equal(
      (
        await req(mainPath + "/assignees", member.token, {
          version: main.version,
          assigneeIds: [second.user.id],
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(mainPath + "/assignees", owner.token, {
          version: main.version,
          assigneeIds: [member.user.id, second.user.id],
        })
      ).status,
      201,
    );
    main = await get(mainPath);
    assert.equal(main.assignees.length, 2);
    assert.equal(
      (
        await req(
          mainPath,
          second.token,
          { version: main.version, description: "Second assignee edit" },
          "PATCH",
        )
      ).status,
      200,
    );
    main = await get(mainPath);
    const mine = (await (
      await req(root + "/my-tasks", member.token)
    ).json()) as { items: Item[] };
    assert.ok(mine.items.some((t) => t.id === main.id));
    assert.equal(
      (
        await req(mainPath + "/transition", member.token, {
          version: main.version,
          status: "DONE",
        })
      ).status,
      403,
    );
    for (const status of ["IN_PROGRESS", "BLOCKED", "IN_PROGRESS"]) {
      assert.equal(
        (
          await req(mainPath + "/transition", member.token, {
            version: main.version,
            status,
          })
        ).status,
        201,
      );
      main = await get(mainPath);
    }
    assert.equal(
      (
        await req(mainPath + "/transition", member.token, {
          version: main.version,
          status: "DONE",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(mainPath + "/transition", owner.token, {
          version: main.version,
          status: "DONE",
        })
      ).status,
      201,
    );
    main = await get(mainPath);
    assert.ok(main.completedAt);
    assert.equal(main.overdue, false);
    assert.equal(
      (
        await req(mainPath + "/transition", member.token, {
          version: main.version,
          status: "IN_PROGRESS",
        })
      ).status,
      403,
    );
    const progress = (await (
      await req(sourcePath, owner.token)
    ).json()) as Project;
    assert.equal(progress.progress, 100);
    assert.equal(
      (
        await req(mainPath + "/transition", owner.token, {
          version: main.version,
          status: "IN_PROGRESS",
        })
      ).status,
      201,
    );
    main = await get(mainPath);
    assert.equal(main.completedAt, null);
    const edits = await Promise.all([
      req(
        mainPath,
        owner.token,
        { version: main.version, title: "Concurrent A" },
        "PATCH",
      ),
      req(
        mainPath,
        member.token,
        { version: main.version, title: "Concurrent B" },
        "PATCH",
      ),
    ]);
    assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409]);
    main = await get(mainPath);
    const review = await req(mainPath + "/transition", owner.token, {
      version: main.version,
      status: "IN_REVIEW",
    });
    assert.equal(review.status, 201);
    main = (await review.json()) as Item;
    const statusRace = await Promise.all(
      (
        [
          [owner, "IN_PROGRESS"],
          [member, "BLOCKED"],
        ] as const
      ).map(async ([person, status]) => ({
        status,
        code: (
          await req(mainPath + "/transition", person.token, {
            version: main.version,
            status,
          })
        ).status,
      })),
    );
    assert.deepEqual(statusRace.map((r) => r.code).sort(), [201, 409]);
    const winner = statusRace.find((r) => r.code === 201)!.status;
    main = await get(mainPath);
    assert.equal(main.status, winner);
    for (const key of ["deadlineNotice", "deadlineRevision"])
      assert.equal(key in main, false);
    const raceHistory = await db.auditLog.findMany({
      where: { entityId: main.id, action: "task.status_changed" },
    });
    assert.deepEqual(
      raceHistory
        .map((row) => (row.changes as { status: string[] }).status)
        .filter(([from]) => from === "IN_REVIEW"),
      [["IN_REVIEW", winner]],
    );
    const card = await create("Card beside a moved anchor");
    const movedAnchor = await create("Moved anchor");
    assert.equal(
      (
        await req(tasks + `/${movedAnchor.id}/transition`, owner.token, {
          version: movedAnchor.version,
          status: "BLOCKED",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await req(tasks + `/${card.id}/reorder`, owner.token, {
          version: card.version,
          beforeId: movedAnchor.id,
        })
      ).status,
      409,
    );
    const creator = await create("Member-created task", {}, member.token);
    assert.equal(
      (
        await req(
          tasks + "/" + creator.id,
          second.token,
          { version: creator.version, title: "Unrelated" },
          "PATCH",
        )
      ).status,
      403,
    );
    const undated = (await (
      await req(tasks + "?overdue=false", owner.token)
    ).json()) as { items: Item[] };
    assert.ok(undated.items.some((t) => t.id === creator.id));
    assert.equal(
      (await req(root + `/my-tasks?assigneeId=${second.user.id}`, member.token))
        .status,
      400,
    );
    const ordered = await Promise.all([
      create("Order A"),
      create("Order B"),
      create("Order C"),
    ]);
    for (let i = 0; i < ordered.length; i++)
      await db.task.update({
        where: { id: ordered[i]!.id },
        data: { position: i + 1 },
      });
    const a = ordered[0]!,
      b = ordered[1]!,
      c = ordered[2]!;
    assert.equal(
      (
        await req(tasks + `/${c.id}/reorder`, owner.token, {
          version: c.version,
          beforeId: b.id,
        })
      ).status,
      201,
    );
    const orderList = (await (
      await req(tasks + "?search=Order", owner.token)
    ).json()) as { items: Item[] };
    assert.deepEqual(
      orderList.items.map((t) => t.id),
      [a.id, c.id, b.id],
    );
    const changed = await get(tasks + "/" + a.id);
    const reorderRace = await Promise.all([
      req(tasks + `/${a.id}/reorder`, owner.token, {
        version: changed.version,
        afterId: b.id,
      }),
      req(tasks + `/${a.id}/reorder`, owner.token, {
        version: changed.version,
        beforeId: c.id,
      }),
    ]);
    assert.deepEqual(reorderRace.map((r) => r.status).sort(), [201, 409]);
    assert.equal(
      await db.task.count({
        where: {
          workspaceId: wid,
          projectId: source.id,
          title: { startsWith: "Order" },
        },
      }),
      3,
    );
    const filtered = (await (
      await req(tasks + "?priority=HIGH&overdue=true", owner.token)
    ).json()) as { items: Item[] };
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0]!.id, main.id);
    assert.equal(
      (
        await req(
          tasks +
            "?dueAfter=2027-02-01T00%3A00%3A00Z&dueBefore=2027-01-01T00%3A00%3A00Z",
          owner.token,
        )
      ).status,
      400,
    );
    const page1 = (await (
        await req(tasks + "?pageSize=1&page=1", owner.token)
      ).json()) as { items: Item[] },
      page2 = (await (
        await req(tasks + "?pageSize=1&page=2", owner.token)
      ).json()) as { items: Item[] };
    assert.notEqual(page1.items[0]!.id, page2.items[0]!.id);
    assert.equal((await req(tasks + "?pageSize=101", owner.token)).status, 400);
    const countBefore = await db.task.count({
      where: { projectId: source.id, deletedAt: null },
    });
    assert.equal(
      (await req(mainPath, member.token, { version: main.version }, "DELETE"))
        .status,
      403,
    );
    assert.equal(
      (await req(mainPath, owner.token, { version: main.version }, "DELETE"))
        .status,
      200,
    );
    main = await get(mainPath);
    assert.ok(main.deletedAt);
    for (const denied of [member, second, viewer])
      assert.equal((await req(mainPath, denied.token)).status, 404);
    await db.membership.update({
      where: {
        userId_workspaceId: { userId: second.user.id, workspaceId: wid },
      },
      data: { role: "MANAGER" },
    });
    assert.equal((await req(mainPath, second.token)).status, 200);
    await db.membership.update({
      where: {
        userId_workspaceId: { userId: second.user.id, workspaceId: wid },
      },
      data: { role: "MEMBER" },
    });
    for (const userId of [second.user.id, owner.user.id]) {
      const current = await db.project.findUniqueOrThrow({
        where: { id: source.id },
      });
      assert.equal(
        (
          await req(sourcePath + "/transfer-ownership", owner.token, {
            version: current.version,
            userId,
          })
        ).status,
        201,
      );
      if (userId === second.user.id)
        assert.equal((await req(mainPath, second.token)).status, 200);
    }
    assert.equal(
      ((await (await req(sourcePath, owner.token)).json()) as Project)
        .taskCount,
      countBefore - 1,
    );
    assert.equal(
      (
        (await (await req(root + "/dashboard", owner.token)).json()) as {
          tasks: number;
        }
      ).tasks,
      countBefore - 1,
    );
    assert.equal(
      (
        (await (await req(root + "/my-tasks", member.token)).json()) as {
          items: Item[];
        }
      ).items.some((t) => t.id === main.id),
      false,
    );
    assert.equal(
      (await req(tasks + "?deleted=true", viewer.token)).status,
      403,
    );
    assert.equal(
      (
        (await (await req(tasks + "?deleted=true", owner.token)).json()) as {
          total: number;
        }
      ).total,
      1,
    );
    assert.equal(
      (await req(mainPath + "/restore", owner.token, { version: main.version }))
        .status,
      201,
    );
    main = await get(mainPath);
    assert.equal(main.deletedAt, null);
    assert.equal(main.assignees.length, 2);
    assert.equal(
      (
        await req(mainPath + "/move", owner.token, {
          version: main.version,
          projectId: destination.id,
        })
      ).status,
      400,
    );
    main = await get(mainPath);
    assert.equal(main.projectId, source.id);
    assert.equal(main.assignees.length, 2);
    await addMember(destination.id, member.user.id);
    await addMember(destination.id, second.user.id);
    const moved = await req(mainPath + "/move", owner.token, {
      version: main.version,
      projectId: destination.id,
    });
    assert.equal(moved.status, 201);
    main = (await moved.json()) as Item;
    assert.equal(main.assignees.length, 2);
    assert.equal((await req(mainPath, owner.token)).status, 404);
    const newPath = targetPath + "/tasks/" + main.id;
    main = await get(newPath);
    assert.equal(main.projectId, destination.id);
    assert.equal(main.attachmentCount, 1);
    assert.equal(
      (await req(newPath + "/attachments/" + attachment.id, owner.token))
        .status,
      200,
    );
    assert.equal(main.commentCount, 1);
    const movedActivity = await req(newPath + "/activity", owner.token);
    assert.equal(movedActivity.status, 200);
    const movedHistory = (await movedActivity.json()) as {
      items: { action: string }[];
    };
    assert.ok(
      movedHistory.items.some((entry) => entry.action === "task.created"),
    );
    assert.ok(
      movedHistory.items.some((entry) => entry.action === "task.moved"),
    );
    const movedFrom = async (token: string) =>
      (
        (await (await req(newPath + "/activity", token)).json()) as {
          items: { action: string; changes: { projectId?: unknown } }[];
        }
      ).items.find((entry) => entry.action === "task.moved")!.changes.projectId;
    assert.deepEqual(await movedFrom(owner.token), [source.id, destination.id]);
    const membershipKey = {
      projectId: source.id,
      userId: member.user.id,
      workspaceId: wid,
    };
    const sourceMember = await db.projectMember.delete({
      where: { projectId_userId_workspaceId: membershipKey },
    });
    assert.deepEqual(await movedFrom(member.token), [null, destination.id]);
    await db.projectMember.create({ data: sourceMember });
    for (const [path, body, method] of [
      [newPath, undefined, "GET"],
      [newPath, { version: main.version, title: "Cross" }, "PATCH"],
      [
        newPath + "/transition",
        { version: main.version, status: "TODO" },
        "POST",
      ],
      [
        newPath + "/assignees",
        { version: main.version, assigneeIds: [] },
        "POST",
      ],
      [newPath, { version: main.version }, "DELETE"],
    ] as const)
      assert.equal((await req(path, outside.token, body, method)).status, 404);
    assert.equal(
      (
        await req(
          `/workspaces/${wids[4]}/projects/${destination.id}/tasks/${main.id}`,
          outside.token,
        )
      ).status,
      404,
    );
    await assert.rejects(
      db.taskAssignee.create({
        data: {
          taskId: main.id,
          projectId: destination.id,
          workspaceId: wids[4]!,
          userId: outside.user.id,
        },
      }),
      (e) =>
        typeof e === "object" &&
        e !== null &&
        "code" in e &&
        e.code === "P2003",
    );
    const beforeDemotion = await db.task.findMany({
      where: {
        workspaceId: wid,
        assignees: { some: { userId: second.user.id } },
      },
    });
    assert.ok(beforeDemotion.length);
    assert.equal(
      (
        await req(
          root + "/members/" + second.user.id,
          owner.token,
          { role: "VIEWER" },
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal(
      await db.taskAssignee.count({
        where: { workspaceId: wid, userId: second.user.id },
      }),
      0,
    );
    assert.equal(
      (
        (await (await req(root + "/my-tasks", second.token)).json()) as {
          total: number;
        }
      ).total,
      0,
    );
    for (const task of beforeDemotion)
      assert.equal(
        (await db.task.findUniqueOrThrow({ where: { id: task.id } })).version,
        task.version + 1,
      );
    const beforeProjectRemoval = await get(newPath);
    let dp = (await (await req(targetPath, owner.token)).json()) as Project;
    assert.equal(
      (
        await req(
          targetPath + `/members/${member.user.id}`,
          owner.token,
          { version: dp.version },
          "DELETE",
        )
      ).status,
      200,
    );
    assert.equal(
      await db.taskAssignee.count({
        where: { taskId: main.id, userId: member.user.id },
      }),
      0,
    );
    assert.equal(
      (await get(newPath)).version,
      beforeProjectRemoval.version + 1,
    );
    assert.equal((await req(newPath, member.token)).status, 404);
    await addMember(destination.id, member.user.id);
    main = await get(newPath);
    dp = (await (await req(targetPath, owner.token)).json()) as Project;
    const assignmentRace = await Promise.all([
      req(newPath + "/assignees", owner.token, {
        version: main.version,
        assigneeIds: [member.user.id],
      }),
      req(
        targetPath + `/members/${member.user.id}`,
        owner.token,
        { version: dp.version },
        "DELETE",
      ),
    ]);
    assert.equal(assignmentRace[1]!.status, 200);
    assert.ok([201, 400].includes(assignmentRace[0]!.status));
    assert.equal(
      await db.taskAssignee.count({
        where: { taskId: main.id, userId: member.user.id },
      }),
      0,
    );
    main = await get(newPath);
    assert.equal(
      (
        await req(newPath + "/assignees", owner.token, {
          version: main.version,
          assigneeIds: [owner.user.id],
        })
      ).status,
      201,
    );
    main = await get(newPath);
    dp = (await (await req(targetPath, owner.token)).json()) as Project;
    assert.equal(
      (await req(targetPath + "/archive", owner.token, { version: dp.version }))
        .status,
      201,
    );
    assert.equal(
      (
        await req(
          newPath,
          owner.token,
          { version: main.version, title: "Archived" },
          "PATCH",
        )
      ).status,
      409,
    );
    assert.equal(
      (await req(targetPath + "/tasks", owner.token, { title: "Archived" }))
        .status,
      409,
    );
    assert.equal(
      (
        await req(newPath + "/transition", owner.token, {
          version: main.version,
          status: "TODO",
        })
      ).status,
      409,
    );
    assert.equal(
      (
        (await (await req(root + "/my-tasks", owner.token)).json()) as {
          total: number;
        }
      ).total,
      0,
    );
    for (const [person, leave] of [
      [member, true],
      [second, false],
    ] as const) {
      await db.membership.update({
        where: {
          userId_workspaceId: { userId: person.user.id, workspaceId: wid },
        },
        data: { role: "MEMBER" },
      });
      const assigned = await create("Membership cleanup", {
        assigneeIds: [person.user.id],
      });
      const response = leave
        ? await req(root + "/leave", person.token, {})
        : await req(
            root + "/members/" + person.user.id,
            owner.token,
            undefined,
            "DELETE",
          );
      assert.ok([200, 201].includes(response.status));
      const after = await get(tasks + "/" + assigned.id);
      assert.equal(after.version, assigned.version + 1);
      assert.equal(after.assignees.length, 0);
    }
    const retentionProject = await makeProject("Completion retention");
    const retentionPath = projects + "/" + retentionProject.id + "/tasks";
    const retentionItems: Item[] = [];
    for (const title of [
      "Old completion",
      "Recent completion",
      "Still active",
    ]) {
      const response = await req(retentionPath, owner.token, { title });
      assert.equal(response.status, 201);
      retentionItems.push((await response.json()) as Item);
    }
    for (const item of retentionItems.slice(0, 2)) {
      const response = await req(
        retentionPath + "/" + item.id + "/transition",
        owner.token,
        { version: item.version, status: "DONE" },
      );
      assert.equal(response.status, 201);
    }
    const old = retentionItems[0]!,
      recent = retentionItems[1]!;
    await db.task.update({
      where: { id: old.id },
      data: { completedAt: new Date(Date.now() - 8 * 86400000) },
    });
    await db.task.update({
      where: { id: recent.id },
      data: { completedAt: new Date(Date.now() - 86400000) },
    });
    const all = (await (await req(retentionPath, owner.token)).json()) as {
      items: Item[];
      total: number;
    };
    assert.equal(all.total, 3);
    assert.equal(
      all.items.find((item) => item.id === old.id)!.hiddenFromKanban,
      true,
    );
    assert.equal(
      all.items.find((item) => item.id === recent.id)!.hiddenFromKanban,
      false,
    );
    const board = (await (
      await req(retentionPath + "?board=true&pageSize=1&page=2", owner.token)
    ).json()) as { items: Item[]; total: number };
    assert.equal(
      board.total,
      2,
      "Kanban must filter before counting and pagination",
    );
    assert.equal(board.items[0]!.id, recent.id);
    const done = (await (
      await req(retentionPath + "?board=true&status=DONE", owner.token)
    ).json()) as { items: Item[]; total: number };
    assert.equal(done.total, 1);
    assert.equal(done.items[0]!.id, recent.id);
    assert.equal(
      (await get(retentionPath + "/" + old.id)).hiddenFromKanban,
      true,
    );
    const oldVersion = await get(retentionPath + "/" + old.id);
    const reopenedResponse = await req(
      retentionPath + "/" + old.id + "/transition",
      owner.token,
      { version: oldVersion.version, status: "TODO" },
    );
    assert.equal(reopenedResponse.status, 201);
    const reopened = (await reopenedResponse.json()) as Item;
    assert.equal(reopened.completedAt, null);
    assert.equal(reopened.hiddenFromKanban, false);
    assert.equal(
      (
        (await (
          await req(retentionPath + "?board=true", owner.token)
        ).json()) as { total: number }
      ).total,
      3,
    );
    const recompleted = await req(
      retentionPath + "/" + old.id + "/transition",
      owner.token,
      { version: reopened.version, status: "DONE" },
    );
    assert.equal(recompleted.status, 201);
    assert.equal(((await recompleted.json()) as Item).hiddenFromKanban, false);
    assert.equal(
      await db.task.count({ where: { projectId: retentionProject.id } }),
      3,
      "Hiding must not delete or archive tasks",
    );
    console.log(
      "PASS: seven-day Kanban retention, unfiltered list/detail, accurate column pagination/counts and reopening/recompletion",
    );

    // Idempotent creation: retries with one key create one task.
    const preflight = await fetch(base + tasks, {
      method: "OPTIONS",
      headers: {
        Origin: env.WEB_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers":
          "content-type,authorization,idempotency-key",
      },
    });
    assert.match(
      preflight.headers.get("access-control-allow-headers") ?? "",
      /idempotency-key/i,
    );
    const createKey: string = randomUUID();
    const keyed = (body: unknown, token = owner.token, key = createKey) =>
      req(tasks, token, body, "POST", { "Idempotency-Key": key });
    const otherProject = await makeProject("Keyed other");
    const once = { title: "Keyed task " + suffix, priority: "LOW" };
    const replies = await Promise.all([keyed(once), keyed(once)]);
    assert.deepEqual(
      replies.map((r) => r.status),
      [201, 201],
    );
    const [firstReply, secondReply] = (await Promise.all(
      replies.map((r) => r.json()),
    )) as Item[];
    assert.equal(firstReply!.id, secondReply!.id);
    assert.equal(await db.task.count({ where: { title: once.title } }), 1);
    assert.equal(
      (await keyed({ ...once, priority: "HIGH" })).status,
      409,
      "a reused key with a different body must not create",
    );
    assert.equal(
      (
        await req(
          `${projects}/${otherProject.id}/tasks`,
          owner.token,
          once,
          "POST",
          {
            "Idempotency-Key": createKey,
          },
        )
      ).status,
      409,
      "a reused key in another project must not create",
    );
    assert.equal(await db.task.count({ where: { title: once.title } }), 1);
    assert.equal((await keyed(once, owner.token, "not-a-uuid")).status, 400);
    // Keys are per user: the same key from another member is a new request
    // (a shared key would answer 409, being bound to the owner's other project).
    const keyMember = await register(5);
    await db.membership.create({
      data: { workspaceId: wid, userId: keyMember.user.id, role: "MEMBER" },
    });
    await addMember(otherProject.id, keyMember.user.id);
    const memberReply = await req(
      `${projects}/${otherProject.id}/tasks`,
      keyMember.token,
      once,
      "POST",
      { "Idempotency-Key": createKey },
    );
    assert.equal(memberReply.status, 201);
    assert.notEqual(((await memberReply.json()) as Item).id, firstReply!.id);
    // Expired keys no longer replay.
    await db.taskCreateRequest.updateMany({
      where: { workspaceId: wid, userId: owner.user.id, key: createKey },
      data: { createdAt: new Date(Date.now() - 25 * 3600000) },
    });
    assert.equal((await keyed(once)).status, 201);
    assert.equal(await db.task.count({ where: { title: once.title } }), 3);
    // Permanently removed tasks take their keys with them.
    const keyedTasks = await db.task.findMany({
      where: { title: once.title },
      select: { id: true },
    });
    await db.task.deleteMany({
      where: { id: { in: keyedTasks.map((t) => t.id) } },
    });
    assert.equal(
      await db.taskCreateRequest.count({
        where: { taskId: { in: keyedTasks.map((t) => t.id) } },
      }),
      0,
    );
    console.log(
      "PASS: idempotent task creation (concurrent replay, body/project mismatch, per-user scope, expiry, cascade, CORS)",
    );
    console.log(
      "PASS: canonical task CRUD/soft-delete/restore, multiple assignees and permissions, creator/assignee edits, strict transitions/completion/reopen, invalid dates, overdue, optimistic edit/reorder concurrency, ordering rebalance, My Tasks/filter/pagination, tenant/project FK isolation, atomic moves, role demotion/member removal clearing assignments, assignment/removal race, archived writes denied, progress/dashboard exclude trash",
    );
  } finally {
    if (attachmentKey)
      await app.get(PrivateStorageService).remove(attachmentKey);
    await app.close();
    await db.workspace.deleteMany({ where: { id: { in: wids } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
