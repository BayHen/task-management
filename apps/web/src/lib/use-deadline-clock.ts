"use client";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { nextDeadlineBoundary } from "./task-deadline";

const maxTimeout = 2147483647;
const deadlineViews = new Set([
  "tasks",
  "my-tasks",
  "task",
  "dashboard",
  "workload",
  "profile-summary",
  "reports",
]);

/**
 * One timer per view (not per card): re-renders exactly when a deadline enters
 * the due-soon window or expires, and refreshes this workspace's overdue-filtered
 * views when a deadline expires. Sleep/visibility/reconnect re-sync the clock;
 * TanStack Query already refetches on focus and reconnect.
 */
export function useDeadlineClock(
  deadlines: readonly (string | null | undefined)[],
  workspaceId: string,
  // Also re-render every 30s while a deadline is pending (remaining-time text).
  countdown = false,
) {
  const client = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const key = deadlines.filter(Boolean).join("|");
  useEffect(() => {
    const list = key ? key.split("|") : [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = Date.now();
    const sync = () => {
      const current = Date.now();
      const expired = list.some((value) => {
        const deadline = Date.parse(value);
        return deadline > last && deadline <= current;
      });
      last = current;
      setNow(current);
      if (expired)
        void client.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[1] === workspaceId &&
            deadlineViews.has(String(queryKey[0])),
        });
      clearTimeout(timer);
      const boundary = nextDeadlineBoundary(list, current);
      const next =
        countdown && list.some((value) => Date.parse(value) > current)
          ? Math.min(boundary ?? Infinity, current + 30000)
          : boundary;
      if (next !== null)
        timer = setTimeout(sync, Math.min(next - current + 25, maxTimeout));
    };
    sync();
    const onVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", sync);
      window.removeEventListener("pageshow", sync);
    };
  }, [key, client, workspaceId, countdown]);
  return now;
}
