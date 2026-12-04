"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { PageResult, TaskSummary } from "@/lib/core-types";
import { Button } from "./ui/button";
import { enterpriseText } from "@/lib/enterprise-text";

const zone = "Asia/Ho_Chi_Minh";
const keyFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
const dayMs = 86400000;
function dayKey(day: Date) {
  return day.toISOString().slice(0, 10);
}
function addDays(day: Date, count: number) {
  return new Date(day.getTime() + count * dayMs);
}
export function calendarDayKey(value: string | null | undefined) {
  return value ? keyFormat.format(new Date(value)) : "";
}
export function calendarDate(day: string, end = false) {
  return new Date(
    day + (end ? "T23:59:59.999+07:00" : "T00:00:00+07:00"),
  ).toISOString();
}
export function TaskCalendar({
  base,
  filters,
  t,
  locale,
  onOpen,
  onCreate,
}: {
  base: string;
  filters: string;
  t: CoreText;
  locale: string;
  onOpen: (id: string, opener: HTMLElement) => void;
  onCreate?: (day: string) => void;
}) {
  const today = keyFormat.format(new Date());
  const [date, setDate] = useState(today);
  const [view, setView] = useState<"month" | "week" | "day">("month");
  const [pagination, setPagination] = useState({ key: "", page: 1 });
  const selected = new Date(date + "T00:00:00Z");
  const first =
    view === "month"
      ? new Date(Date.UTC(selected.getUTCFullYear(), selected.getUTCMonth(), 1))
      : selected;
  const start =
    view === "day" ? first : addDays(first, -((first.getUTCDay() + 6) % 7));
  const length = view === "month" ? 42 : view === "week" ? 7 : 1;
  const days = Array.from({ length }, (_, index) => addDays(start, index));
  const params = new URLSearchParams(filters);
  params.delete("page");
  params.set("pageSize", "100");
  params.set("calendarFrom", calendarDate(dayKey(start)));
  params.set("calendarTo", calendarDate(dayKey(days[length - 1]!), true));
  const key = base + "?" + params;
  const page = pagination.key === key ? pagination.page : 1;
  params.set("page", String(page));
  const tasks = useQuery({
    queryKey: ["task-calendar", base, params.toString()],
    queryFn: async () => {
      const result = await api<PageResult<TaskSummary>>(base + "?" + params);
      const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
      if (result.page <= lastPage) return result;
      const fallback = new URLSearchParams(params);
      fallback.set("page", String(lastPage));
      return api<PageResult<TaskSummary>>(base + "?" + fallback);
    },
  });
  const formatDay = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const heading = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(selected);
  function navigate(direction: number) {
    const offset =
      view === "month"
        ? new Date(
            Date.UTC(
              selected.getUTCFullYear(),
              selected.getUTCMonth() + direction,
              1,
            ),
          )
        : addDays(selected, direction * length);
    setDate(dayKey(offset));
  }
  return (
    <section aria-label={t.calendar} className="task-calendar">
      <div className="core-toolbar calendar-toolbar">
        <div className="task-order">
          <Button
            variant="ghost"
            aria-label={t.previous}
            onClick={() => navigate(-1)}
          >
            ←
          </Button>
          <Button variant="ghost" onClick={() => setDate(today)}>
            {t.today}
          </Button>
          <Button
            variant="ghost"
            aria-label={t.next}
            onClick={() => navigate(1)}
          >
            →
          </Button>
        </div>
        <h3>{heading}</h3>
        <label>
          <select
            aria-label={t.calendar}
            value={view}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "month" || value === "week" || value === "day")
                setView(value);
            }}
          >
            <option value="month">{t.calendarMonth}</option>
            <option value="week">{t.calendarWeek}</option>
            <option value="day">{t.calendarDay}</option>
          </select>
        </label>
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
          <div className="calendar-days" data-view={view}>
            {days.map((day) => {
              const key = dayKey(day);
              const title = formatDay.format(day);
              const items = tasks.data.items.filter((task) => {
                const from = task.startAt || task.dueAt;
                const to = task.dueAt || task.startAt;
                return (
                  from &&
                  to &&
                  keyFormat.format(new Date(from)) <= key &&
                  keyFormat.format(new Date(to)) >= key
                );
              });
              return (
                <section
                  key={key}
                  aria-label={title}
                  data-today={key === today}
                  data-outside={
                    view === "month" &&
                    day.getUTCMonth() !== selected.getUTCMonth()
                  }
                >
                  <header>
                    <time
                      dateTime={key}
                      aria-current={key === today ? "date" : undefined}
                    >
                      {title}
                    </time>
                    {onCreate && (
                      <button
                        type="button"
                        aria-label={`${t.newTask}: ${title}`}
                        onClick={() => onCreate(key)}
                      >
                        +
                      </button>
                    )}
                  </header>
                  <ul>
                    {(view === "day"
                      ? items
                      : items.slice(0, view === "month" ? 3 : 10)
                    ).map((task) => (
                      <li key={task.id}>
                        <button
                          type="button"
                          className={task.overdue ? "task-overdue" : ""}
                          onClick={(event) =>
                            onOpen(task.id, event.currentTarget)
                          }
                        >
                          {task.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                  {view !== "day" &&
                    items.length > (view === "month" ? 3 : 10) && (
                      <button
                        type="button"
                        className="calendar-more"
                        onClick={() => {
                          setDate(key);
                          setView("day");
                        }}
                      >
                        +{items.length - (view === "month" ? 3 : 10)}{" "}
                        {
                          enterpriseText[locale.startsWith("vi") ? "vi" : "en"]
                            .moreTasks
                        }
                      </button>
                    )}
                </section>
              );
            })}
          </div>
          {(tasks.data.page > 1 ||
            tasks.data.total > tasks.data.page * 100) && (
            <div className="task-order">
              <Button
                variant="ghost"
                disabled={tasks.data.page === 1}
                onClick={() =>
                  setPagination({ key, page: tasks.data.page - 1 })
                }
              >
                {t.previous}
              </Button>
              <span>
                {tasks.data.page} /{" "}
                {Math.max(1, Math.ceil(tasks.data.total / 100))}
              </span>
              <Button
                variant="ghost"
                disabled={tasks.data.total <= tasks.data.page * 100}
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
