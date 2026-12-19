import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { io, Socket } from "socket.io-client";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";

config({ path: "../../.env", quiet: true });
async function run() {
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  const db = app.get(PrismaService);
  const users: string[] = [];
  const workspaces: string[] = [];
  const sockets: Socket[] = [];
  async function request(path: string, token: string, body?: unknown) {
    return fetch(url + "/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: env.WEB_ORIGIN,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function register() {
    const email = `${randomUUID()}@example.test`;
    const response = await request("/auth/register", "", {
      email,
      name: "Realtime QA",
      password: "test-password-12345",
      workspaceName: "Realtime QA",
    });
    assert.equal(response.status, 201);
    const token = ((await response.json()) as { accessToken: string })
      .accessToken;
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    const membership = await db.membership.findFirstOrThrow({
      where: { userId: user.id },
    });
    users.push(user.id);
    workspaces.push(membership.workspaceId);
    return { token, userId: user.id };
  }
  async function connect(token: string) {
    const socket = io(url, {
      path: "/api/realtime",
      transports: ["websocket"],
      extraHeaders: { Origin: env.WEB_ORIGIN },
      auth: { token },
      reconnection: false,
    });
    sockets.push(socket);
    await Promise.race([
      new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", reject);
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Socket timeout")), 5000),
      ),
    ]);
    return socket;
  }
  async function subscribe(
    socket: Socket,
    workspaceId: string,
    projectId?: string,
  ) {
    return new Promise<boolean>((resolve, reject) => {
      socket
        .timeout(3000)
        .emit(
          "subscribe",
          { workspaceId, projectId },
          (error: Error | null, ok: boolean) =>
            error ? reject(error) : resolve(ok),
        );
    });
  }
  try {
    const owner = await register();
    const member = await register();
    const outsider = await register();
    const wid = workspaces[0]!;
    await db.membership.create({
      data: { workspaceId: wid, userId: member.userId, role: "MEMBER" },
    });
    const projectResponse = await request(
      `/workspaces/${wid}/projects`,
      owner.token,
      { name: "Private realtime", visibility: "PRIVATE" },
    );
    assert.equal(projectResponse.status, 201);
    const project = (await projectResponse.json()) as {
      id: string;
      version: number;
    };
    const ownerSocket = await connect(owner.token);
    const memberSocket = await connect(member.token);
    const outsiderSocket = await connect(outsider.token);
    assert.equal(await subscribe(ownerSocket, wid, project.id), true);
    assert.equal(await subscribe(memberSocket, wid, project.id), false);
    assert.equal(await subscribe(outsiderSocket, wid), false);
    assert.equal(await subscribe(memberSocket, wid), true);
    let leaked = false;
    memberSocket.on("change", () => {
      leaked = true;
    });
    outsiderSocket.on("change", () => {
      leaked = true;
    });
    const event = new Promise<{ entityId: string }>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Missing realtime event")),
        6000,
      );
      ownerSocket.once("change", (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
    const taskResponse = await request(
      `/workspaces/${wid}/projects/${project.id}/tasks`,
      owner.token,
      { title: "Realtime task" },
    );
    assert.equal(taskResponse.status, 201);
    const task = (await taskResponse.json()) as {
      id: string;
      version: number;
      workflowStatusId: string;
    };
    assert.equal((await event).entityId, task.id);
    const moved = new Promise<{
      entityId: string;
      action: string;
      workflowStatusIds: string[];
    }>((resolve, reject) => {
      const timer = setTimeout(() => {
        ownerSocket.off("change", changed);
        reject(new Error("Missing scoped transition event"));
      }, 6000);
      function changed(value: {
        entityId: string;
        action: string;
        workflowStatusIds: string[];
      }) {
        if (
          value.entityId !== task.id ||
          value.action !== "task.status_changed"
        )
          return;
        clearTimeout(timer);
        ownerSocket.off("change", changed);
        resolve(value);
      }
      ownerSocket.on("change", changed);
    });
    const transitionResponse = await request(
      `/workspaces/${wid}/projects/${project.id}/tasks/${task.id}/transition`,
      owner.token,
      { version: task.version, status: "IN_PROGRESS" },
    );
    assert.equal(transitionResponse.status, 201);
    const transitioned = (await transitionResponse.json()) as {
      workflowStatusId: string;
    };
    const movedEvent = await moved;
    assert.deepEqual(movedEvent.workflowStatusIds, [
      task.workflowStatusId,
      transitioned.workflowStatusId,
    ]);
    assert.equal("changes" in movedEvent, false);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.equal(
      leaked,
      false,
      "Private project event leaked to workspace subscriber",
    );
    let notificationLeaked = false;
    memberSocket.on("notification", () => {
      notificationLeaked = true;
    });
    const notice = new Promise<{ id: string }>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Missing notification event")),
        6000,
      );
      ownerSocket.once("notification", (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
    const created = await db.notification.create({
      data: {
        outboxId: randomUUID(),
        workspaceId: wid,
        projectId: project.id,
        recipientId: owner.userId,
        kind: "TEST",
      },
    });
    assert.equal((await notice).id, created.id);
    assert.equal(notificationLeaked, false);
    // A purge audits without projectId; outsiders to the private project must not learn its id.
    memberSocket.removeAllListeners("change");
    const purged = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Missing project deletion event")),
        6000,
      );
      memberSocket.on("change", (value: Record<string, unknown>) => {
        if (value.action !== "project.deleted") return;
        clearTimeout(timer);
        resolve(value);
      });
    });
    await db.auditLog.create({
      data: {
        workspaceId: wid,
        actorId: owner.userId,
        action: "project.deleted",
        entityType: "project",
        entityId: project.id,
      },
    });
    const purgedEvent = await purged;
    assert.equal("entityId" in purgedEvent, false);
    assert.equal(JSON.stringify(purgedEvent).includes(project.id), false);
    await db.membership.delete({
      where: {
        userId_workspaceId: { userId: member.userId, workspaceId: wid },
      },
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Socket not revoked")),
        6000,
      );
      memberSocket.once("disconnect", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    assert.equal(await subscribe(ownerSocket, wid, project.id), true);
    // Logout, reset or "revoke session" elsewhere must end an open socket, not only new handshakes.
    const revoked = await register();
    const revokedSocket = await connect(revoked.token);
    await db.session.updateMany({
      where: { userId: revoked.userId },
      data: { revokedAt: new Date() },
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Socket survived session revocation")),
        6000,
      );
      revokedSocket.once("disconnect", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await assert.rejects(connect(revoked.token));
  } finally {
    sockets.forEach((socket) => socket.disconnect());
    for (const workspaceId of workspaces)
      await db.workspace.deleteMany({ where: { id: workspaceId } });
    for (const id of users) await db.user.deleteMany({ where: { id } });
    await app.close();
  }
}
run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
