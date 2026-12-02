"use client";
import { useEffect, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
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
function GanttLinks({ items }: { items: TaskSummary[] }) {
  const svg = useRef<SVGSVGElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  useEffect(() => {
    const node = svg.current;
    const table = node?.parentElement;
    if (!node || !table) return;
    function measure() {
      const origin = node!.getBoundingClientRect();
      const bars = new Map(
        Array.from(
          table!.querySelectorAll<HTMLElement>("[data-gantt-task]"),
        ).map((bar) => [bar.dataset.ganttTask, bar.getBoundingClientRect()]),
      );
      const next: string[] = [];
      for (const task of items) {
        const target = bars.get(task.id);
        if (!target) continue;
        for (const id of task.dependencyIds) {
          const source = bars.get(id);
          if (!source) continue;
          const x = source.right - origin.left;
          const y = source.top + source.height / 2 - origin.top;
          const tx = target.left - origin.left;
          const ty = target.top + target.height / 2 - origin.top;
          next.push(
            `M ${x} ${y} H ${x + 8} V ${ty} H ${tx} M ${tx - 4} ${ty - 3} L ${tx} ${ty} L ${tx - 4} ${ty + 3}`,
          );
        }
      }
      setPaths(next);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    for (const row of table.querySelectorAll("tr")) observer.observe(row);
    measure();
    return () => observer.disconnect();
  }, [items]);
  return (
    <svg ref={svg} className="gantt-links" aria-hidden="true">
      {paths.map((d, index) => (
        <path
          key={index}
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
        />
      ))}
    </svg>
  );
}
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
  const [treeState, setTreeState] = useState<{
    key: string;
    pages: Record<string, number>;
  }>({ key: "", pages: {} });
  const expanded = treeState.key === key ? treeState.pages : {};
  const expandedIds = Object.keys(expanded);
  const childQueries = useQueries({
    queries: expandedIds.map((id) => {
      const params = new URLSearchParams(query);
      params.set("parentId", id);
      params.set("page", String(expanded[id]));
      params.set("pageSize", "20");
      return {
        queryKey: ["task-gantt", base, params.toString()],
        queryFn: async () => {
          const result = await api<PageResult<TaskSummary>>(
            base + "?" + params,
          );
          const last = Math.max(1, Math.ceil(result.total / result.pageSize));
          if (result.page <= last) return result;
          params.set("page", String(last));
          return api<PageResult<TaskSummary>>(base + "?" + params);
        },
      };
    }),
  });
  const childResults = new Map(
    expandedIds.map((id, index) => [id, childQueries[index]!]),
  );
  const loadedMap = new Map(
    (tasks.data?.items ?? []).map((task) => [task.id, task]),
  );
  for (const result of childQueries) {
    for (const task of result.data?.items ?? []) loadedMap.set(task.id, task);
  }
  const loaded = [...loadedMap.values()];
  const byId = new Map(loaded.map((task) => [task.id, task]));
  const children = new Map<string, TaskSummary[]>();
  for (const task of loaded) {
    if (task.parentId && byId.has(task.parentId)) {
      children.set(task.parentId, [
        ...(children.get(task.parentId) ?? []),
        task,
      ]);
    }
  }
  for (const [id, result] of childResults) {
    if (result.data) children.set(id, result.data.items);
  }
  const rows: { task: TaskSummary; depth: number }[] = [];
  function append(task: TaskSummary, depth: number) {
    rows.push({ task, depth });
    if (expanded[task.id] && depth < 5) {
      for (const child of children.get(task.id) ?? []) append(child, depth + 1);
    }
  }
  for (const task of loaded) {
    if (!task.parentId || !byId.has(task.parentId)) append(task, 0);
  }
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
                  {rows.map(({ task, depth }) => {
                    const from = task.startAt || task.dueAt;
                    const to = task.dueAt || task.startAt;
                    const left = from ? timelinePosition(from, start, days) : 0;
                    const right = to
                      ? timelinePosition(to, start, days) + 100 / days
                      : 0;
                    return (
                      <tr key={task.id} className="gantt-task-row">
                        <th
                          scope="row"
                          style={{ paddingInlineStart: 8 + depth * 14 }}
                        >
                          {task.subtaskTotal > 0 && (
                            <button
                              type="button"
                              aria-expanded={!!expanded[task.id]}
                              aria-label={`${t.subtasks}: ${task.title}`}
                              onClick={() => {
                                const pages = { ...expanded };
                                if (pages[task.id]) delete pages[task.id];
                                else pages[task.id] = 1;
                                setTreeState({ key, pages });
                              }}
                            >
                              {expanded[task.id] ? "▾" : "▸"}
                            </button>
                          )}
                          {expanded[task.id] &&
                            (() => {
                              const result = childResults.get(task.id);
                              if (result?.isPending)
                                return <small role="status">{t.loading}</small>;
                              if (result?.error)
                                return (
                                  <small role="alert">
                                    {message(t, result.error)}{" "}
                                    <button
                                      type="button"
                                      onClick={() => void result.refetch()}
                                    >
                                      {t.retry}
                                    </button>
                                  </small>
                                );
                              const data = result?.data;
                              if (
                                !data ||
                                (data.page <= 1 && data.total <= data.pageSize)
                              )
                                return null;
                              return (
                                <div className="task-order">
                                  <button
                                    type="button"
                                    disabled={data.page <= 1}
                                    aria-label={`${t.previous}: ${task.title}`}
                                    onClick={() =>
                                      setTreeState({
                                        key,
                                        pages: {
                                          ...expanded,
                                          [task.id]: data.page - 1,
                                        },
                                      })
                                    }
                                  >
                                    ←
                                  </button>
                                  <small>
                                    {data.page} /{" "}
                                    {Math.max(
                                      1,
                                      Math.ceil(data.total / data.pageSize),
                                    )}
                                  </small>
                                  <button
                                    type="button"
                                    disabled={
                                      data.page * data.pageSize >= data.total
                                    }
                                    aria-label={`${t.next}: ${task.title}`}
                                    onClick={() =>
                                      setTreeState({
                                        key,
                                        pages: {
                                          ...expanded,
                                          [task.id]: data.page + 1,
                                        },
                                      })
                                    }
                                  >
                                    →
                                  </button>
                                </div>
                              );
                            })()}
                          {depth === 0 && task.parent && (
                            <small className="core-caption">
                              ↳ {task.parent.title}
                            </small>
                          )}
                          <button
                            type="button"
                            onClick={(e) => onOpen(task.id, e.currentTarget)}
                          >
                            {task.title}
                          </button>
                          {task.dependencyIds?.map((id) => (
                            <small key={id} className="core-caption">
                              {t.predecessors}:{" "}
                              {byId.get(id)?.title ?? t.outsideTimeline}
                            </small>
                          ))}
                          {task.blockedBy.length > 0 && (
                            <small className="core-caption">
                              {t.blockedByTasks}
                            </small>
                          )}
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
              <GanttLinks items={rows.map(({ task }) => task)} />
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
