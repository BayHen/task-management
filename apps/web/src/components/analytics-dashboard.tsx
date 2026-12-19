"use client";
import { useHref } from "@/lib/route-path";
import { useState, type FormEvent, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { Analytics, analyticsText, reportingRange } from "@/lib/analytics";
import { coreDictionary } from "@/lib/core-dictionary";
import {
  PageResult,
  Project,
  WorkspaceMember,
  priorities,
  taskStatuses,
  TaskConfiguration,
} from "@/lib/core-types";
import { Button } from "./ui/button";
import { WorkloadSummary } from "./workload-summary";

const AnalyticsChart = dynamic(
  () => import("./analytics-charts").then((m) => m.AnalyticsChart),
  { ssr: false },
);

export function AnalyticsDashboard({
  wid,
  locale,
  projectId = "",
  role,
}: {
  wid: string;
  locale: "vi" | "en";
  projectId?: string;
  role: string;
}) {
  const t = analyticsText[locale],
    core = coreDictionary[locale];
  const [filters, setFilters] = useState(
    projectId ? `projectId=${projectId}&archived=include` : "",
  );
  const [selectedProject, setSelectedProject] = useState(projectId);
  const [period, setPeriod] = useState("all");
  const [page, setPage] = useState(1);
  const [range, setRange] = useState({ from: "", to: "" });
  const root = `/workspaces/${wid}`;
  const toHref = useHref();
  const projects = useQuery({
    queryKey: ["analytics-project-options", wid, page],
    queryFn: () =>
      api<PageResult<Project>>(
        `${root}/projects?pageSize=100&page=${page}&archived=all`,
      ),
  });
  const members = useQuery({
    queryKey: ["members", wid],
    queryFn: () => api<WorkspaceMember[]>(`${root}/members`),
  });
  const configuration = useQuery({
    queryKey: ["task-configuration", wid, selectedProject],
    queryFn: () =>
      api<TaskConfiguration>(
        `${root}/projects/${selectedProject}/task-configuration`,
      ),
    enabled: !!selectedProject,
  });
  const report = useQuery({
    queryKey: ["dashboard", wid, filters],
    queryFn: () => api<Analytics>(`${root}/dashboard?${filters}`),
  });
  const label = (value: string) => core[value as keyof typeof core] ?? value;
  const formatDate = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeZone: "Asia/Ho_Chi_Minh",
    }).format(new Date(value));
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget))
      if (typeof value === "string" && value) params.set(key, value);
    if (projectId) params.set("projectId", projectId);
    setFilters(params.toString());
  }
  function field(name: string, title: string, children: ReactNode) {
    return (
      <label className="analytics-field">
        <span>{title}</span>
        <select
          name={name}
          defaultValue={
            name === "archived" ? (projectId ? "include" : "exclude") : ""
          }
        >
          {name !== "archived" && <option value="">{t.all}</option>}
          {children}
        </select>
      </label>
    );
  }
  function chart(
    title: string,
    rows: { name: string; count: number; fill?: string }[],
    kind: "bar" | "line" | "donut",
  ) {
    return (
      <section className="core-section">
        <h3>{title}</h3>
        {rows.length ? (
          <>
            <AnalyticsChart data={rows} kind={kind} />
            <details>
              <summary>{t.table}</summary>
              <table className="core-table">
                <caption>{title}</caption>
                <thead>
                  <tr>
                    <th scope="col">{title}</th>
                    <th scope="col">{t.tasks}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={index}>
                      <th scope="row">{row.name}</th>
                      <td>{row.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        ) : (
          <p>{t.empty}</p>
        )}
      </section>
    );
  }
  const error =
    report.error ?? projects.error ?? members.error ?? configuration.error;
  return (
    <section className="analytics-dashboard" aria-label={t.title}>
      <h2>{t.title}</h2>
      <form className="analytics-filters core-section" onSubmit={apply}>
        {!projectId && (
          <label className="analytics-field">
            <span>{t.project}</span>
            <select
              name="projectId"
              value={selectedProject}
              onChange={(e) => setSelectedProject(e.target.value)}
            >
              <option value="">{t.all}</option>
              {selectedProject &&
                !projects.data?.items.some((p) => p.id === selectedProject) && (
                  <option value={selectedProject}>{selectedProject}</option>
                )}
              {projects.data?.items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {projects.data && projects.data.total > 100 && (
          <div className="analytics-pager">
            <Button
              type="button"
              variant="ghost"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              {t.previous}
            </Button>
            <span>{page}</span>
            <Button
              type="button"
              variant="ghost"
              disabled={page * 100 >= projects.data.total}
              onClick={() => setPage(page + 1)}
            >
              {t.next}
            </Button>
          </div>
        )}
        {field(
          "assigneeId",
          t.assignee,
          members.data?.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.user.name}
            </option>
          )),
        )}
        {field(
          "status",
          t.status,
          taskStatuses.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          )),
        )}
        {selectedProject &&
          field(
            "workflowStatusId",
            t.distribution,
            configuration.data?.statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            )),
          )}
        {field(
          "priority",
          t.priority,
          priorities.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          )),
        )}
        {field(
          "archived",
          t.archived,
          ["exclude", "include", "only"].map((s) => (
            <option key={s} value={s}>
              {t[s as "exclude" | "include" | "only"]}
            </option>
          )),
        )}
        <label className="analytics-field">
          <span>{t.period}</span>
          <select
            value={period}
            onChange={(e) => {
              setPeriod(e.target.value);
              setRange(
                e.target.value === "all" || e.target.value === "custom"
                  ? { from: "", to: "" }
                  : reportingRange(e.target.value),
              );
            }}
          >
            {["all", "today", "week", "month", "custom"].map((s) => (
              <option key={s} value={s}>
                {t[s as "all" | "today" | "week" | "month" | "custom"]}
              </option>
            ))}
          </select>
        </label>
        {period !== "all" && (
          <>
            <label className="analytics-field">
              <span>{t.from}</span>
              <input
                name="from"
                type="date"
                value={range.from}
                max={range.to || undefined}
                required
                onChange={(e) => {
                  setPeriod("custom");
                  setRange({ ...range, from: e.target.value });
                }}
              />
            </label>
            <label className="analytics-field">
              <span>{t.to}</span>
              <input
                name="to"
                type="date"
                min={range.from || undefined}
                value={range.to}
                required
                onChange={(e) => {
                  setPeriod("custom");
                  setRange({ ...range, to: e.target.value });
                }}
              />
            </label>
          </>
        )}
        <Button type="submit" disabled={report.isFetching}>
          {t.apply}
        </Button>
      </form>
      <p className="analytics-note">{t.basis}</p>
      {error ? (
        <div role="alert" className="error-panel">
          <p>
            {error instanceof ApiError && [403, 404].includes(error.status)
              ? t.denied
              : t.error}
          </p>
          <Button
            onClick={() => {
              void report.refetch();
              void projects.refetch();
              void members.refetch();
              if (selectedProject) void configuration.refetch();
            }}
          >
            {t.retry}
          </Button>
        </div>
      ) : report.isPending ? (
        <p role="status">{t.loading}</p>
      ) : (
        report.data && (
          <>
            <div className="stat-grid analytics-stats">
              {(
                [
                  "projects",
                  "activeProjects",
                  "completedProjects",
                  "tasks",
                  "completed",
                  "remaining",
                  "inProgress",
                  "overdue",
                  "upcoming",
                  "completionRate",
                  "onTimeRate",
                  "estimatedMinutes",
                  "missingEstimates",
                ] as const
              ).map((key) => (
                <section className="stat" key={key}>
                  <span>
                    {
                      t[
                        key === "completionRate"
                          ? "rate"
                          : key === "onTimeRate"
                            ? "onTime"
                            : key === "estimatedMinutes"
                              ? "effort"
                              : key === "missingEstimates"
                                ? "missing"
                                : key
                      ]
                    }
                  </span>
                  <strong>
                    {report.data[key] === null
                      ? t.unavailable
                      : `${report.data[key]}${key.endsWith("Rate") ? "%" : ""}`}
                  </strong>
                </section>
              ))}
            </div>
            <div className="analytics-grid">
              {chart(
                t.distribution,
                report.data.status.map((status) => ({
                  ...status,
                  fill: status.color,
                })),
                "donut",
              )}
              {chart(
                t.priorities,
                report.data.priority.map((p) => ({
                  ...p,
                  name: label(p.name),
                })),
                "bar",
              )}
            </div>
            {chart(
              t.trends,
              report.data.trends.map((p) => ({ name: p.day, count: p.count })),
              "line",
            )}
            <p className="analytics-note">{t.history}</p>
            <section className="core-section">
              <h3>
                {t.milestones}: {report.data.completedMilestones}/
                {report.data.milestoneCount}
              </h3>
              <progress
                value={report.data.completedMilestones}
                max={report.data.milestoneCount || 1}
                aria-label={t.milestones}
              />
              {report.data.milestones.length ? (
                <ul>
                  {report.data.milestones.map((m) => (
                    <li key={m.id}>
                      <Link href={toHref(`${root}/projects/${m.projectId}`)}>
                        {m.name}
                      </Link>{" "}
                      · {m.completedAt ? t.completed : t.remaining} ·{" "}
                      {m.dueAt ? formatDate(m.dueAt) : t.unavailable}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t.empty}</p>
              )}
            </section>
            <section className="core-section">
              <h3>{t.progress}</h3>
              {report.data.progress.length ? (
                <div className="analytics-table">
                  <table className="core-table">
                    <thead>
                      <tr>
                        <th scope="col">{t.project}</th>
                        <th scope="col">{t.completed}</th>
                        <th scope="col">{t.rate}</th>
                        <th scope="col">{t.health}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.data.progress.map((p) => (
                        <tr key={p.id}>
                          <th scope="row">
                            <Link href={toHref(`${root}/projects/${p.id}`)}>
                              {p.name}
                            </Link>
                          </th>
                          <td>
                            {p.completed}/{p.total}
                          </td>
                          <td>
                            <progress
                              value={p.completionRate}
                              max={100}
                              aria-label={`${p.name}: ${p.completionRate}%`}
                            />{" "}
                            {p.completionRate}%
                          </td>
                          <td>
                            {
                              t[
                                p.health as
                                  | "on-track"
                                  | "at-risk"
                                  | "blocked"
                                  | "no-data"
                              ]
                            }
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>{t.empty}</p>
              )}
            </section>
            <div className="analytics-deadlines">
              <section className="core-section">
                <h3>{t.deadlines}</h3>
                {report.data.deadlines.length ? (
                  <ul>
                    {report.data.deadlines.map((task) => (
                      <li key={task.id}>
                        <Link
                          href={toHref(
                            `${root}/projects/${task.projectId}/tasks/${task.id}`,
                          )}
                        >
                          {task.title}
                        </Link>{" "}
                        ·{" "}
                        <time dateTime={task.deadlineAt ?? task.dueAt}>
                          {formatDate(task.deadlineAt ?? task.dueAt)}
                        </time>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{t.empty}</p>
                )}
              </section>
            </div>
            {(role === "OWNER" || role === "MANAGER") && (
              <WorkloadSummary
                key={filters}
                wid={wid}
                locale={locale}
                filters={filters}
              />
            )}
          </>
        )
      )}
    </section>
  );
}
