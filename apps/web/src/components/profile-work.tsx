"use client";
import { useHref } from "@/lib/route-path";
import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import {
  AccountProfile,
  profileText,
  recentWorkGroup,
  formatProfileDate,
} from "@/lib/profile";
import { usePreferences } from "@/lib/store";
import { coreDictionary, message } from "@/lib/core-dictionary";
import { MyTasks } from "./task-management";
import { Button } from "./ui/button";
import { Avatar } from "./ui/patterns";
import { activityLabels } from "./task-activity";
import { AnalyticsChart } from "./analytics-charts";

type Summary = {
  assigned: number;
  completed: number;
  inProgress: number;
  overdue: number;
  dueToday: number;
  upcoming: number;
  completionRate: number | null;
  onTimeRate: number | null;
  projects: {
    id: string;
    name: string;
    status: string;
    dueAt: string | null;
    taskCount: number;
    completedCount: number;
    assignedCount: number;
    role: string;
  }[];
  hasMore: boolean;
  daily: { day: string; count: number }[];
  distribution: { name: string; count: number }[];
  deadlines: {
    id: string;
    title: string;
    projectId: string;
    dueAt: string;
    deadlineAt: string | null;
  }[];
  activity: { weekly: number; monthly: number };
};
type Work = {
  id: string;
  resourceId: string;
  projectId: string;
  name: string;
  projectName: string;
  action: string;
  at: string;
  status: string;
  priority: string;
  kind: string;
  actorId: string;
};
export function ProfileWork({
  wid,
  section,
  user,
}: {
  wid: string;
  section: string;
  user: AccountProfile;
}) {
  const { locale } = usePreferences();
  const toHref = useHref();
  const p = profileText[locale];
  const t = coreDictionary[locale];
  const [days, setDays] = useState("30");
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const rangeQuery =
    from && to
      ? `&from=${encodeURIComponent(new Date(from).toISOString())}&to=${encodeURIComponent(new Date(to).toISOString())}`
      : "";
  const summary = useQuery({
    queryKey: ["profile-summary", wid, days, page, rangeQuery],
    queryFn: () =>
      api<Summary>(
        `/workspaces/${wid}/profile-work/summary?days=${days}&page=${page}${rangeQuery}`,
      ),
    enabled: section === "overview" || section === "projects",
  });
  const work = useQuery({
    queryKey: ["profile-work", wid, section, page, filter, rangeQuery],
    queryFn: () =>
      api<{ items: Work[]; hasMore: boolean }>(
        `/workspaces/${wid}/profile-work/${section === "activity" ? "activity" : "recent"}?page=${page}&filter=${filter}${rangeQuery}`,
      ),
    enabled: section === "recent" || section === "activity",
  });
  if (section === "tasks") return <MyTasks workspaceId={wid} />;
  const dateFilters = (
    <div className="core-toolbar">
      <label className="core-field">
        {locale === "vi" ? "Từ" : "From"}
        <input
          type="datetime-local"
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            setPage(1);
          }}
        />
      </label>
      <label className="core-field">
        {locale === "vi" ? "Đến" : "To"}
        <input
          type="datetime-local"
          value={to}
          min={from}
          onChange={(e) => {
            setTo(e.target.value);
            setPage(1);
          }}
        />
      </label>
      <small>{Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
    </div>
  );
  if (section === "overview" || section === "projects")
    return (
      <section>
        <label className="core-field">
          {p.range}
          <select value={days} onChange={(e) => setDays(e.target.value)}>
            {[7, 30, 90].map((n) => (
              <option key={n} value={n}>
                {n} {locale === "vi" ? "ngày" : "days"}
              </option>
            ))}
          </select>
        </label>
        {dateFilters}
        {summary.isPending ? (
          <p role="status">{t.loading}</p>
        ) : summary.error ? (
          <p role="alert">
            {message(t, summary.error)}
            <Button onClick={() => void summary.refetch()}>{t.retry}</Button>
          </p>
        ) : (
          <>
            {section === "overview" && (
              <>
                <dl className="profile-metrics">
                  {(
                    [
                      "assigned",
                      "completed",
                      "inProgress",
                      "overdue",
                      "dueToday",
                      "upcoming",
                      "completionRate",
                      "onTimeRate",
                    ] as const
                  ).map((key) => (
                    <div key={key}>
                      <dt>{p[key]}</dt>
                      <dd>
                        {key.endsWith("Rate")
                          ? summary.data[key] === null
                            ? "—"
                            : `${Math.round(summary.data[key]! * 100)}%`
                          : summary.data[key]}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="profile-hint">{p.statisticsNote}</p>
                <h3>
                  {locale === "vi"
                    ? "Hoàn thành theo thời gian"
                    : "Completed over time"}
                </h3>
                {summary.data.daily.length ? (
                  <>
                    <AnalyticsChart
                      data={summary.data.daily.map((row) => ({
                        name: row.day,
                        count: row.count,
                      }))}
                      kind="line"
                    />
                    <p>
                      {summary.data.daily
                        .map((row) => `${row.day}: ${row.count}`)
                        .join(" · ")}
                    </p>
                  </>
                ) : (
                  <p>{t.empty}</p>
                )}
                <h3>
                  {locale === "vi" ? "Phân bổ công việc" : "Work distribution"}
                </h3>
                {summary.data.distribution.length ? (
                  <>
                    <AnalyticsChart
                      data={summary.data.distribution}
                      kind="bar"
                    />
                    <p>
                      {summary.data.distribution
                        .map((row) => `${row.name}: ${row.count}`)
                        .join(" · ")}
                    </p>
                  </>
                ) : (
                  <p>{t.empty}</p>
                )}
                <p>
                  {p.activity}: 7 {locale === "vi" ? "ngày" : "days"}:{" "}
                  {summary.data.activity.weekly} · 30{" "}
                  {locale === "vi" ? "ngày" : "days"}:{" "}
                  {summary.data.activity.monthly}
                </p>
                <h3>
                  {locale === "vi" ? "Hạn chót sắp tới" : "Upcoming deadlines"}
                </h3>
                {summary.data.deadlines.length ? (
                  summary.data.deadlines.map((task) => (
                    <p key={task.id}>
                      <Link
                        href={toHref(
                          `/workspaces/${wid}/projects/${task.projectId}/tasks/${task.id}`,
                        )}
                      >
                        {task.title}
                      </Link>{" "}
                      ·{" "}
                      {new Intl.DateTimeFormat(locale, {
                        timeZone: user.preferences.timezone,
                        dateStyle: "medium",
                      }).format(new Date(task.deadlineAt ?? task.dueAt))}
                    </p>
                  ))
                ) : (
                  <p>{t.empty}</p>
                )}
              </>
            )}
            <h2>{p.projects}</h2>
            {!summary.data.projects.length ? (
              <p>{t.empty}</p>
            ) : (
              <div className="profile-projects">
                {summary.data.projects.map((project) => (
                  <Link
                    key={project.id}
                    href={toHref(`/workspaces/${wid}/projects/${project.id}`)}
                  >
                    <h3>{project.name}</h3>
                    <span>
                      {t[project.status as keyof typeof t] ?? project.status}
                    </span>
                    <p>
                      {project.completedCount}/{project.taskCount} {p.completed}{" "}
                      · {project.assignedCount} {p.assigned}
                    </p>
                    <p>{t[project.role as keyof typeof t] ?? project.role}</p>
                    <progress
                      max={100}
                      value={
                        project.taskCount
                          ? (project.completedCount / project.taskCount) * 100
                          : 0
                      }
                      aria-label={t.progress}
                    />
                    {project.dueAt && (
                      <time>
                        {formatProfileDate(project.dueAt, user.preferences)}
                      </time>
                    )}
                  </Link>
                ))}
              </div>
            )}
            <div className="core-pager">
              <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
                {t.previous}
              </Button>
              <span>{page}</span>
              <Button
                disabled={!summary.data.hasMore}
                onClick={() => setPage(page + 1)}
              >
                {t.next}
              </Button>
            </div>
          </>
        )}
      </section>
    );
  return (
    <section>
      <h2>{section === "activity" ? p.activity : p.recent}</h2>
      {dateFilters}
      <div className="core-toolbar">
        <label>
          {p.all}
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(1);
            }}
          >
            {(["all", "viewed", "edited", "created", "completed"] as const)
              .filter((key) => section !== "activity" || key !== "viewed")
              .map((key) => (
                <option key={key} value={key}>
                  {p[key]}
                </option>
              ))}
          </select>
        </label>
        {section === "recent" && (
          <Button
            variant="outline"
            onClick={async () => {
              try {
                await api(
                  `/workspaces/${wid}/profile-work/viewed`,
                  undefined,
                  true,
                  "DELETE",
                );
                await work.refetch();
              } catch (cause) {
                setError(message(t, cause));
              }
            }}
          >
            {p.clear}
          </Button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {work.isPending ? (
        <p role="status">{t.loading}</p>
      ) : work.error ? (
        <p role="alert">
          {message(t, work.error)}
          <Button onClick={() => void work.refetch()}>{t.retry}</Button>
        </p>
      ) : !work.data.items.length ? (
        <p>{t.empty}</p>
      ) : (
        <div className="profile-work-list">
          {(["today", "yesterday", "week", "earlier"] as const).map((group) => {
            const items = work.data.items.filter(
              (item) => recentWorkGroup(item.at, user.preferences) === group,
            );
            return items.length ? (
              <section key={group}>
                <h3>{p[group]}</h3>
                {items.map((item) => (
                  <article key={`${item.action}:${item.id}`}>
                    <Avatar name={user.name} userId={user.id} own />
                    <div>
                      <small>
                        {item.kind === "task" ? t.task : p.projects} ·{" "}
                        {item.resourceId.slice(0, 8)}
                      </small>
                      <Link
                        href={toHref(
                          `/workspaces/${wid}/projects/${item.projectId}${item.kind === "task" ? `/tasks/${item.resourceId}` : ""}`,
                        )}
                      >
                        {item.name}
                      </Link>
                      <p>
                        {item.projectName} ·{" "}
                        {t[item.status as keyof typeof t] ?? item.status} ·{" "}
                        {t[item.priority as keyof typeof t] ?? item.priority}
                      </p>
                      <small>
                        {item.action === "viewed"
                          ? p.viewed
                          : (activityLabels[locale]?.[item.action] ??
                            item.action)}
                      </small>
                    </div>
                    <time dateTime={item.at}>
                      {formatProfileDate(item.at, user.preferences, true)}
                    </time>
                  </article>
                ))}
              </section>
            ) : null;
          })}
        </div>
      )}
      <div className="core-pager">
        <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
          {t.previous}
        </Button>
        <span>{page}</span>
        <Button
          disabled={!work.data?.hasMore}
          onClick={() => setPage(page + 1)}
        >
          {t.next}
        </Button>
      </div>
    </section>
  );
}
