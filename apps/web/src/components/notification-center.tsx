"use client";
import { useHref } from "@/lib/route-path";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { CoreDialog } from "./core-form";
import { Button } from "./ui/button";
import { Avatar } from "./ui/patterns";
import { formatDeadlineDetail, formatDuration } from "@/lib/task-deadline";

type Notification = {
  actor?: { id: string; name: string } | null;
  id: string;
  workspaceId: string;
  projectId: string | null;
  taskId: string | null;
  kind: string;
  createdAt: string;
  readAt: string | null;
  deadlineAt?: string | null;
  taskTitle?: string | null;
};
type Page = {
  items: Notification[];
  total: number;
  unreadCount: number;
  page: number;
  pageSize: number;
};

type Preference = { inApp: boolean; email: boolean };
type Providers = { inApp: boolean; email: boolean };

export function NotificationCenter({
  workspaceId,
  t,
  locale,
  open: controlledOpen,
  onOpenChange,
}: {
  workspaceId: string;
  t: CoreText;
  locale: "vi" | "en";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const toHref = useHref();
  const client = useQueryClient();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [unread, setUnread] = useState(false);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const base = `/workspaces/${workspaceId}/notifications`;
  const notifications = useQuery({
    queryKey: ["notifications", workspaceId, unread, page],
    queryFn: () =>
      api<Page>(`${base}?page=${page}&pageSize=20&unread=${unread}`),
    refetchInterval: 30000,
  });
  const preferences = useQuery({
    queryKey: ["notification-preferences"],
    queryFn: () => api<Preference>(`${base}/preferences`),
    enabled: open,
  });
  const providers = useQuery({
    queryKey: ["notification-providers"],
    queryFn: () => api<Providers>(`${base}/providers`),
    enabled: open,
  });
  async function mutate(path: string) {
    try {
      setError("");
      await api(path, {});
      await client.invalidateQueries({
        queryKey: ["notifications", workspaceId],
      });
    } catch (cause) {
      setError(message(t, cause));
    }
  }
  async function navigate(item: Notification) {
    await mutate(`${base}/${item.id}/read`);
    setOpen(false);
    if (item.projectId && item.taskId)
      router.push(
        toHref(
          `/workspaces/${workspaceId}/projects/${item.projectId}/tasks/${item.taskId}`,
        ),
      );
    else if (item.projectId)
      router.push(
        toHref(`/workspaces/${workspaceId}/projects/${item.projectId}`),
      );
    else router.push(toHref(`/workspaces/${workspaceId}/settings`));
  }
  async function setPreference(change: Partial<Preference>) {
    try {
      setError("");
      await api(
        `${base}/preferences`,
        {
          inApp: preferences.data?.inApp ?? true,
          email: preferences.data?.email ?? false,
          ...change,
        },
        true,
        "PATCH",
      );
      await client.invalidateQueries({
        queryKey: ["notification-preferences"],
      });
    } catch (cause) {
      setError(message(t, cause));
    }
  }
  const label = (kind: string) =>
    ({
      TASK_ASSIGNED: t.notificationAssigned,
      TASK_REASSIGNED: t.notificationReassigned,
      TASK_STATUS_CHANGED: t.notificationStatus,
      COMMENT_RECEIVED: t.notificationComment,
      USER_MENTIONED: t.notificationMention,
      DEADLINE_APPROACHING: t.notificationDeadline,
      TASK_OVERDUE: t.notificationOverdue,
    })[kind] ?? t.notifications;
  /** Time-specific deadline events name the task, the deadline and the time left. */
  const describe = (item: Notification) => {
    const title = item.taskTitle;
    if (!item.deadlineAt || !title) return label(item.kind);
    const soon = item.kind === "DEADLINE_APPROACHING";
    const parts = [
      (soon ? t.notificationDueSoonTask : t.notificationOverdueTask).replace(
        "{title}",
        () => title,
      ),
      t.notificationDeadlineAt.replace("{deadline}", () =>
        formatDeadlineDetail(item.deadlineAt!),
      ),
    ];
    if (soon)
      parts.push(
        t.notificationTimeLeft.replace("{remaining}", () =>
          formatDuration(
            Date.parse(item.deadlineAt!) - Date.parse(item.createdAt),
            t,
          ),
        ),
      );
    return parts.join(" · ");
  };
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`${t.notifications}${notifications.data?.unreadCount ? ` (${notifications.data.unreadCount})` : ""}`}
        onClick={() => setOpen(true)}
      >
        <Bell size={18} />
        {notifications.data?.unreadCount ? (
          <span className="notification-badge">
            {notifications.data.unreadCount}
          </span>
        ) : null}
      </Button>
      {open && (
        <CoreDialog
          title={t.notifications}
          t={t}
          onClose={() => setOpen(false)}
        >
          <div className="notification-toolbar">
            <Button
              variant={!unread ? "default" : "ghost"}
              onClick={() => {
                setUnread(false);
                setPage(1);
              }}
            >
              {t.all}
            </Button>
            <Button
              variant={unread ? "default" : "ghost"}
              onClick={() => {
                setUnread(true);
                setPage(1);
              }}
            >
              {t.notificationUnread}
            </Button>
            <Button
              variant="ghost"
              onClick={() => void mutate(`${base}/read-all`)}
            >
              {t.notificationReadAll}
            </Button>
          </div>
          {error && <p role="alert">{error}</p>}
          {notifications.isPending ? (
            <p role="status">{t.loading}</p>
          ) : notifications.error ? (
            <p role="alert">
              {t.error}
              <Button onClick={() => void notifications.refetch()}>
                {t.retry}
              </Button>
            </p>
          ) : notifications.data?.items.length ? (
            <ul className="notification-list">
              {notifications.data.items.map((item) => (
                <li
                  key={item.id}
                  className={item.readAt ? "" : "notification-new"}
                >
                  <Button variant="ghost" onClick={() => void navigate(item)}>
                    {item.actor && (
                      <Avatar
                        name={item.actor.name}
                        userId={item.actor.id}
                        workspaceId={workspaceId}
                        size="small"
                      />
                    )}
                    {describe(item)}
                    <small>
                      {new Date(item.createdAt).toLocaleString(
                        locale === "vi" ? "vi-VN" : "en-US",
                      )}
                    </small>
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t.notificationEmpty}</p>
          )}
          <div className="notification-toolbar">
            <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
              {t.previous}
            </Button>
            <span>
              {page} /{" "}
              {Math.max(1, Math.ceil((notifications.data?.total ?? 0) / 20))}
            </span>
            <Button
              disabled={
                !notifications.data || page * 20 >= notifications.data.total
              }
              onClick={() => setPage(page + 1)}
            >
              {t.next}
            </Button>
          </div>
          <label className="notification-preference">
            <input
              type="checkbox"
              checked={preferences.data?.inApp ?? true}
              disabled={!preferences.data}
              onChange={(event) =>
                void setPreference({ inApp: event.target.checked })
              }
            />
            {t.notificationInApp}
          </label>
          <label className="notification-preference">
            <input
              type="checkbox"
              checked={preferences.data?.email ?? false}
              disabled={!preferences.data || !providers.data?.email}
              onChange={(event) =>
                void setPreference({ email: event.target.checked })
              }
            />
            {t.notificationEmail}
            {!providers.data?.email ? ` · ${t.notificationUnavailable}` : ""}
          </label>
        </CoreDialog>
      )}
    </>
  );
}
