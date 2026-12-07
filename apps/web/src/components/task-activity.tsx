"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { PageResult } from "@/lib/core-types";
import { Button } from "./ui/button";
import { Avatar } from "./ui/patterns";

type Activity = {
  id: string;
  action: string;
  actorName: string;
  actorId: string;
  createdAt: string;
  changes: unknown;
};
export const activityLabels: Record<string, Record<string, string>> = {
  en: {
    "project.created": "created a project",
    "project.updated": "updated a project",
    "project.archived": "archived a project",
    "project.restored": "restored a project",
    "task.created": "created this task",
    "task.updated": "updated this task",
    "task.status_changed": "changed the status",
    "task.assignees_changed": "changed the assignees",
    "task.labels_changed": "changed the labels",
    "task.bulk_updated": "updated this task in bulk",
    "task.deleted": "moved this task to trash",
    "task.restored": "restored this task",
    "task.reordered": "reordered this task",
    "task.moved": "moved this task",
    "comment.created": "commented",
    "comment.replied": "replied",
    "comment.edited": "edited a comment",
    "comment.deleted": "deleted a comment",
    "attachment.uploaded": "attached a file",
    "attachment.deleted": "removed an attachment",
    "recurrence.configured": "set the repeat schedule",
    "recurrence.paused": "paused the repeat schedule",
    "recurrence.resumed": "resumed the repeat schedule",
    "recurrence.generated": "created a recurring task",
  },
  vi: {
    "project.created": "đã tạo dự án",
    "project.updated": "đã cập nhật dự án",
    "project.archived": "đã lưu trữ dự án",
    "project.restored": "đã khôi phục dự án",
    "task.created": "đã tạo công việc",
    "task.updated": "đã cập nhật công việc",
    "task.status_changed": "đã đổi trạng thái",
    "task.assignees_changed": "đã đổi người phụ trách",
    "task.labels_changed": "đã đổi nhãn",
    "task.bulk_updated": "đã cập nhật công việc hàng loạt",
    "task.deleted": "đã chuyển công việc vào thùng rác",
    "task.restored": "đã khôi phục công việc",
    "task.reordered": "đã đổi thứ tự công việc",
    "task.moved": "đã chuyển công việc",
    "comment.created": "đã bình luận",
    "comment.replied": "đã trả lời",
    "comment.edited": "đã sửa bình luận",
    "comment.deleted": "đã xóa bình luận",
    "attachment.uploaded": "đã đính kèm tệp",
    "attachment.deleted": "đã xóa tệp đính kèm",
    "recurrence.configured": "đã đặt lịch lặp",
    "recurrence.paused": "đã tạm dừng lịch lặp",
    "recurrence.resumed": "đã tiếp tục lịch lặp",
    "recurrence.generated": "đã tạo công việc lặp lại",
  },
};

export function TaskActivity({
  base,
  locale,
  t,
}: {
  base: string;
  locale: string;
  t: CoreText;
}) {
  const [page, setPage] = useState(1);
  const activity = useQuery({
    queryKey: ["task-activity", base, page],
    queryFn: () =>
      api<PageResult<Activity>>(`${base}/activity?page=${page}&pageSize=20`),
  });
  const copy = locale.startsWith("vi") ? activityLabels.vi : activityLabels.en;
  return (
    <section className="task-history" aria-labelledby="task-activity-title">
      <div className="task-comments-heading">
        <h3 id="task-activity-title">{t.taskActivity}</h3>
        <span>{activity.data?.total ?? 0}</span>
      </div>
      {activity.isPending ? (
        <p role="status">{t.loading}</p>
      ) : activity.error ? (
        <p role="alert">
          {message(t, activity.error)}{" "}
          <Button variant="outline" onClick={() => void activity.refetch()}>
            {t.retry}
          </Button>
        </p>
      ) : activity.data.items.length ? (
        <ol className="task-comments-list">
          {activity.data.items.map((entry) => (
            <li key={entry.id}>
              <Avatar
                name={entry.actorName}
                userId={entry.actorId}
                workspaceId={base.split("/")[2]}
              />
              <div className="task-comment-content">
                <div className="task-comment-meta">
                  <strong>{entry.actorName}</strong>
                  <span>{copy?.[entry.action] ?? entry.action}</span>
                  <time dateTime={entry.createdAt}>
                    {new Intl.DateTimeFormat(locale, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(new Date(entry.createdAt))}
                  </time>
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="task-comment-empty">{t.taskActivityEmpty}</p>
      )}
      {page > 1 && (
        <Button variant="outline" onClick={() => setPage((value) => value - 1)}>
          {t.previous}
        </Button>
      )}
      {activity.data && activity.data.total > page * 20 && (
        <Button variant="outline" onClick={() => setPage((value) => value + 1)}>
          {t.next}
        </Button>
      )}
    </section>
  );
}
