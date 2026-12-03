"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { io } from "socket.io-client";
import { currentAccessToken, onAuthReset, restore } from "@/lib/api";

export function RealtimeBridge({
  workspaceId,
  locale,
}: {
  workspaceId: string;
  locale: "vi" | "en";
}) {
  const pathname = usePathname();
  const client = useQueryClient();
  const [connected, setConnected] = useState(false);
  const projectId = pathname.match(/\/projects\/([0-9a-f-]{36})(?:\/|$)/i)?.[1];
  useEffect(() => {
    if (!workspaceId) return;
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
          if (!(await restore(true))) throw new Error("Session ended");
          reply({ token: currentAccessToken() });
        } catch {
          reply({ token: null });
        }
      },
    });
    const clear = onAuthReset(() => socket.disconnect());
    socket.on("connect", () => {
      setConnected(true);
      socket.emit(
        "subscribe",
        { workspaceId, ...(projectId ? { projectId } : {}) },
        (ok: boolean) => {
          if (ok) void client.invalidateQueries();
          else setConnected(false);
        },
      );
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("subscription-revoked", () => {
      setConnected(false);
      void client.invalidateQueries();
    });
    const seen = new Set<string>();
    socket.on("change", (event: { id: string }) => {
      if (seen.has(event.id)) return;
      seen.add(event.id);
      if (seen.size > 1000) seen.clear();
      void client.invalidateQueries();
    });
    socket.on(
      "notification",
      () =>
        void client.invalidateQueries({
          queryKey: ["notifications", workspaceId],
        }),
    );
    socket.connect();
    return () => {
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
