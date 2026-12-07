import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
import { PrivateStorageService } from "../src/private-storage.service";

async function run() {
  const database = process.env.DATABASE_URL;
  if (!database || !new URL(database).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const env = parseEnv({
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: database,
    REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:56379/13",
    WEB_ORIGIN: "http://localhost:3100",
    JWT_SECRET: "profile-integration-secret-at-least-48-characters-123",
    STORAGE_DIR: ".test-build/profile-uploads",
    RECENT_WORK_MAX_ITEMS: "20",
  });
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const base = `${await app.getUrl()}/api`;
  const db = app.get(PrismaService);
  const users: string[] = [];
  const workspaces: string[] = [];
  const email = `${randomUUID()}@example.test`;
  const password = "profile-test-password-12345";
  async function req(
    path: string,
    token: string,
    body?: unknown,
    method?: string,
  ) {
    return fetch(base + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        Origin: env.WEB_ORIGIN,
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function register(address: string) {
    const response = await req("/auth/register", "", {
      email: address,
      password,
      name: "Profile QA",
      workspaceName: "Profile QA",
    });
    assert.equal(response.status, 201);
    const { accessToken } = (await response.json()) as { accessToken: string };
    const me = (await (await req("/auth/me", accessToken)).json()) as {
      id: string;
    };
    users.push(me.id);
    const m = (await (await req("/workspaces", accessToken)).json()) as {
      workspace: { id: string };
    }[];
    workspaces.push(m[0]!.workspace.id);
    return {
      token: accessToken,
      id: me.id,
      wid: m[0]!.workspace.id,
      cookie: response.headers.get("set-cookie")!.split(";")[0]!,
    };
  }
  try {
    const a = await register(email);
    const b = await register(`${randomUUID()}@example.test`);
    assert.equal((await req("/profile", "")).status, 401);
    assert.equal(
      (
        await req(
          "/profile",
          a.token,
          { name: "Changed", email: "intruder@example.test" },
          "PATCH",
        )
      ).status,
      400,
    );
    const profile = {
      name: "Changed",
      biography: "Private biography",
      phone: "+84123456789",
      location: "Private location",
      jobTitle: "Engineer",
      department: "Product",
      availability: "BUSY",
      statusMessage: "Focus",
    };
    assert.equal(
      (await req("/profile", a.token, profile, "PATCH")).status,
      200,
    );
    const own = (await (await req("/profile", a.token)).json()) as {
      name: string;
      profile: { phone: string };
    };
    assert.equal(own.name, "Changed");
    assert.equal(own.profile.phone, profile.phone);
    assert.equal(
      (await req(`/workspaces/${a.wid}/members/${a.id}/profile`, b.token))
        .status,
      404,
    );
    await db.membership.create({
      data: { userId: b.id, workspaceId: a.wid, role: "MEMBER" },
    });
    const visible = (await (
      await req(`/workspaces/${a.wid}/members/${a.id}/profile`, b.token)
    ).json()) as Record<string, unknown>;
    assert.equal("email" in visible, false);
    assert.equal("preferences" in visible, false);
    assert.equal("phone" in (visible.profile as object), false);
    assert.equal("biography" in (visible.profile as object), false);
    await req(
      "/profile",
      a.token,
      { ...profile, shareBiography: true },
      "PATCH",
    );
    const shared = (await (
      await req(`/workspaces/${a.wid}/members/${a.id}/profile`, b.token)
    ).json()) as { profile: { biography: string; phone?: string } };
    assert.equal(shared.profile.biography, profile.biography);
    assert.equal(shared.profile.phone, undefined);
    assert.equal(
      (
        await req(
          "/profile/preferences",
          a.token,
          { locale: "en", timezone: "Asia/Ho_Chi_Minh", theme: "dark" },
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal(
      (
        (await (await req("/profile", a.token)).json()) as {
          preferences: { locale: string };
        }
      ).preferences.locale,
      "en",
    );
    const notificationBase = `/workspaces/${a.wid}/notifications/preferences`;
    assert.equal(
      (
        await req(
          notificationBase,
          a.token,
          {
            inApp: true,
            email: false,
            zalo: false,
            categories: { comments: false, mentions: false },
          },
          "PATCH",
        )
      ).status,
      200,
    );
    const notification = (await (
      await req(notificationBase, a.token)
    ).json()) as {
      categories: { comments: boolean; mentions: boolean; assignment: boolean };
    };
    assert.equal(notification.categories.comments, false);
    assert.equal(notification.categories.mentions, false);
    assert.equal(notification.categories.assignment, true);
    const bytes = await sharp({
      create: { width: 100, height: 80, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    async function upload(buffer: Buffer) {
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(buffer)], {
          type: "application/octet-stream",
        }),
        "untrusted.exe",
      );
      return fetch(base + "/profile/avatar", {
        method: "POST",
        headers: { Origin: env.WEB_ORIGIN, Authorization: `Bearer ${a.token}` },
        body: form,
      });
    }
    assert.equal((await upload(Buffer.from("<svg/>"))).status, 400);
    const uploads = await Promise.all([upload(bytes), upload(bytes)]);
    for (const response of uploads) assert.equal(response.status, 201);
    const download = await req("/profile/avatar", a.token);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "image/webp");
    assert.equal(
      (await sharp(Buffer.from(await download.arrayBuffer())).metadata()).width,
      512,
    );
    assert.equal(
      (
        await req(
          `/workspaces/${a.wid}/members/${a.id}/profile/avatar`,
          b.token,
        )
      ).status,
      200,
    );
    assert.equal(
      (await req("/profile/avatar", a.token, undefined, "DELETE")).status,
      200,
    );
    assert.equal((await req("/profile/avatar", a.token)).status, 204);
    const create = await req(`/workspaces/${a.wid}/projects`, a.token, {
      name: "Private QA",
      visibility: "PRIVATE",
    });
    assert.equal(create.status, 201);
    const project = (await create.json()) as { id: string };
    const taskResponse = await req(
      `/workspaces/${a.wid}/projects/${project.id}/tasks`,
      a.token,
      { title: "Profile work QA" },
    );
    assert.equal(taskResponse.status, 201);
    const task = (await taskResponse.json()) as { id: string };
    const done = await db.projectTaskStatus.findFirstOrThrow({
      where: { projectId: project.id, category: "DONE" },
    });
    await db.taskAssignee.create({
      data: {
        taskId: task.id,
        projectId: project.id,
        workspaceId: a.wid,
        userId: a.id,
      },
    });
    await db.task.update({
      where: { id: task.id },
      data: {
        status: "DONE",
        workflowStatusId: done.id,
        dueAt: new Date(Date.now() - 86400000),
        completedAt: new Date(Date.now() - 2 * 86400000),
      },
    });
    const statsResponse = await req(
      `/workspaces/${a.wid}/profile-work/summary`,
      a.token,
    );
    assert.equal(statsResponse.status, 200);
    const stats = (await statsResponse.json()) as {
      assigned: number;
      completed: number;
      completionRate: number;
      onTimeRate: number;
      daily: { count: number }[];
      distribution: { count: number }[];
    };
    assert.equal(stats.assigned, 1);
    assert.equal(stats.completed, 1);
    assert.equal(stats.completionRate, 1);
    assert.equal(stats.onTimeRate, 1);
    assert.equal(stats.daily[0]?.count, 1);
    assert.equal(stats.distribution[0]?.count, 1);
    const deniedStats = (await (
      await req(`/workspaces/${a.wid}/profile-work/summary`, b.token)
    ).json()) as { assigned: number; projects: unknown[] };
    assert.equal(deniedStats.assigned, 0);
    assert.equal(deniedStats.projects.length, 0);
    const viewed = { projectId: project.id, resourceId: task.id, kind: "task" };
    assert.equal(
      (await req(`/workspaces/${a.wid}/profile-work/viewed`, a.token, viewed))
        .status,
      201,
    );
    const first = await db.userRecentWork.findFirstOrThrow({
      where: { userId: a.id, workspaceId: a.wid },
    });
    await req(`/workspaces/${a.wid}/profile-work/viewed`, a.token, viewed);
    assert.equal(
      (
        await db.userRecentWork.findFirstOrThrow({
          where: { userId: a.id, workspaceId: a.wid },
        })
      ).viewedAt.getTime(),
      first.viewedAt.getTime(),
    );
    assert.equal(
      (await req(`/workspaces/${a.wid}/profile-work/viewed`, b.token, viewed))
        .status,
      404,
    );
    const recent = (await (
      await req(
        `/workspaces/${a.wid}/profile-work/recent?filter=viewed`,
        a.token,
      )
    ).json()) as { items: { name: string }[] };
    assert.equal(recent.items[0]?.name, "Profile work QA");
    const others = (await (
      await req(`/workspaces/${a.wid}/profile-work/recent`, b.token)
    ).json()) as { items: unknown[] };
    assert.equal(others.items.length, 0);
    assert.equal(
      (
        await req(
          `/workspaces/${a.wid}/profile-work/recent?userId=${a.id}`,
          b.token,
        )
      ).status,
      400,
    );
    const activity = (await (
      await req(`/workspaces/${a.wid}/profile-work/activity`, a.token)
    ).json()) as { items: { action: string }[] };
    assert.ok(activity.items.some((item) => item.action === "task.created"));
    assert.ok(activity.items.every((item) => item.action !== "viewed"));
    await db.userRecentWork.createMany({
      data: Array.from({ length: 25 }, (_, index) => ({
        userId: a.id,
        workspaceId: a.wid,
        projectId: project.id,
        resourceId: randomUUID(),
        kind: "task",
        viewedAt: new Date(Date.now() - (index === 0 ? 100 : 10) * 86400000),
      })),
    });
    assert.equal(
      (
        await req(`/workspaces/${a.wid}/profile-work/viewed`, a.token, {
          projectId: project.id,
          resourceId: project.id,
          kind: "project",
        })
      ).status,
      201,
    );
    assert.equal(
      await db.userRecentWork.count({
        where: { userId: a.id, workspaceId: a.wid },
      }),
      20,
    );
    assert.equal(
      await db.userRecentWork.count({
        where: {
          userId: a.id,
          workspaceId: a.wid,
          viewedAt: { lt: new Date(Date.now() - 90 * 86400000) },
        },
      }),
      0,
    );
    assert.equal(
      (await req(`/workspaces/${a.wid}/profile-work/summary`, a.token)).status,
      200,
    );
    await db.project.update({
      where: { id: project.id },
      data: { archivedAt: new Date() },
    });
    assert.equal(
      (
        (await (
          await req(
            `/workspaces/${a.wid}/profile-work/recent?filter=viewed`,
            a.token,
          )
        ).json()) as { items: unknown[] }
      ).items.length,
      0,
    );
    await db.membership.delete({
      where: { userId_workspaceId: { userId: b.id, workspaceId: a.wid } },
    });
    assert.equal(
      (
        await req(
          `/workspaces/${a.wid}/profile-work/viewed`,
          a.token,
          undefined,
          "DELETE",
        )
      ).status,
      200,
    );
    assert.equal(
      await db.userRecentWork.count({
        where: { userId: a.id, workspaceId: a.wid },
      }),
      0,
    );
    assert.equal(
      (
        await req(
          `/workspaces/${a.wid}/members/${b.id}/profile/avatar`,
          b.token,
        )
      ).status,
      404,
    );
    assert.equal(
      (await req(`/workspaces/${a.wid}/members/${a.id}/profile`, b.token))
        .status,
      404,
    );
    assert.equal(
      (await req(`/workspaces/${a.wid}/profile-work/recent`, b.token)).status,
      404,
    );
    assert.equal(
      (
        await req(
          `/workspaces/${a.wid}/members/${a.id}/profile/avatar`,
          b.token,
        )
      ).status,
      404,
    );
    const login = await req("/auth/login", "", { email, password });
    const rotated = await fetch(base + "/auth/refresh", {
      method: "POST",
      headers: {
        Origin: env.WEB_ORIGIN,
        Cookie: a.cookie,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(rotated.status, 200);
    const rotatedSessions = (await (
      await req("/auth/sessions", a.token)
    ).json()) as { current: boolean }[];
    assert.equal(
      rotatedSessions.filter((session) => session.current).length,
      1,
    );
    const otherSession = (await login.json()) as { accessToken: string };
    assert.equal(
      (
        await req("/profile/password", a.token, {
          currentPassword: "wrong",
          password: "new-profile-password-12345",
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await req("/profile/password", a.token, {
          currentPassword: password,
          password: "new-profile-password-12345",
        })
      ).status,
      201,
    );
    assert.equal((await req("/profile", otherSession.accessToken)).status, 401);
    assert.equal((await req("/profile", a.token)).status, 200);
    const sessions = (await (await req("/auth/sessions", a.token)).json()) as {
      current: boolean;
      refreshHash?: string;
    }[];
    assert.ok(sessions.some((s) => s.current));
    assert.ok(sessions.every((s) => s.refreshHash === undefined));
    const additional = await req("/auth/login", "", {
      email,
      password: "new-profile-password-12345",
    });
    const additionalToken = (await additional.json()) as {
      accessToken: string;
    };
    assert.equal(
      (
        await req("/profile/sessions/revoke-others", a.token, {
          currentPassword: "wrong",
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await req("/profile/sessions/revoke-others", a.token, {
          currentPassword: "new-profile-password-12345",
        })
      ).status,
      201,
    );
    assert.equal(
      (await req("/profile", additionalToken.accessToken)).status,
      401,
    );
    assert.equal((await req("/profile", a.token)).status, 200);
    console.log(
      "Profile integration passed: profile, privacy, preferences, avatar concurrency, history deduplication, private projects, removed members, password and session revocation.",
    );
  } finally {
    const assets = await db.avatarAsset.findMany({
      where: { userId: { in: users } },
    });
    for (const asset of assets)
      await app.get(PrivateStorageService).remove(asset.id);
    await db.workspace.deleteMany({ where: { id: { in: workspaces } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  }
}
void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
