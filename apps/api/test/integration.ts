import { defaultTaskStatuses } from "../src/task-workflow";
import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { JwtService } from "@nestjs/jwt";
import { PrismaService } from "../src/prisma.service";
config({ path: "../../.env", quiet: true });
async function run() {
  if (process.env.NODE_ENV === "production")
    throw new Error("Integration tests must not target production");
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Use a dedicated database whose name ends in _test");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const db = app.get(PrismaService);
  const suffix = randomUUID();
  const emails = [
    `owner-${suffix}@example.test`,
    `other-${suffix}@example.test`,
  ];
  const workspaces: string[] = [];
  async function request(
    path: string,
    body?: unknown,
    token?: string,
    cookie?: string,
    origin = env.WEB_ORIGIN,
  ) {
    return fetch(base + "/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  try {
    const health = await request("/health");
    assert.equal(health.status, 200);
    assert.equal((await request("/workspaces")).status, 401);
    const register = await request("/auth/register", {
      email: emails[0],
      password: "test-password-12345",
      name: "Owner",
      workspaceName: "Integration A",
    });
    assert.equal(register.status, 201);
    const first = (await register.json()) as { accessToken: string };
    const cookie = register.headers.get("set-cookie")!.split(";")[0]!;
    assert.match(register.headers.get("set-cookie")!, /HttpOnly/i);
    const membership = (await (
      await request("/workspaces", undefined, first.accessToken)
    ).json()) as { role: string; workspace: { id: string } }[];
    assert.equal(membership[0]!.role, "OWNER");
    const wid = membership[0]!.workspace.id;
    workspaces.push(wid);
    const secondReg = await request("/auth/register", {
      email: emails[1],
      password: "test-password-12345",
      name: "Other",
      workspaceName: "Integration B",
    });
    assert.equal(secondReg.status, 201);
    const second = (await secondReg.json()) as { accessToken: string };
    const otherMembership = (await (
      await request("/workspaces", undefined, second.accessToken)
    ).json()) as { workspace: { id: string } }[];
    workspaces.push(otherMembership[0]!.workspace.id);
    assert.equal(
      (
        await request(
          "/workspaces/" + wid + "/dashboard",
          undefined,
          second.accessToken,
        )
      ).status,
      404,
    );
    const own = await request(
      "/workspaces/" + wid + "/dashboard",
      undefined,
      first.accessToken,
    );
    assert.equal(own.status, 200);
    assert.equal(((await own.json()) as { tasks: number }).tasks, 0);
    assert.equal(
      (
        await request("/auth/login", {
          email: emails[0],
          password: "incorrect-password-123",
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request(
          "/auth/refresh",
          {},
          undefined,
          cookie,
          "https://evil.example",
        )
      ).status,
      403,
    );
    assert.match(register.headers.get("set-cookie")!, /SameSite=Strict/i);
    assert.equal(register.headers.get("cache-control"), "no-store");
    const rawCookie = cookie.split("=")[1]!;
    assert.equal(
      await db.session.count({ where: { refreshHash: rawCookie } }),
      0,
    );
    const malformed = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.WEB_ORIGIN },
      body: '{"password":"private-sentinel",bad}',
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.text()).includes("private-sentinel"), false);
    const refreshed = await request("/auth/refresh", {}, undefined, cookie);
    assert.equal(refreshed.status, 200);
    const rotated = (await refreshed.json()) as { accessToken: string };
    const newCookie = refreshed.headers.get("set-cookie")!.split(";")[0]!;
    assert.notEqual(cookie, newCookie);
    assert.equal(
      (await request("/auth/me", undefined, first.accessToken)).status,
      200,
    );
    assert.equal(
      (await request("/auth/me", undefined, rotated.accessToken)).status,
      200,
    );
    assert.equal(
      (await request("/auth/refresh", {}, undefined, cookie)).status,
      401,
    );
    assert.equal(
      (await request("/auth/me", undefined, first.accessToken)).status,
      401,
    );

    assert.equal(
      (await request("/auth/me", undefined, rotated.accessToken)).status,
      401,
    );
    assert.equal(
      (await request("/auth/refresh", {}, undefined, newCookie)).status,
      401,
    );
    const login = await request("/auth/login", {
      email: emails[0],
      password: "test-password-12345",
    });
    assert.equal(login.status, 200);
    const active = (await login.json()) as { accessToken: string };
    const activeCookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const sessions = (await (
      await request("/auth/sessions", undefined, active.accessToken)
    ).json()) as { id: string }[];
    assert.ok(sessions.length > 0);
    assert.deepEqual(Object.keys(sessions[0]!).sort(), [
      "createdAt",
      "current",
      "expiresAt",
      "id",
    ]);
    assert.equal(
      (
        await request(
          "/auth/sessions/" + sessions[0]!.id + "/revoke",
          {},
          second.accessToken,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await request(
          "/workspaces/not-a-uuid/dashboard",
          undefined,
          active.accessToken,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await request("/auth/register", {
          email: "invalid",
          password: "short",
          role: "OWNER",
        })
      ).status,
      400,
    );
    await db.membership.update({
      where: {
        userId_workspaceId: {
          userId: (
            await db.user.findUniqueOrThrow({ where: { email: emails[1] } })
          ).id,
          workspaceId: workspaces[1]!,
        },
      },
      data: { role: "VIEWER" },
    });
    assert.equal(
      (
        await request(
          "/workspaces/" + workspaces[1] + "/dashboard",
          undefined,
          second.accessToken,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await request(
          "/workspaces/" + wid + "/dashboard",
          undefined,
          second.accessToken,
        )
      ).status,
      404,
    );
    assert.equal(
      (await request("/auth/logout", {}, undefined, activeCookie)).status,
      204,
    );
    assert.equal(
      (await request("/auth/me", undefined, active.accessToken)).status,
      401,
    );
    const revokable = await request("/auth/login", {
      email: emails[0],
      password: "test-password-12345",
    });
    const revokableToken = (await revokable.json()) as { accessToken: string };
    const ownSessions = (await (
      await request("/auth/sessions", undefined, revokableToken.accessToken)
    ).json()) as { id: string }[];
    assert.equal(
      (
        await request(
          "/auth/sessions/" + ownSessions[0]!.id + "/revoke",
          {},
          revokableToken.accessToken,
        )
      ).status,
      204,
    );
    assert.equal(
      (await request("/auth/me", undefined, revokableToken.accessToken)).status,
      401,
    );
    const concurrent = await request("/auth/login", {
      email: emails[0],
      password: "test-password-12345",
    });
    const raceCookie = concurrent.headers.get("set-cookie")!.split(";")[0]!;
    const raced = await Promise.all([
      request("/auth/refresh", {}, undefined, raceCookie),
      request("/auth/refresh", {}, undefined, raceCookie),
    ]);
    assert.deepEqual(
      raced.map((response) => response.status).sort(),
      [200, 401],
    );
    const winner = raced.find((response) => response.status === 200)!;
    const winnerToken = (await winner.json()) as { accessToken: string };
    assert.equal(
      (await request("/auth/me", undefined, winnerToken.accessToken)).status,
      401,
    );
    const logoutRaceLogin = await request("/auth/login", {
      email: emails[0],
      password: "test-password-12345",
    });
    const logoutRaceCookie = logoutRaceLogin.headers
      .get("set-cookie")!
      .split(";")[0]!;
    const [raceRefresh, raceLogout] = await Promise.all([
      request("/auth/refresh", {}, undefined, logoutRaceCookie),
      request("/auth/logout", {}, undefined, logoutRaceCookie),
    ]);
    assert.equal(raceLogout.status, 204);
    assert.ok([200, 401].includes(raceRefresh.status));
    if (raceRefresh.status === 200) {
      const raceToken = (await raceRefresh.json()) as { accessToken: string };
      assert.equal(
        (await request("/auth/me", undefined, raceToken.accessToken)).status,
        401,
      );
    }
    const otherUser = await db.user.findUniqueOrThrow({
      where: { email: emails[1] },
    });
    const project = await db.project.create({
      data: {
        workspaceId: wid,
        name: "Constraint test",
        ownerId: (
          await db.user.findUniqueOrThrow({ where: { email: emails[0] } })
        ).id,
      },
    });
    await db.projectTaskStatus.createMany({
      data: defaultTaskStatuses(project.id, wid),
    });
    const todoWorkflow = await db.projectTaskStatus.findFirstOrThrow({
      where: {
        projectId: project.id,
        workspaceId: wid,
        category: "TODO",
        isDefault: true,
      },
    });
    await assert.rejects(
      db.task.create({
        data: {
          workspaceId: workspaces[1]!,
          projectId: project.id,
          title: "Must fail",
          workflowStatusId: todoWorkflow.id,
        },
      }),
      (error) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2003",
    );
    await db.task.create({
      data: {
        workspaceId: wid,
        projectId: project.id,
        title: "Valid same-tenant task",
        workflowStatusId: todoWorkflow.id,
      },
    });
    for (const role of ["OWNER", "MANAGER", "MEMBER", "VIEWER"] as const) {
      await db.membership.update({
        where: {
          userId_workspaceId: {
            userId: otherUser.id,
            workspaceId: workspaces[1]!,
          },
        },
        data: { role },
      });
      assert.equal(
        (
          await request(
            "/workspaces/" + workspaces[1] + "/dashboard",
            undefined,
            second.accessToken,
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await request(
            "/workspaces/" + wid + "/dashboard",
            undefined,
            second.accessToken,
          )
        ).status,
        404,
      );
    }
    await db.membership.delete({
      where: {
        userId_workspaceId: {
          userId: otherUser.id,
          workspaceId: workspaces[1]!,
        },
      },
    });
    assert.equal(
      (
        await request(
          "/workspaces/" + workspaces[1] + "/dashboard",
          undefined,
          second.accessToken,
        )
      ).status,
      404,
    );
    const otherSession = await db.session.findFirstOrThrow({
      where: { userId: otherUser.id, revokedAt: null, rotatedAt: null },
    });
    const expiredJwt = await app.get(JwtService).signAsync(
      { sub: otherUser.id, sid: otherSession.id },
      {
        secret: env.JWT_SECRET,
        issuer: "taskflow-api",
        audience: "taskflow-web",
        expiresIn: -10,
        algorithm: "HS256",
      },
    );
    assert.equal(
      (await request("/auth/me", undefined, expiredJwt)).status,
      401,
    );
    await db.session.update({
      where: { id: otherSession.id },
      data: { expiresAt: new Date(0) },
    });
    assert.equal(
      (await request("/auth/me", undefined, second.accessToken)).status,
      401,
    );
    const refreshB = secondReg.headers.get("set-cookie")!.split(";")[0]!;
    assert.equal(
      (await request("/auth/refresh", {}, undefined, refreshB)).status,
      401,
    );
    // Bound password-hashing work even when arbitrary credential bodies are supplied.
    let limited = false;
    for (let i = 0; i < 11; i++) {
      const result = await request("/auth/login", {
        email: "invalid",
        password: "x",
      });
      if (result.status === 429) {
        limited = true;
        break;
      }
    }
    assert.equal(limited, true);
    console.log(
      "PASS: health, register, login, protected routes, tenant isolation, cookie flags, origin validation, refresh rotation, replay revocation, logout, session ownership/revocation, all-role read isolation, concurrent refresh, logout/refresh race, membership removal, composite FK, expiry, malformed body redaction, cache headers, rate limiting",
    );
  } finally {
    await db.workspace.deleteMany({ where: { id: { in: workspaces } } });
    await db.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
