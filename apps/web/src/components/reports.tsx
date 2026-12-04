"use client";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, apiDownload, ApiError } from "@/lib/api";
import { usePreferences } from "@/lib/store";
import { reportText } from "@/lib/report-text";
import {
  PageResult,
  Project,
  WorkspaceMember,
  priorities,
  taskStatuses,
} from "@/lib/core-types";
import { coreDictionary } from "@/lib/core-dictionary";
import { ManagementShell, ManagementContext } from "./management-shell";
import { Button } from "./ui/button";

type Report = {
  columns: {
    key: string;
    vi: string;
    en: string;
    type?: "number" | "percent" | "date";
  }[];
  rows: Record<string, string | number | null>[];
  total: number;
  pageSize: number;
};
export function Reports({ workspaceId }: { workspaceId: string }) {
  return (
    <ManagementShell workspaceId={workspaceId} title="reports">
      {(ctx) => <ReportContent key={ctx.wid} {...ctx} />}
    </ManagementShell>
  );
}
function ReportContent({ wid, role }: ManagementContext) {
  const { locale } = usePreferences();
  const t = reportText[locale],
    core = coreDictionary[locale];
  const [filters, setFilters] = useState("kind=overview"),
    [page, setPage] = useState(1),
    [projectPage, setProjectPage] = useState(1),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const base = `/workspaces/${wid}/reports`;
  const report = useQuery({
    queryKey: ["reports", wid, filters, page, locale],
    queryFn: () =>
      api<Report>(`${base}?${filters}&page=${page}&locale=${locale}`),
  });
  const projects = useQuery({
    queryKey: ["report-projects", wid, projectPage],
    queryFn: () =>
      api<PageResult<Project>>(
        `/workspaces/${wid}/projects?archived=all&pageSize=100&page=${projectPage}`,
      ),
  });
  const members = useQuery({
    queryKey: ["members", wid],
    queryFn: () => api<WorkspaceMember[]>(`/workspaces/${wid}/members`),
  });
  const manager = role === "OWNER" || role === "MANAGER";
  const kind = new URLSearchParams(filters).get("kind") ?? "overview";
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget))
      if (typeof value === "string" && value) params.set(key, value);
    setFilters(params.toString());
    setPage(1);
    setNotice("");
  }
  async function download(format: "xlsx" | "csv") {
    setBusy(true);
    setNotice("");
    try {
      const blob = await apiDownload(
        `${base}/export/${format}?${filters}&locale=${locale}`,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `taskflow-${kind}.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(t.downloaded);
    } catch {
      setNotice(t.exportError);
    } finally {
      setBusy(false);
    }
  }
  const error = report.error ?? projects.error ?? members.error;
  return (
    <div className="analytics-dashboard">
      <h1>{t.title}</h1>
      <p className="analytics-note">{t.note}</p>
      <form className="analytics-filters core-section" onSubmit={apply}>
        <label className="analytics-field">
          <span>{t.kind}</span>
          <select name="kind" defaultValue="overview">
            {[
              "overview",
              "project-progress",
              "task-completion",
              "overdue",
              ...(manager ? ["workload", "team-metrics"] : []),
            ].map((value) => (
              <option key={value} value={value}>
                {t[value as "overview"]}
              </option>
            ))}
          </select>
        </label>
        <label className="analytics-field">
          <span>{t.project}</span>
          <select name="projectId">
            <option value="">{t.all}</option>
            {projects.data?.items.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        {projects.data && projects.data.total > 100 && (
          <div className="analytics-pager">
            <Button
              type="button"
              variant="ghost"
              disabled={projectPage === 1}
              onClick={() => setProjectPage(projectPage - 1)}
            >
              {t.previous}
            </Button>
            <span>{projectPage}</span>
            <Button
              type="button"
              variant="ghost"
              disabled={projectPage * 100 >= projects.data.total}
              onClick={() => setProjectPage(projectPage + 1)}
            >
              {t.next}
            </Button>
          </div>
        )}
        <label className="analytics-field">
          <span>{t.member}</span>
          <select name="assigneeId">
            <option value="">{t.all}</option>
            {members.data?.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.user.name}
              </option>
            ))}
          </select>
        </label>
        <label className="analytics-field">
          <span>{t.status}</span>
          <select name="status">
            <option value="">{t.all}</option>
            {taskStatuses.map((status) => (
              <option key={status} value={status}>
                {core[status as keyof typeof core] ?? status}
              </option>
            ))}
          </select>
        </label>
        <label className="analytics-field">
          <span>{t.priority}</span>
          <select name="priority">
            <option value="">{t.all}</option>
            {priorities.map((priority) => (
              <option key={priority} value={priority}>
                {core[priority as keyof typeof core] ?? priority}
              </option>
            ))}
          </select>
        </label>
        <label className="analytics-field">
          <span>{t.archive}</span>
          <select name="archived" defaultValue="exclude">
            {["exclude", "include", "only"].map((value) => (
              <option key={value} value={value}>
                {t[value as "exclude"]}
              </option>
            ))}
          </select>
        </label>
        <label className="analytics-field">
          <span>{t.from}</span>
          <input type="date" name="from" />
        </label>
        <label className="analytics-field">
          <span>{t.to}</span>
          <input type="date" name="to" />
        </label>
        <Button type="submit" disabled={busy || report.isFetching}>
          {t.apply}
        </Button>
      </form>
      <div className="core-actions">
        {(["xlsx", "csv"] as const).map((format) => (
          <Button
            key={format}
            variant="outline"
            disabled={
              busy ||
              report.isFetching ||
              !!error ||
              !report.data?.rows.length ||
              report.data.total > 5000
            }
            onClick={() => void download(format)}
          >
            {busy ? t.exporting : `${t.export} ${format.toUpperCase()}`}
          </Button>
        ))}
      </div>
      <p className="analytics-note">{t.limit}</p>
      {notice && (
        <p role={notice === t.exportError ? "alert" : "status"}>{notice}</p>
      )}
      {error ? (
        <div role="alert">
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
            <p>
              {t.total}: {report.data.total}
            </p>
            {report.data.rows.length ? (
              <div
                className="analytics-table"
                tabIndex={0}
                role="region"
                aria-label={t.title}
              >
                <table className="core-table">
                  <caption>{t[kind as "overview"]}</caption>
                  <thead>
                    <tr>
                      {report.data.columns.map((column) => (
                        <th key={column.key} scope="col">
                          {column[locale]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.data.rows.map((row, index) => (
                      <tr key={index}>
                        {report.data.columns.map((column) => {
                          const value = row[column.key];
                          const text =
                            value === null || value === undefined
                              ? t.missing
                              : column.type === "date" &&
                                  typeof value === "string"
                                ? new Intl.DateTimeFormat(locale, {
                                    dateStyle: "medium",
                                    timeZone: "Asia/Ho_Chi_Minh",
                                  }).format(new Date(value))
                                : typeof value === "number"
                                  ? new Intl.NumberFormat(locale, {
                                      style:
                                        column.type === "percent"
                                          ? "percent"
                                          : "decimal",
                                      maximumFractionDigits: 2,
                                    }).format(value)
                                  : value;
                          return <td key={column.key}>{text}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>{t.empty}</p>
            )}
            <div className="analytics-pager">
              <Button
                disabled={page === 1}
                variant="ghost"
                onClick={() => setPage(page - 1)}
              >
                {t.previous}
              </Button>
              <span>{page}</span>
              <Button
                disabled={page * report.data.pageSize >= report.data.total}
                variant="ghost"
                onClick={() => setPage(page + 1)}
              >
                {t.next}
              </Button>
            </div>
          </>
        )
      )}
    </div>
  );
}
