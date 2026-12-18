import { INestApplication } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { Server, Socket } from "socket.io";
import { Env } from "./config";
import { PermissionService } from "./permission.service";
import { PrismaService } from "./prisma.service";

type Identity = { userId: string; sessionId: string };
type Subscription = { workspaceId: string; projectId?: string };

export function attachRealtime(app: INestApplication, env: Env) {
  const db = app.get(PrismaService);
  const policy = app.get(PermissionService);
  const jwt = app.get(JwtService);
  const server = new Server(app.getHttpServer(), {
    path: "/api/realtime",
    cors: { origin: env.WEB_ORIGIN, credentials: true },
    transports: ["websocket"],
  });
  const clients = new Map<
    Socket,
    { identity: Identity; subscription?: Subscription }
  >();
  const seen = new Map<string, number>();

  async function valid(identity: Identity, subscription?: Subscription) {
    const session = await db.session.findUnique({
      where: { id: identity.sessionId },
    });
    if (
      !session ||
      session.userId !== identity.userId ||
      session.revokedAt ||
      session.expiresAt <= new Date()
    )
      return false;
    if (!subscription) return true;
    try {
      if (subscription.projectId)
        await policy.project(
          db,
          subscription.workspaceId,
          subscription.projectId,
          identity.userId,
        );
      else
        await policy.workspace(db, subscription.workspaceId, identity.userId);
      return true;
    } catch {
      return false;
    }
  }

  server.use(async (socket, next) => {
    try {
      if (
        socket.handshake.headers.origin !== env.WEB_ORIGIN ||
        typeof socket.handshake.auth.token !== "string"
      )
        throw new Error("Unauthorized");
      const claims = await jwt.verifyAsync<{ sub: string; sid: string }>(
        socket.handshake.auth.token,
        {
          secret: env.JWT_SECRET,
          algorithms: ["HS256"],
          issuer: "taskflow-api",
          audience: "taskflow-web",
        },
      );
      if (
        !claims ||
        typeof claims.sub !== "string" ||
        typeof claims.sid !== "string"
      )
        throw new Error("Unauthorized");
      const identity = { userId: claims.sub, sessionId: claims.sid };
      if (!(await valid(identity))) throw new Error("Unauthorized");
      socket.data.identity = identity;
      next();
    } catch {
      next(new Error("Unauthorized"));
    }
  });

  server.on("connection", (socket) => {
    const identity = socket.data.identity as Identity;
    clients.set(socket, { identity });
    let latest = 0;
    socket.on(
      "subscribe",
      async (value: unknown, reply?: (ok: boolean) => void) => {
        const request = ++latest;
        // A disconnect or newer subscribe during the await makes this result stale.
        const current = () => socket.connected && request === latest;
        const input = value as Partial<Subscription> | null;
        const subscription =
          input &&
          typeof input.workspaceId === "string" &&
          /^[0-9a-f-]{36}$/i.test(input.workspaceId) &&
          (input.projectId === undefined ||
            (typeof input.projectId === "string" &&
              /^[0-9a-f-]{36}$/i.test(input.projectId)))
            ? {
                workspaceId: input.workspaceId,
                ...(input.projectId ? { projectId: input.projectId } : {}),
              }
            : undefined;
        try {
          const ok = !!subscription && (await valid(identity, subscription));
          if (!current()) return reply?.(false);
          clients.set(socket, { identity, ...(ok ? { subscription } : {}) });
          reply?.(ok);
        } catch {
          if (current()) clients.set(socket, { identity });
          reply?.(false);
        }
      },
    );
    socket.on("disconnect", () => clients.delete(socket));
  });

  let polling = false;
  const timer = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const now = Date.now();
      const events = await db.auditLog.findMany({
        where: {
          createdAt: { gte: new Date(now - 10000) },
          entityType: { in: ["task", "project"] },
        },
        select: {
          id: true,
          workspaceId: true,
          projectId: true,
          entityType: true,
          entityId: true,
          changes: true,
          action: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 5000,
      });
      for (const event of events) {
        if (seen.has(event.id)) continue;
        seen.set(event.id, now);
        for (const [socket, state] of clients) {
          const sub = state.subscription;
          if (
            !sub ||
            sub.workspaceId !== event.workspaceId ||
            (sub.projectId && sub.projectId !== event.projectId)
          )
            continue;
          const ok = await valid(state.identity, sub);
          // State replaced (newer subscribe) or removed (disconnect) while awaiting: skip it.
          if (clients.get(socket) !== state) continue;
          if (!ok) {
            clients.set(socket, { identity: state.identity });
            socket.emit("subscription-revoked");
            continue;
          }
          if (
            event.projectId &&
            !(await valid(state.identity, {
              workspaceId: event.workspaceId,
              projectId: event.projectId,
            }))
          )
            continue;
          if (clients.get(socket) !== state) continue;
          const workflowStatusIds =
            event.changes &&
            typeof event.changes === "object" &&
            !Array.isArray(event.changes)
              ? event.changes.workflowStatusId
              : undefined;
          socket.emit("change", {
            id: event.id,
            workspaceId: event.workspaceId,
            projectId: event.projectId,
            entityType: event.entityType,
            // Project-less events (a purged project) skip the visibility check, so omit the id.
            ...(event.projectId ? { entityId: event.entityId } : {}),
            action: event.action,
            ...(event.action === "task.status_changed" &&
            Array.isArray(workflowStatusIds) &&
            workflowStatusIds.length === 2 &&
            workflowStatusIds.every(
              (id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id),
            )
              ? { workflowStatusIds }
              : {}),
          });
        }
      }
      const notifications = await db.notification.findMany({
        where: { createdAt: { gte: new Date(now - 10000) } },
        select: {
          id: true,
          workspaceId: true,
          projectId: true,
          recipientId: true,
        },
        orderBy: { createdAt: "desc" },
        take: 5000,
      });
      for (const item of notifications) {
        if (seen.has(item.id)) continue;
        seen.set(item.id, now);
        for (const [socket, state] of clients) {
          if (
            state.identity.userId !== item.recipientId ||
            state.subscription?.workspaceId !== item.workspaceId
          )
            continue;
          if (!(await valid(state.identity, state.subscription))) continue;
          if (
            item.projectId &&
            !(await valid(state.identity, {
              workspaceId: item.workspaceId,
              projectId: item.projectId,
            }))
          )
            continue;
          if (clients.get(socket) !== state) continue;
          socket.emit("notification", { id: item.id });
        }
      }
      for (const [id, at] of seen) if (at < now - 15000) seen.delete(id);
      for (const [socket, state] of clients)
        if (
          !(await valid(state.identity, state.subscription)) &&
          clients.get(socket) === state
        )
          socket.disconnect(true);
    } catch {
      // Retry after transient database failures; clients reconcile on reconnect.
    } finally {
      polling = false;
    }
  }, 2000);
  timer.unref();
  app.getHttpServer().once("close", () => {
    clearInterval(timer);
    void server.close();
  });
}
