import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { attachRealtime } from "../src/realtime";

const server = vi.hoisted(() => ({ on: vi.fn(), use: vi.fn() }));
vi.mock("socket.io", () => ({
  Server: class {
    on = server.on;
    use = server.use;
  },
}));

it.each(["subscribe", "revoke", "change", "notification", "disconnect"])(
  "ignores replaced and removed clients during %s",
  async (stage) => {
    const workspaceId = randomUUID();
    const newer = randomUUID();
    const workspace = vi.fn(async (_db: unknown, id: string) => id);
    const session = vi.fn(async () => ({
      userId: "u",
      expiresAt: new Date(Date.now() + 60000),
    }));
    const event = { id: randomUUID(), workspaceId, recipientId: "u" };
    const services = {
      workspace,
      session: { findUnique: session },
      auditLog: {
        findMany: async () =>
          ["change", "revoke"].includes(stage) ? [event] : [],
      },
      notification: {
        findMany: async () => (stage === "notification" ? [event] : []),
      },
    };
    const timer = vi.spyOn(globalThis, "setInterval");
    const http = new EventEmitter();
    try {
      attachRealtime(
        { get: () => services, getHttpServer: () => http } as never,
        {} as never,
      );
    } finally {
      clearInterval(timer.mock.results[0]!.value);
    }
    const poll = timer.mock.calls[0]![0] as () => Promise<void>;
    timer.mockRestore();
    const socket = Object.assign(new EventEmitter(), {
      connected: true,
      data: { identity: { userId: "u" } },
      disconnect: vi.fn(),
    });
    server.on.mock.calls.at(-1)![1](socket);
    const emitted = vi.fn();
    for (const name of ["change", "subscription-revoked", "notification"])
      socket.on(name, emitted);
    const subscribe = (id: string) =>
      new Promise<boolean>((resolve) =>
        socket.emit("subscribe", { workspaceId: id }, resolve),
      );
    const drop = () => {
      socket.connected = false;
      socket.emit("disconnect");
    };
    if (stage !== "subscribe") expect(await subscribe(workspaceId)).toBe(true);
    for (const remove of [false, true]) {
      function barrier() {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => {
          resolve = done;
        });
        return { promise, resolve };
      }
      const started = barrier();
      const release = barrier();
      workspace.mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        if (stage === "revoke" || stage === "disconnect")
          throw Error("revoked");
        return workspaceId;
      });
      const pending = stage === "subscribe" ? subscribe(workspaceId) : poll();
      await started.promise;
      if (remove) drop();
      else expect(await subscribe(newer)).toBe(true);
      release.resolve();
      expect(await pending).toBe(stage === "subscribe" ? false : undefined);
      expect(emitted).not.toHaveBeenCalled();
      expect(socket.disconnect).not.toHaveBeenCalled();
      session.mockClear();
      workspace.mockClear();
      await poll();
      if (remove) expect(session).not.toHaveBeenCalled();
      else expect(workspace.mock.calls.at(-1)?.[1]).toBe(newer);
      event.id = randomUUID();
      if (!remove && stage !== "subscribe")
        expect(await subscribe(workspaceId)).toBe(true);
    }
  },
);
