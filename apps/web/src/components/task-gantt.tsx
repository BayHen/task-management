"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import {
  PageResult,
  Project,
  TaskSummary,
  dateInput,
  dateValue,
} from "@/lib/core-types";
import { timelinePosition } from "@/lib/timeline";
import { Button } from "./ui/button";

const dayMs = 86400000;
export function TaskGantt({
  project,
  base,
  filters,
  t,
  locale,
  onOpen,
}: {
  project: Project;
  base: string;
  filters: string;
  t: CoreText;
  locale: string;
  onOpen: (id: string, opener: HTMLElement) => void;
}) {
  const [start, setStart] = useState(() => dateInput(new Date().toISOString()));
  const [zoom, setZoom] = useState<"day" | "week" | "month">("week");
  const [unscheduled, setUnscheduled] = useState(false);
  const [pagination, setPagination] = useState({ key: "", page: 1 });
  const days = zoom === "day" ? 7 : zoom === "week" ? 21 : 42;
  const startTime = Date.parse(start + "T00:00:00Z");
  const end = new Date(startTime + (days - 1) * dayMs)
    .toISOString()
    .slice(0, 10);
  const query = new URLSearchParams(filters);
  query.delete("page");
  query.set("pageSize", "50");
  query.set("sort", "position");
  query.set("direction", "asc");
  query.set("unscheduled", String(unscheduled));
  if (!unscheduled) {
    query.set("calendarFrom", dateValue(start)!);
    query.set("calendarTo", dateValue(end, true)!);
  }
  const key = base + "?" + query;
  query.set("page", String(pagination.key === key ? pagination.page : 1));
  const tasks = useQuery({
    queryKey: ["task-gantt", base, query.toString()],
    queryFn: async () => {
      const result = await api<PageResult<TaskSummary>>(base + "?" + query);
      const last = Math.max(1, Math.ceil(result.total / result.pageSize));
      if (result.page <= last) return result;
      const fallback = new URLSearchParams(query);
      fallback.set("page", String(last));
      return api<PageResult<TaskSummary>>(base + "?" + fallback);
    },
  });
  const rows = tasks.data?.items ?? [];
  const format = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const ticks = Array.from(
    { length: days },
    (_, i) => new Date(startTime + i * dayMs),
  );
  const today = timelinePosition(new Date().toISOString(), start, days);
  return (
    <section aria-label={t.gantt}>
      <div className="core-toolbar">
        <Button
          variant="ghost"
          aria-label={t.previous}
          onClick={() =>
            setStart(
              new Date(startTime - days * dayMs).toISOString().slice(0, 10),
            )
          }
        >
          ←
        </Button>
        <Button
          variant="ghost"
          onClick={() => setStart(dateInput(new Date().toISOString()))}
        >
          {t.today}
        </Button>
        <Button
          variant="ghost"
          aria-label={t.next}
          onClick={() =>
            setStart(
              new Date(startTime + days * dayMs).toISOString().slice(0, 10),
            )
          }
        >
          →
        </Button>
        <select
          aria-label={t.gantt}
          value={zoom}
          onChange={(e) => {
            if (
              e.target.value === "day" ||
              e.target.value === "week" ||
              e.target.value === "month"
            )
              setZoom(e.target.value);
          }}
        >
          <option value="day">{t.calendarDay}</option>
          <option value="week">{t.calendarWeek}</option>
          <option value="month">{t.calendarMonth}</option>
        </select>
        <label className="core-inline-check">
          <input
            type="checkbox"
            checked={unscheduled}
            onChange={(e) => setUnscheduled(e.target.checked)}
          />
          {t.unscheduled}
        </label>
        <span>
          {format.format(ticks[0])} – {format.format(ticks[days - 1])}
        </span>
      </div>
      {tasks.isPending ? (
        <p role="status">{t.loading}</p>
      ) : tasks.error ? (
        <p role="alert">
          {message(t, tasks.error)}{" "}
          <Button onClick={() => void tasks.refetch()}>{t.retry}</Button>
        </p>
      ) : (
        <>
          <div
            className="gantt-scroll"
            tabIndex={0}
            role="region"
            aria-label={t.gantt}
          >
            <div className="gantt-canvas">
              <table className="gantt-table">
                <thead>
                  <tr>
                    <th scope="col">{t.title}</th>
                    <th scope="col">
                      <div className="gantt-ticks">
                        {ticks
                          .filter(
                            (_, i) =>
                              zoom === "day" ||
                              i % (zoom === "week" ? 3 : 7) === 0,
                          )
                          .map((tick) => (
                            <time
                              key={tick.toISOString()}
                              style={{
                                left:
                                  timelinePosition(
                                    tick.toISOString(),
                                    start,
                                    days,
                                  ) + "%",
                              }}
                            >
                              {format.format(tick)}
                            </time>
                          ))}
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {project.milestones
                    .filter(
                      (m) =>
                        m.dueAt &&
                        dateInput(m.dueAt) >= start &&
                        dateInput(m.dueAt) <= end,
                    )
                    .map((m) => (
                      <tr key={m.id}>
                        <th scope="row">
                          <button
                            type="button"
                            onClick={() => setStart(dateInput(m.dueAt))}
                          >
                            {m.name}
                          </button>
                        </th>
                        <td>
                          <div className="gantt-track">
                            <button
                              type="button"
                              onClick={() => setStart(dateInput(m.dueAt))}
                              className="gantt-milestone"
                              style={{
                                left:
                                  timelinePosition(m.dueAt!, start, days) + "%",
                              }}
                              title={m.name}
                            >
                              ◆
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  {rows.map((task) => {
                    const from = task.startAt || task.dueAt;
                    const to = task.dueAt || task.startAt;
                    const left = from ? timelinePosition(from, start, days) : 0;
                    const right = to
                      ? timelinePosition(to, start, days) + 100 / days
                      : 0;
                    return (
                      <tr key={task.id} className="gantt-task-row">
                        <th scope="row">
                          <button
                            type="button"
                            onClick={(e) => onOpen(task.id, e.currentTarget)}
                          >
                            {task.title}
                          </button>
                        </th>
                        <td>
                          <div className="gantt-track">
                            {dateInput(new Date().toISOString()) >= start &&
                              dateInput(new Date().toISOString()) <= end && (
                                <span
                                  className="gantt-today"
                                  style={{ left: today + "%" }}
                                />
                              )}
                            {from && to ? (
                              <button
                                type="button"
                                className="gantt-bar"
                                data-gantt-task={task.id}
                                style={{
                                  left: left + "%",
                                  width:
                                    Math.min(
                                      100 - left,
                                      Math.max(100 / days, right - left),
                                    ) + "%",
                                  backgroundColor: task.workflowStatus.color,
                                }}
                                aria-label={`${task.title} · ${task.progress}%`}
                                onClick={(e) =>
                                  onOpen(task.id, e.currentTarget)
                                }
                              >
                                <span style={{ width: task.progress + "%" }} />
                                {task.progress}%
                              </button>
                            ) : (
                              <span>{t.unscheduled}</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {!tasks.data.items.length && <p>{t.empty}</p>}
          {(tasks.data.page > 1 || tasks.data.total > tasks.data.page * 50) && (
            <div className="task-order">
              <Button
                disabled={tasks.data.page <= 1}
                onClick={() =>
                  setPagination({ key, page: tasks.data.page - 1 })
                }
              >
                {t.previous}
              </Button>
              <span>
                {tasks.data.page} /{" "}
                {Math.max(1, Math.ceil(tasks.data.total / 50))}
              </span>
              <Button
                disabled={tasks.data.total <= tasks.data.page * 50}
                onClick={() =>
                  setPagination({ key, page: tasks.data.page + 1 })
                }
              >
                {t.next}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
