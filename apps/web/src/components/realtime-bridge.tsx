"use client";
import { useCanonicalPath } from "@/lib/route-path";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { io } from "socket.io-client";
import { currentAccessToken, onAuthReset, restore } from "@/lib/api";
import { createRealtimeInvalidator } from "@/lib/query-invalidation";

export function RealtimeBridge({
  workspaceId,
  locale,
}: {
  workspaceId: string;
  locale: "vi" | "en";
}) {
  const pathname = useCanonicalPath();
  const client = useQueryClient();
  const [connected, setConnected] = useState(false);
  const projectId = pathname.match(/\/projects\/([0-9a-f-]{36})(?:\/|$)/i)?.[1];
  useEffect(() => {
    if (!workspaceId) return;
    const invalidator = createRealtimeInvalidator(client, workspaceId);
    let disposed = false;
    let refreshedAfterError = false;
    let socketToken: string | null = null;
    const endpoint = (
      process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api"
    ).replace(/\/api$/, "");
    const socket = io(endpoint, {
      path: "/api/realtime",
      transports: ["websocket"],
      autoConnect: false,
      reconnectionDelayMax: 10000,
      auth: async (reply) => {
        try {
          if (!(await restore())) throw new Error("Session ended");
          socketToken = currentAccessToken();
          reply({ token: socketToken });
        } catch {
          reply({ token: null });
        }
      },
    });
    const clear = onAuthReset(() => socket.disconnect());
    socket.on("connect", () => {
      refreshedAfterError = false;
      setConnected(true);
      socket.emit(
        "subscribe",
        { workspaceId, ...(projectId ? { projectId } : {}) },
        (ok: boolean) => {
          if (ok) invalidator.schedule(true);
          else setConnected(false);
        },
      );
    });
    socket.on("connect_error", async (error: Error) => {
      setConnected(false);
      if (disposed || refreshedAfterError || error.message !== "Unauthorized")
        return;
      refreshedAfterError = true;
      try {
        if (await restore(true, socketToken)) {
          if (!disposed) socket.connect();
        }
      } catch {
        /* The HTTP session flow presents recovery errors. */
      }
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("subscription-revoked", () => {
      setConnected(false);
      void client.invalidateQueries();
      if (currentAccessToken() && currentAccessToken() !== socketToken) {
        socket.disconnect();
        socket.connect();
      }
    });
    const seen = new Set<string>();
    socket.on(
      "change",
      (event: {
        id: string;
        entityType?: string;
        projectId?: string;
        workflowStatusIds?: string[];
      }) => {
        if (seen.has(event.id)) return;
        seen.add(event.id);
        if (seen.size > 1000) seen.clear();
        const scoped =
          event.entityType === "task" &&
          typeof event.projectId === "string" &&
          Array.isArray(event.workflowStatusIds) &&
          event.workflowStatusIds.length === 2 &&
          event.workflowStatusIds.every(
            (id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id),
          );
        invalidator.schedule(
          event.entityType !== "task",
          scoped
            ? {
                projectId: event.projectId!,
                workflowStatusIds: event.workflowStatusIds!,
              }
            : undefined,
        );
      },
    );
    socket.on(
      "notification",
      () =>
        void client.invalidateQueries({
          queryKey: ["notifications", workspaceId],
        }),
    );
    socket.connect();
    return () => {
      disposed = true;
      invalidator.dispose();
      clear();
      socket.disconnect();
    };
  }, [workspaceId, projectId, client]);
  return (
    <span className="realtime-status" role="status">
      {connected
        ? locale === "vi"
          ? "Đang đồng bộ"
          : "Live"
        : locale === "vi"
          ? "Đang kết nối lại"
          : "Reconnecting"}
    </span>
  );
}
