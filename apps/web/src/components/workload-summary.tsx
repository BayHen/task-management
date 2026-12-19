"use client";
import { useHref } from "@/lib/route-path";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { analyticsText } from "@/lib/analytics";
import { Button } from "./ui/button";

type Workload = {
  total: number;
  heatmapFrom: string;
  heatmapTo: string;
  items: {
    userId: string;
    name: string;
    assigned: number;
    active: number;
    completed: number;
    overdue: number;
    upcoming: number;
    allocatedTasks: number;
    allocatedMinutes: number | null;
    missingEstimates: number;
    capacityMinutesPerWeek: number | null;
    capacityState: "unknown" | "incomplete" | "over" | "within";
    projects: { id: string; name: string; assigned: number }[];
    days: { day: string; count: number }[];
  }[];
};

export function WorkloadSummary({
  wid,
  locale,
  filters,
}: {
  wid: string;
  locale: "vi" | "en";
  filters: string;
}) {
  const t = analyticsText[locale];
  const toHref = useHref();
  const [page, setPage] = useState(1),
    [dayPage, setDayPage] = useState(0),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  const base = `/workspaces/${wid}/workload`;
  const data = useQuery({
    queryKey: ["workload", wid, filters, page],
    queryFn: () => api<Workload>(`${base}?${filters}&page=${page}`),
  });
  async function save(event: FormEvent<HTMLFormElement>, userId: string) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("capacity");
    setBusy(true);
    setError(false);
    try {
      await api(
        `${base}/${userId}/capacity`,
        { capacityMinutesPerWeek: value === "" ? null : Number(value) },
        true,
        "PATCH",
      );
      await data.refetch();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const totalDays = data.data
    ? Math.round(
        (Date.parse(data.data.heatmapTo) - Date.parse(data.data.heatmapFrom)) /
          86400000,
      )
    : 0;
  const days = data.data
    ? Array.from(
        { length: Math.min(31, Math.max(0, totalDays - dayPage * 31)) },
        (_, i) =>
          new Date(
            Date.parse(data.data!.heatmapFrom) +
              (dayPage * 31 + i) * 86400000 +
              7 * 3600000,
          )
            .toISOString()
            .slice(0, 10),
      )
    : [];
  const round = (n: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
  return (
    <section id="workload" className="core-section" aria-label={t.workload}>
      <h3>{t.workload}</h3>
      <p className="analytics-note">{t.workloadNote}</p>
      {data.isPending ? (
        <p role="status">{t.loading}</p>
      ) : data.error || error ? (
        <div role="alert">
          <p>{t.error}</p>
          <Button
            onClick={() => {
              setError(false);
              void data.refetch();
            }}
          >
            {t.retry}
          </Button>
        </div>
      ) : (
        data.data && (
          <>
            <div className="analytics-table">
              <table className="core-table workload-table">
                <caption>{t.workload}</caption>
                <thead>
                  <tr>
                    {[
                      t.assignee,
                      t.tasks,
                      t.remaining,
                      t.completed,
                      t.overdue,
                      t.upcoming,
                      t.allocated,
                      t.effort,
                      t.missing,
                      t.capacity,
                      t.health,
                      t.projects,
                    ].map((title, i) => (
                      <th key={i} scope="col">
                        {title}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.data.items.map((m) => (
                    <tr key={m.userId}>
                      <th scope="row">{m.name}</th>
                      <td>{m.assigned}</td>
                      <td>{m.active}</td>
                      <td>{m.completed}</td>
                      <td>{m.overdue}</td>
                      <td>{m.upcoming}</td>
                      <td>{round(m.allocatedTasks)}</td>
                      <td>
                        {m.allocatedMinutes === null
                          ? t.unavailable
                          : round(m.allocatedMinutes)}
                      </td>
                      <td>{m.missingEstimates}</td>
                      <td>
                        <form
                          key={m.capacityMinutesPerWeek ?? "unset"}
                          onSubmit={(event) => void save(event, m.userId)}
                        >
                          <input
                            type="number"
                            name="capacity"
                            min={0}
                            max={10080}
                            step={1}
                            defaultValue={m.capacityMinutesPerWeek ?? ""}
                            aria-label={`${t.capacity}: ${m.name}`}
                          />
                          <Button type="submit" disabled={busy}>
                            {t.save}
                          </Button>
                        </form>
                      </td>
                      <td>{t[m.capacityState]}</td>
                      <td>
                        {m.projects.map((p) => (
                          <div key={p.id}>
                            <Link
                              href={toHref(
                                `/workspaces/${wid}/projects/${p.id}`,
                              )}
                            >
                              {p.name}: {p.assigned}
                            </Link>
                          </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="analytics-pager">
              <Button
                variant="ghost"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                {t.memberPrev}
              </Button>
              <span>{page}</span>
              <Button
                variant="ghost"
                disabled={page * 100 >= data.data.total}
                onClick={() => setPage(page + 1)}
              >
                {t.memberNext}
              </Button>
            </div>
            <h4>{t.heatmap}</h4>
            <div className="analytics-pager">
              <Button
                variant="ghost"
                disabled={dayPage === 0}
                onClick={() => setDayPage(dayPage - 1)}
              >
                {t.memberPrev}
              </Button>
              <span>
                {days[0]} – {days.at(-1)}
              </span>
              <Button
                variant="ghost"
                disabled={(dayPage + 1) * 31 >= totalDays}
                onClick={() => setDayPage(dayPage + 1)}
              >
                {t.memberNext}
              </Button>
            </div>
            <div className="analytics-table">
              <table className="core-table analytics-heatmap">
                <caption>{t.heatmap}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.assignee}</th>
                    {days.map((day) => (
                      <th scope="col" key={day}>
                        {day}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.data.items.map((m) => (
                    <tr key={m.userId}>
                      <th scope="row">{m.name}</th>
                      {days.map((day) => {
                        const count =
                          m.days.find((d) => d.day === day)?.count ?? 0;
                        return (
                          <td
                            key={day}
                            className={count > 0 ? "heatmap-filled" : ""}
                          >
                            {count}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )
      )}
    </section>
  );
}
