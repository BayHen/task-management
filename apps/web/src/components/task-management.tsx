"use client";
import { useHref } from "@/lib/route-path";
import { useRememberRecent } from "./recent-items";
import { TaskGantt } from "./task-gantt";
import { TaskCalendar, calendarDate, calendarDayKey } from "./task-calendar";
import { KanbanBoard } from "./kanban-board";
import { AdvancedTaskDetails } from "./advanced-task";
import { TaskComments } from "./task-comments";
import { TaskAttachments } from "./task-attachments";
import { TaskRecurrence } from "./task-recurrence";
import { Fragment, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, ArrowUp, ArrowDown, ListTodo, Pencil } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { currentRows, newerTask, taskChanged } from "@/lib/edit-conflict";
import { invalidateTaskMove } from "@/lib/query-invalidation";
import { Avatar, PriorityIndicator, StatusBadge } from "./ui/patterns";
import { CoreText, message } from "@/lib/core-dictionary";
import { usePreferences } from "@/lib/store";
import {
  Task,
  TaskSummary,
  Project,
  ProjectMember,
  PageResult,
  priorities,
  taskStatuses,
  taskTransitions,
  TaskConfiguration,
  WorkflowStatus,
  workflowName,
  dateInput,
  dateValue,
  displayDate,
  PersonalTaskSettings,
  PersonalTaskView,
  PersonalViews,
  defaultPersonalTaskSettings,
} from "@/lib/core-types";
import { ManagementShell, ManagementContext } from "./management-shell";
import { CoreDialog, Field } from "./core-form";
import {
  defaultCompletionTime,
  deadlineState,
  formatDeadline,
  formatDeadlineDetail,
  formatDuration,
  scheduleKind,
} from "@/lib/task-deadline";
import { useDeadlineClock } from "@/lib/use-deadline-clock";
import { DeadlineBadge } from "./deadline-badge";
import { Button } from "./ui/button";
function text(t: CoreText, key: string) {
  return t[key as keyof CoreText] ?? key;
}
function AssigneeFields({
  t,
  members,
  selected = [],
  workspaceId,
}: {
  t: CoreText;
  members: ProjectMember[];
  selected?: string[];
  workspaceId: string;
}) {
  return (
    <fieldset className="core-field">
      <legend>{t.assignees}</legend>
      <div className="core-checks">
        {members
          .filter((m) => m.membership.role !== "VIEWER")
          .map((m) => (
            <label key={m.userId}>
              <input
                type="checkbox"
                name="assigneeIds"
                value={m.userId}
                defaultChecked={selected.includes(m.userId)}
              />
              <Avatar
                name={m.membership.user.name}
                userId={m.userId}
                workspaceId={workspaceId}
                size="small"
              />
              {m.membership.user.name}
            </label>
          ))}
      </div>
    </fieldset>
  );
}
function TaskFields({
  t,
  task,
  initialDate,
  calendarDates = false,
}: {
  t: CoreText;
  task?: Task;
  initialDate?: string;
  calendarDates?: boolean;
}) {
  return (
    <>
      <Field
        name="title"
        label={t.title}
        value={task?.title}
        required
        maxLength={120}
      />
      <Field
        name="description"
        label={t.description}
        type="textarea"
        value={task?.description}
        maxLength={5000}
      />
      <TaskPropertiesFields
        task={task}
        t={t}
        initialDate={initialDate}
        calendarDates={calendarDates}
      />
    </>
  );
}
function TaskPropertiesFields({
  task,
  t,
  initialDate,
  calendarDates = false,
}: {
  task?: Task;
  t: CoreText;
  initialDate?: string;
  calendarDates?: boolean;
}) {
  const day = (value: string | null | undefined) =>
    calendarDates ? calendarDayKey(value) : dateInput(value);
  const initialStart = initialDate ?? day(task?.startAt);
  const initialDue = initialDate ?? day(task?.dueAt);
  const [range, setRange] = useState({
    start: initialStart,
    due: initialDue,
  });
  const kind = scheduleKind(range.start, range.due);
  // Suggest 17:00 only when the user configures a new multi-day schedule;
  // historical multi-day tasks stay date-only until a time is chosen.
  const suggestedTime =
    task?.completionTime ??
    (task && scheduleKind(initialStart, initialDue) === "MULTI_DAY"
      ? ""
      : defaultCompletionTime);
  return (
    <>
      {kind === "SAME_DAY" && (
        <Field name="estimatedMinutes" label={t.estimatedMinutes}>
          <input
            name="estimatedMinutes"
            type="number"
            min={1}
            max={10000000}
            step={1}
            defaultValue={task?.estimatedMinutes ?? ""}
          />
        </Field>
      )}
      {kind === "MULTI_DAY" && (
        <CompletionTimeField t={t} initial={suggestedTime} />
      )}
      <div
        className="core-split"
        onChange={(event) => {
          const field = event.target;
          if (
            !(field instanceof HTMLInputElement) ||
            (field.name !== "startAt" && field.name !== "dueAt")
          )
            return;
          const read = (name: string) =>
            field.form?.elements.namedItem(name) as HTMLInputElement | null;
          const start = read("startAt")?.value ?? "";
          const due = read("dueAt");
          due?.setCustomValidity(
            scheduleKind(start, due.value) === "INVALID"
              ? t.dueBeforeStart
              : "",
          );
          setRange({ start, due: due?.value ?? "" });
        }}
      >
        <Field name="priority" label={t.priority}>
          <select name="priority" defaultValue={task?.priority ?? "MEDIUM"}>
            {priorities.map((p) => (
              <option key={p} value={p}>
                {text(t, p)}
              </option>
            ))}
          </select>
        </Field>
        <Field
          name="startAt"
          label={t.startAt}
          type="date"
          value={
            initialDate ??
            (calendarDates
              ? calendarDayKey(task?.startAt)
              : dateInput(task?.startAt))
          }
        />
        <Field
          name="dueAt"
          label={t.dueAt}
          type="date"
          value={
            initialDate ??
            (calendarDates
              ? calendarDayKey(task?.dueAt)
              : dateInput(task?.dueAt))
          }
        />
      </div>
    </>
  );
}
const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const minutes = Array.from({ length: 60 }, (_, i) =>
  String(i).padStart(2, "0"),
);
function CompletionTimeField({ t, initial }: { t: CoreText; initial: string }) {
  const [time, setTime] = useState(() => {
    const [h = "", m = ""] = initial ? initial.split(":") : [];
    return { h, m };
  });
  return (
    <fieldset className="core-field completion-time">
      <legend>{t.completionTime}</legend>
      <input
        type="hidden"
        name="completionTime"
        value={time.h && time.m ? `${time.h}:${time.m}` : ""}
      />
      <div className="completion-time-inputs">
        <select
          aria-label={t.hour}
          value={time.h}
          onChange={(event) => {
            const h = event.target.value;
            setTime((current) => ({ h, m: h ? current.m || "00" : "" }));
          }}
        >
          <option value="">--</option>
          {hours.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
        <span aria-hidden>:</span>
        <select
          aria-label={t.minute}
          value={time.m}
          onChange={(event) => {
            const m = event.target.value;
            setTime((current) => ({ h: m ? current.h || "00" : "", m }));
          }}
        >
          <option value="">--</option>
          {minutes.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
    </fieldset>
  );
}
function taskBody(form: HTMLFormElement, calendarDates = false) {
  const f = new FormData(form);
  const estimate = f.get("estimatedMinutes");
  const time = f.get("completionTime");
  return {
    // Hidden (inactive) inputs are omitted so stored values are preserved.
    estimatedMinutes: !f.has("estimatedMinutes")
      ? undefined
      : estimate === ""
        ? null
        : Number(estimate),
    completionTime: !f.has("completionTime") ? undefined : time ? time : null,
    title: f.get("title"),
    description: f.get("description"),
    priority: f.get("priority"),
    startAt: calendarDates
      ? f.get("startAt")
        ? calendarDate(String(f.get("startAt")))
        : null
      : dateValue(f.get("startAt")),
    dueAt: calendarDates
      ? f.get("dueAt")
        ? calendarDate(String(f.get("dueAt")), true)
        : null
      : dateValue(f.get("dueAt"), true),
  };
}
export function ProjectTasks({
  project,
  ...ctx
}: ManagementContext & { project: Project }) {
  return <TaskList {...ctx} project={project} />;
}
export function MyTasks({ workspaceId }: { workspaceId: string }) {
  return (
    <ManagementShell workspaceId={workspaceId} title="myTasks">
      {(ctx) => <MyTaskList key={ctx.wid} {...ctx} />}
    </ManagementShell>
  );
}
function MyTaskList(ctx: ManagementContext) {
  const views = useQuery({
    queryKey: ["my-task-views", ctx.wid],
    queryFn: () => api<PersonalViews>(`/workspaces/${ctx.wid}/my-task-views`),
  });
  if (views.isPending) return <p role="status">{ctx.t.loading}</p>;
  if (views.error)
    return (
      <p role="alert">
        {message(ctx.t, views.error)}{" "}
        <Button onClick={() => void views.refetch()}>{ctx.t.retry}</Button>
      </p>
    );
  return <TaskList {...ctx} personalViews={views.data} />;
}
function TaskList({
  wid,
  role,
  userId,
  t,
  project,
  personalViews,
}: ManagementContext & { project?: Project; personalViews?: PersonalViews }) {
  const client = useQueryClient();
  const router = useRouter();
  const toHref = useHref();
  const searchParams = useSearchParams();
  const { locale } = usePreferences();
  const [titleEdit, setTitleEdit] = useState<{
    id: string;
    key: string;
    task: TaskSummary;
    version: number;
    title: string;
  } | null>(null);
  const columns = [
    ["title", t.title],
    ["workflow", t.status],
    ["priority", t.priority],
    ["assignees", t.assignees],
    ["dueAt", t.dueAt],
    ["estimatedMinutes", t.deadlineInput],
  ] as const;
  const initial =
    personalViews?.preference.settings ?? defaultPersonalTaskSettings;
  const [columnOrder, setColumnOrder] = useState(() => initial.columnOrder);
  function moveColumn(index: number, delta: number) {
    const next = [...columnOrder];
    const target = index + delta;
    if (index < 1 || target < 1 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setColumnOrder(next);
  }
  const [hiddenColumns, setHiddenColumns] = useState<string[]>(
    initial.hiddenColumns,
  );
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(
    initial.columnWidths,
  );
  function visible(key: string) {
    return !hiddenColumns.includes(key);
  }
  const visibleDataColumns = columnOrder
    .filter((key) => key !== "title")
    .filter((key) => visible(key));
  function columnStyle(key: string) {
    const width = columnWidths[key];
    return width ? { width, minWidth: width } : undefined;
  }
  const kanban = !!project && searchParams.get("view") === "board";
  const calendar = !!project && searchParams.get("view") === "calendar";
  const gantt = !!project && searchParams.get("view") === "timeline";
  const [calendarCreate, setCalendarCreate] = useState<string | null>(null);
  const [columnPages, setColumnPages] = useState<{
    key: string;
    pages: Record<string, number>;
  }>({ key: "", pages: {} });
  const [quickColumn, setQuickColumn] = useState<string | null>(null);
  const [search, setSearch] = useState(initial.search);
  const [status, setStatus] = useState(initial.status ?? "");
  const [priority, setPriority] = useState(initial.priority ?? "");
  const [assignee, setAssignee] = useState("");
  const [overdue, setOverdue] = useState(initial.overdue);
  const [trash, setTrash] = useState(false);
  const [dueAfter, setDueAfter] = useState(initial.dueAfter ?? "");
  const [dueBefore, setDueBefore] = useState(initial.dueBefore ?? "");
  const [page, setPage] = useState(1);
  const [workflowFilter, setWorkflowFilter] = useState("");
  const [labelFilter, setLabelFilter] = useState("");
  const [sort, setSort] = useState(initial.sort);
  const [direction, setDirection] = useState<string>(initial.direction);
  const [personalView, setPersonalView] = useState<PersonalTaskView>(
    initial.view,
  );
  const [groupBy, setGroupBy] = useState(initial.groupBy);
  const [activeViewId, setActiveViewId] = useState(
    personalViews?.preference.activeViewId ?? "",
  );
  const [viewName, setViewName] = useState("");
  const [viewBusy, setViewBusy] = useState(false);
  const [viewError, setViewError] = useState("");
  const [viewNotice, setViewNotice] = useState(false);
  const [viewDeleting, setViewDeleting] = useState(false);
  const [effortMin, setEffortMin] = useState(
    initial.effortMin?.toString() ?? "",
  );
  const [effortMax, setEffortMax] = useState(
    initial.effortMax?.toString() ?? "",
  );
  const configuration = useQuery({
    queryKey: ["task-configuration", wid, project?.id],
    queryFn: () =>
      api<TaskConfiguration>(
        `/workspaces/${wid}/projects/${project!.id}/task-configuration`,
      ),
    enabled: !!project,
  });
  const [creating, setCreating] = useState(false);
  // One key per open create dialog: a retry after a lost response cannot duplicate the task.
  const createKey = useRef<string | null>(null);
  const createPending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [deletingTask, setDeletingTask] = useState<TaskSummary | null>(null);
  const [error, setError] = useState("");
  const base = project
    ? `/workspaces/${wid}/projects/${project.id}/tasks`
    : `/workspaces/${wid}/my-tasks`;
  const canCreate =
    !!project &&
    !project.archivedAt &&
    role !== "VIEWER" &&
    (project.canManage || project.members.some((m) => m.userId === userId));
  const params = new URLSearchParams({
    search,
    sort,
    direction,
    ...(workflowFilter ? { workflowStatusId: workflowFilter } : {}),
    ...(labelFilter ? { labelId: labelFilter } : {}),
    ...(effortMin !== "" ? { effortMin } : {}),
    ...(effortMax !== "" ? { effortMax } : {}),
    page: String(page),
    pageSize: "20",
    ...(status ? { status } : {}),
    ...(priority ? { priority } : {}),
    ...(assignee ? { assigneeId: assignee } : {}),
    ...(overdue ? { overdue: "true" } : {}),
    ...(trash ? { deleted: "true" } : {}),
    ...(dueAfter ? { dueAfter: String(dateValue(dueAfter)) } : {}),
    ...(dueBefore ? { dueBefore: String(dateValue(dueBefore, true)) } : {}),
    ...(!project ? { view: personalView } : {}),
  });
  const viewsBase = `/workspaces/${wid}/my-task-views`;
  function settings(): PersonalTaskSettings {
    return {
      view: personalView,
      groupBy,
      search,
      status: status || null,
      priority: priority || null,
      dueAfter: dueAfter || null,
      dueBefore: dueBefore || null,
      overdue,
      effortMin: effortMin === "" ? null : Number(effortMin),
      effortMax: effortMax === "" ? null : Number(effortMax),
      sort,
      direction: direction as "asc" | "desc",
      columnOrder,
      hiddenColumns,
      columnWidths,
    };
  }
  function applySettings(next: PersonalTaskSettings, id = "") {
    setPersonalView(next.view);
    setGroupBy(next.groupBy);
    setSearch(next.search);
    setStatus(next.status ?? "");
    setPriority(next.priority ?? "");
    setDueAfter(next.dueAfter ?? "");
    setDueBefore(next.dueBefore ?? "");
    setOverdue(next.overdue);
    setEffortMin(next.effortMin?.toString() ?? "");
    setEffortMax(next.effortMax?.toString() ?? "");
    setSort(next.sort);
    setDirection(next.direction);
    setColumnOrder(next.columnOrder);
    setHiddenColumns(next.hiddenColumns);
    setColumnWidths(next.columnWidths);
    setActiveViewId(id);
    setPage(1);
  }
  async function persistPreference(
    next: PersonalTaskSettings,
    id = activeViewId,
  ) {
    setViewBusy(true);
    setViewError("");
    setViewNotice(false);
    try {
      await api(
        viewsBase + "/preference",
        { settings: next, activeViewId: id || null },
        true,
        "PUT",
      );
      await client.invalidateQueries({ queryKey: ["my-task-views", wid] });
      setViewNotice(true);
    } catch (error) {
      setViewError(message(t, error));
    } finally {
      setViewBusy(false);
    }
  }
  async function saveView() {
    let created = false;
    setViewBusy(true);
    setViewError("");
    setViewNotice(false);
    try {
      const next = settings();
      const view = await api<{ id: string }>(viewsBase, {
        name: viewName.trim(),
        settings: next,
      });
      created = true;
      setActiveViewId(view.id);
      await api(
        viewsBase + "/preference",
        { settings: next, activeViewId: view.id },
        true,
        "PUT",
      );
      await client.invalidateQueries({ queryKey: ["my-task-views", wid] });
      setViewNotice(true);
    } catch (error) {
      if (created)
        await client.invalidateQueries({ queryKey: ["my-task-views", wid] });
      setViewError(message(t, error));
    } finally {
      setViewBusy(false);
    }
  }
  async function renameView() {
    if (!activeViewId) return;
    setViewBusy(true);
    setViewError("");
    setViewNotice(false);
    try {
      await api(
        viewsBase + "/" + activeViewId,
        { name: viewName.trim() },
        true,
        "PATCH",
      );
      await client.invalidateQueries({ queryKey: ["my-task-views", wid] });
      setViewNotice(true);
    } catch (error) {
      setViewError(message(t, error));
    } finally {
      setViewBusy(false);
    }
  }
  async function removeView() {
    if (!activeViewId) return;
    setViewBusy(true);
    setViewError("");
    setViewNotice(false);
    try {
      await api(viewsBase + "/" + activeViewId, undefined, true, "DELETE");
      setViewDeleting(false);
      setActiveViewId("");
      setViewName("");
      await client.invalidateQueries({ queryKey: ["my-task-views", wid] });
      setViewNotice(true);
    } catch (error) {
      setViewError(message(t, error));
    } finally {
      setViewBusy(false);
    }
  }
  async function resetPreference() {
    setViewBusy(true);
    setViewError("");
    setViewNotice(false);
    try {
      await api(viewsBase + "/preference", undefined, true, "DELETE");
      applySettings(defaultPersonalTaskSettings);
      setViewName("");
      await client.invalidateQueries({ queryKey: ["my-task-views", wid] });
      setViewNotice(true);
    } catch (error) {
      setViewError(message(t, error));
    } finally {
      setViewBusy(false);
    }
  }
  const [selection, setSelection] = useState<{
    key: string;
    rows: { id: string; version: number }[];
  }>({ key: "", rows: [] });
  const [drawerTask, setDrawerTask] = useState<string | null>(null);
  const drawerOpener = useRef<HTMLElement | null>(null);
  function openTaskDrawer(id: string, opener: HTMLElement) {
    drawerOpener.current = opener;
    setDrawerTask(id);
  }
  function closeTaskDrawer() {
    const opener = drawerOpener.current;
    setDrawerTask(null);
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus();
    });
  }

  // The rows chosen when the dialog opened; a refresh must not shrink them.
  const [bulkRows, setBulkRows] = useState<
    { id: string; version: number }[] | null
  >(null);
  const [bulkError, setBulkError] = useState("");
  const [replaceAssignees, setReplaceAssignees] = useState(false);
  const selectionKey = base + "?" + params;
  const tasks = useQuery({
    refetchInterval: 60000,
    queryKey: [
      project ? "tasks" : "my-tasks",
      wid,
      project?.id ?? "",
      params.toString(),
    ],
    queryFn: () =>
      api<
        PageResult<TaskSummary> & { counts?: Record<PersonalTaskView, number> }
      >(base + "?" + params),
    enabled:
      !project ||
      ((!kanban || trash) &&
        !["summary", "settings"].includes(searchParams.get("view") ?? "list")),
  });
  const boardParams = new URLSearchParams(params);
  boardParams.set("board", "true");
  boardParams.delete("page");
  boardParams.set("sort", "position");
  boardParams.set("direction", "asc");
  const boardKey = base + "?" + boardParams;
  const statuses = (configuration.data?.statuses ?? []).filter(
    (column) =>
      (!workflowFilter || column.id === workflowFilter) &&
      (!status || column.category === status),
  );
  const pages = columnPages.key === boardKey ? columnPages.pages : {};
  const columnsQuery = useQueries({
    queries: (kanban && !trash ? statuses : []).map((column) => {
      const query = new URLSearchParams(boardParams);
      query.set("workflowStatusId", column.id);
      query.set("page", String(pages[column.id] ?? 1));
      return {
        refetchInterval: 60000,
        queryKey: ["tasks", wid, project?.id, query.toString()],
        queryFn: async () => {
          const result = await api<PageResult<TaskSummary>>(base + "?" + query);
          const lastPage = Math.max(
            1,
            Math.ceil(result.total / result.pageSize),
          );
          if (result.page <= lastPage) return result;
          const fallback = new URLSearchParams(query);
          fallback.set("page", String(lastPage));
          return api<PageResult<TaskSummary>>(base + "?" + fallback);
        },
      };
    }),
  });
  const boardItems = columnsQuery.flatMap((query) => query.data?.items ?? []);
  const now = useDeadlineClock(
    (tasks.data?.items ?? []).map((task) => task.deadlineAt),
    wid,
  );
  const selectableRows = (tasks.data?.items ?? []).filter((row) => row.canEdit);
  const selectedRows =
    selection.key === selectionKey
      ? selection.rows.filter((row) =>
          selectableRows.some((current) => current.id === row.id),
        )
      : [];
  const allPageSelected =
    selectableRows.length > 0 &&
    selectableRows.every((row) =>
      selectedRows.some((selected) => selected.id === row.id),
    );
  async function saveBulk(form: HTMLFormElement) {
    if (!bulkRows?.length || busy) return;
    const data = new FormData(form);
    const nextPriority = data.get("priority");
    if (!nextPriority && !replaceAssignees) return;
    setBusy(true);
    setBulkError("");
    try {
      await api(base + "/bulk", {
        rows: bulkRows,
        ...(nextPriority ? { priority: nextPriority } : {}),
        ...(replaceAssignees
          ? { assigneeIds: data.getAll("assigneeIds") }
          : {}),
      });
      setSelection({ key: "", rows: [] });
      setBulkRows(null);
      await client.invalidateQueries();
    } catch (error) {
      const rejected =
        error instanceof ApiError && [403, 404, 409].includes(error.status);
      const latest = rejected
        ? await currentRows(base, bulkRows)
        : { rows: bulkRows, changed: [], unavailable: 0 };
      if (latest.changed.length || latest.unavailable) {
        setBulkRows(latest.rows);
        setSelection({ key: selectionKey, rows: latest.rows });
        setBulkError(
          [
            latest.changed.length &&
              t.bulkChanged.replace("{titles}", () =>
                latest.changed.join(", "),
              ),
            latest.unavailable &&
              t.bulkUnavailable.replace("{n}", String(latest.unavailable)),
            latest.rows.length && t.draftKept,
          ]
            .filter(Boolean)
            .join(" "),
        );
      } else setBulkError(message(t, error));
      await tasks.refetch();
    } finally {
      setBusy(false);
    }
  }
  async function saveTitle(form: HTMLFormElement) {
    if (!titleEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(
        base + "/" + titleEdit.id,
        {
          title: titleEdit.title.trim(),
          version: titleEdit.version,
        },
        true,
        "PATCH",
      );
      form.closest("td")?.focus();
      setTitleEdit(null);
      await client.invalidateQueries();
    } catch (e) {
      const fresh = await newerTask(
        e,
        base + "/" + titleEdit.id,
        titleEdit.version,
      );
      if (fresh)
        setTitleEdit({ ...titleEdit, task: fresh, version: fresh.version });
      setError(
        fresh ? `${taskChanged(t, fresh)} ${t.draftKept}` : message(t, e),
      );
      await tasks.refetch();
    } finally {
      setBusy(false);
    }
  }
  const [cellEdit, setCellEdit] = useState<{
    id: string;
    key: string;
    task: TaskSummary;
    field: string;
    version: number;
  } | null>(null);
  function sheetCell(
    task: TaskSummary,
    field: string,
    label: string,
    value: string,
    display: React.ReactNode,
    choices?: { id: string; label: string; category?: string }[],
    editable = true,
  ) {
    const active = cellEdit?.id === task.id && cellEdit.field === field;
    const canEdit =
      editable &&
      !!project &&
      !trash &&
      task.canEdit &&
      (!choices || choices.length > 1);
    const focusCell = (form: HTMLFormElement) => form.closest("td")?.focus();
    return (
      <td
        tabIndex={0}
        onKeyDown={(event) => {
          if (
            canEdit &&
            !busy &&
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === "F2")
          ) {
            event.preventDefault();
            setError("");
            setCellEdit({
              id: task.id,
              key: selectionKey,
              task,
              field,
              version: task.version,
            });
          }
        }}
      >
        {active ? (
          <form
            className="task-inline-edit"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !busy) {
                event.stopPropagation();
                focusCell(event.currentTarget);
                setCellEdit(null);
              }
            }}
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              const form = event.currentTarget;
              const next = String(
                new FormData(form).get(
                  field === "completionTime" ? "completionTime" : "value",
                ) ?? "",
              );
              const target = choices?.find((option) => option.id === next);
              const body =
                field === "workflow"
                  ? { status: target?.category, workflowStatusId: next }
                  : {
                      [field]:
                        field === "dueAt"
                          ? dateValue(next, true)
                          : field === "estimatedMinutes"
                            ? next === ""
                              ? null
                              : Number(next)
                            : field === "completionTime"
                              ? next || null
                              : next,
                    };
              setBusy(true);
              setError("");
              try {
                await api(
                  base +
                    "/" +
                    task.id +
                    (field === "workflow" ? "/transition" : ""),
                  { ...body, version: cellEdit.version },
                  true,
                  field === "workflow" ? "POST" : "PATCH",
                );
                focusCell(form);
                setCellEdit(null);
                await client.invalidateQueries();
              } catch (error) {
                const fresh = await newerTask(
                  error,
                  base + "/" + task.id,
                  cellEdit.version,
                );
                if (fresh)
                  setCellEdit({
                    ...cellEdit,
                    task: fresh,
                    version: fresh.version,
                  });
                setError(
                  fresh
                    ? `${taskChanged(t, fresh)} ${t.draftKept}`
                    : message(t, error),
                );
                await tasks.refetch();
              } finally {
                setBusy(false);
              }
            }}
          >
            {choices ? (
              <select
                autoFocus
                name="value"
                defaultValue={value}
                aria-label={label}
                disabled={busy}
              >
                {choices.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : field === "completionTime" ? (
              <CompletionTimeField t={t} initial={value} />
            ) : (
              <input
                autoFocus
                name="value"
                type={field === "dueAt" ? "date" : "number"}
                defaultValue={value}
                aria-label={label}
                min={field === "estimatedMinutes" ? 1 : undefined}
                max={field === "estimatedMinutes" ? 10000000 : undefined}
                disabled={busy}
              />
            )}
            <Button variant="ghost" disabled={busy}>
              {t.save}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={(event) => {
                event.currentTarget.closest("td")?.focus();
                setCellEdit(null);
              }}
            >
              {t.cancel}
            </Button>
          </form>
        ) : canEdit ? (
          <button
            type="button"
            className="task-sort"
            disabled={busy}
            aria-label={`${t.edit}: ${label} · ${task.title}`}
            onClick={() => {
              setError("");
              setCellEdit({
                id: task.id,
                key: selectionKey,
                task,
                field,
                version: task.version,
              });
            }}
          >
            {display}
          </button>
        ) : (
          display
        )}
      </td>
    );
  }
  /** Same-day: effort; multi-day: completion time; incomplete dates: read-only stored effort. */
  function deadlineInputCell(task: TaskSummary) {
    const kind = scheduleKind(dateInput(task.startAt), dateInput(task.dueAt));
    return kind === "MULTI_DAY"
      ? sheetCell(
          task,
          "completionTime",
          t.completionTime,
          task.completionTime ?? "",
          task.completionTime ?? "—",
        )
      : sheetCell(
          task,
          "estimatedMinutes",
          t.estimatedMinutes,
          String(task.estimatedMinutes ?? ""),
          task.estimatedMinutes ?? "—",
          undefined,
          kind === "SAME_DAY",
        );
  }
  function sortColumn(key: string, label: string) {
    return (
      <th
        style={columnStyle(key)}
        scope="col"
        aria-sort={
          sort === key
            ? direction === "asc"
              ? "ascending"
              : "descending"
            : "none"
        }
      >
        <button
          type="button"
          className="task-sort"
          onClick={() => {
            setDirection(sort === key && direction === "asc" ? "desc" : "asc");
            setSort(key);
            setPage(1);
          }}
        >
          {label}
          {sort === key && (
            <span aria-hidden="true">{direction === "asc" ? " ↑" : " ↓"}</span>
          )}
        </button>
      </th>
    );
  }
  const [boardPreview, setBoardPreview] = useState<{
    key: string;
    items: TaskSummary[];
  } | null>(null);
  async function moveCard(
    task: TaskSummary,
    target: WorkflowStatus,
    anchor?: TaskSummary,
  ) {
    if (busy || !task.canEdit || trash || !project) return;
    if (!anchor && target.id === task.workflowStatusId) return;
    const restoreFocus = !!document.activeElement?.closest(".kanban-card");
    const items = boardItems.filter((item) => item.id !== task.id);
    const index = anchor
      ? items.findIndex((item) => item.id === anchor.id)
      : items.length;
    const after =
      !!anchor &&
      target.id === task.workflowStatusId &&
      boardItems.findIndex((item) => item.id === task.id) <
        boardItems.findIndex((item) => item.id === anchor.id);
    items.splice(index < 0 ? items.length : index + Number(after), 0, {
      ...task,
      status: target.category,
      workflowStatusId: target.id,
      workflowStatus: target,
    });
    setBoardPreview({ key: boardKey, items });
    setBusy(true);
    setError("");
    try {
      if (target.id === task.workflowStatusId && anchor) {
        await api(base + "/" + task.id + "/reorder", {
          version: task.version,
          ...(after ? { afterId: anchor.id } : { beforeId: anchor.id }),
        });
      } else {
        await api(base + "/" + task.id + "/transition", {
          version: task.version,
          status: target.category,
          workflowStatusId: target.id,
          ...(anchor ? { beforeId: anchor.id } : {}),
        });
      }
      await invalidateTaskMove(
        client,
        wid,
        project.id,
        task.workflowStatusId,
        target.id,
      );
    } catch (error) {
      setBoardPreview(null);
      const fresh = await newerTask(error, base + "/" + task.id, task.version);
      setError(fresh ? taskChanged(t, fresh) : message(t, error));
      await client.invalidateQueries({ queryKey: ["tasks", wid, project.id] });
    } finally {
      setBoardPreview(null);
      setBusy(false);
      if (restoreFocus)
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) {
            (
              document.getElementById(`kanban-task-${task.id}`) ??
              document.querySelector<HTMLElement>(".kanban-board")
            )?.focus();
          }
        });
    }
  }
  async function reorder(
    task: TaskSummary,
    anchor: TaskSummary,
    before: boolean,
  ) {
    setBusy(true);
    setError("");
    try {
      await api(base + `/${task.id}/reorder`, {
        version: task.version,
        ...(before ? { beforeId: anchor.id } : { afterId: anchor.id }),
      });
      await client.invalidateQueries({ queryKey: ["tasks", wid, project?.id] });
    } catch (e) {
      const fresh = await newerTask(e, base + "/" + task.id, task.version);
      setError(fresh ? taskChanged(t, fresh) : message(t, e));
      await tasks.refetch();
    } finally {
      setBusy(false);
    }
  }
  function groupValue(task: TaskSummary) {
    if (groupBy === "project") return task.project.id;
    if (groupBy === "priority") return task.priority;
    if (groupBy === "status") return task.status;
    return "";
  }
  function groupLabel(value: string) {
    return groupBy === "project"
      ? (displayedItems.find((task) => task.project.id === value)?.project
          .name ?? value)
      : text(t, value);
  }
  // A row being edited stays listed when a refresh moves it out of this page,
  // so the typed value is not lost.
  const items = tasks.data?.items ?? [];
  const editedRows = [titleEdit, cellEdit].flatMap((edit) =>
    edit?.key === selectionKey && !items.some((task) => task.id === edit.id)
      ? [edit.task]
      : [],
  );
  const displayedItems =
    !project && groupBy !== "none"
      ? [...items].sort((a, b) => groupValue(a).localeCompare(groupValue(b)))
      : [
          ...new Map(editedRows.map((task) => [task.id, task])).values(),
          ...items,
        ];
  return (
    <section className="core-section task-section">
      {!project && personalViews && (
        <section className="personal-task-focus" aria-label={t.myTasks}>
          <div
            className="personal-task-presets"
            role="group"
            aria-label={t.myTasks}
          >
            {(
              [
                ["all", t.assignedTasks],
                ["today", t.today],
                ["upcoming", t.upcoming],
                ["overdue", t.overdue],
                ["unscheduled", t.unscheduled],
                ["completed", t.completed],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                type="button"
                variant={personalView === value ? "outline" : "ghost"}
                aria-pressed={personalView === value}
                onClick={() => {
                  setPersonalView(value);
                  setPage(1);
                }}
              >
                {label}
                {tasks.data?.counts && (
                  <strong>{tasks.data.counts[value]}</strong>
                )}
              </Button>
            ))}
          </div>
          <div className="core-toolbar personal-task-controls">
            <Field name="personalGroup" label={t.groupBy}>
              <select
                name="personalGroup"
                value={groupBy}
                onChange={(event) =>
                  setGroupBy(
                    event.target.value as PersonalTaskSettings["groupBy"],
                  )
                }
              >
                <option value="none">{t.groupNone}</option>
                <option value="project">{t.project}</option>
                <option value="priority">{t.priority}</option>
                <option value="status">{t.status}</option>
              </select>
            </Field>
            <Field name="savedTaskView" label={t.savedViews}>
              <select
                name="savedTaskView"
                value={activeViewId}
                onChange={(event) => {
                  const view = personalViews.views.find(
                    (item) => item.id === event.target.value,
                  );
                  if (!view) {
                    setActiveViewId("");
                    setViewName("");
                    return;
                  }
                  applySettings(view.settings, view.id);
                  setViewName(view.name);
                  void persistPreference(view.settings, view.id);
                }}
              >
                <option value="">{t.chooseSavedView}</option>
                {personalViews.views.map((view) => (
                  <option key={view.id} value={view.id}>
                    {view.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <details className="personal-task-save">
            <summary>{t.savedViews}</summary>
            <div className="core-toolbar">
              <Field name="viewName" label={t.viewName}>
                <input
                  name="viewName"
                  value={viewName}
                  maxLength={80}
                  onChange={(event) => setViewName(event.target.value)}
                />
              </Field>
              <Button
                type="button"
                disabled={viewBusy || !viewName.trim()}
                onClick={() => void saveView()}
              >
                {t.saveView}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={viewBusy || !activeViewId || !viewName.trim()}
                onClick={() => void renameView()}
              >
                {t.renameView}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={viewBusy || !activeViewId}
                onClick={() => setViewDeleting(true)}
              >
                {t.deleteView}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={viewBusy}
                onClick={() => void persistPreference(settings())}
              >
                {t.savePreferences}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={viewBusy}
                onClick={() => void resetPreference()}
              >
                {t.resetPreferences}
              </Button>
            </div>
            {viewError && <p role="alert">{viewError}</p>}
            {viewNotice && <p role="status">{t.changesSaved}</p>}
          </details>
        </section>
      )}

      {!kanban && !calendar && !gantt && (
        <details className="task-column-settings">
          <summary>{t.tableColumns}</summary>
          <div className="task-column-settings-grid">
            {columnOrder.map((key, index) => (
              <div key={key}>
                <label className="core-inline-check">
                  <input
                    type="checkbox"
                    checked={visible(key)}
                    disabled={key === "title"}
                    onChange={(event) =>
                      setHiddenColumns(
                        event.target.checked
                          ? hiddenColumns.filter((column) => column !== key)
                          : [...hiddenColumns, key],
                      )
                    }
                  />
                  {columns.find(([id]) => id === key)?.[1]}
                </label>
                <label className="task-column-width">
                  <span>{t.columnWidth}</span>
                  <input
                    type="range"
                    aria-label={`${t.columnWidth}: ${columns.find(([id]) => id === key)?.[1]}`}
                    min={key === "title" ? 200 : 110}
                    max={480}
                    step={10}
                    value={columnWidths[key] ?? (key === "title" ? 260 : 150)}
                    disabled={!visible(key)}
                    onChange={(event) =>
                      setColumnWidths({
                        ...columnWidths,
                        [key]: Number(event.target.value),
                      })
                    }
                  />
                </label>
                {index > 0 && (
                  <div className="task-order">
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={index <= 1}
                      aria-label={`${t.up}: ${columns.find(([id]) => id === key)?.[1]}`}
                      onClick={() => moveColumn(index, -1)}
                    >
                      ←
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={index >= columnOrder.length - 1}
                      aria-label={`${t.down}: ${columns.find(([id]) => id === key)?.[1]}`}
                      onClick={() => moveColumn(index, 1)}
                    >
                      →
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      <details className="advanced-task-filters">
        <summary>{t.advancedFilters}</summary>
        <div className="core-toolbar task-filters">
          {project && (
            <>
              <Field name="workflowFilter" label={t.workflowStatus}>
                <select
                  name="workflowFilter"
                  value={workflowFilter}
                  onChange={(e) => {
                    setWorkflowFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">{t.allWorkflowStatuses}</option>
                  {configuration.data?.statuses.map((status) => (
                    <option key={status.id} value={status.id}>
                      {workflowName(status, t)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field name="labelFilter" label={t.labels}>
                <select
                  name="labelFilter"
                  value={labelFilter}
                  onChange={(e) => {
                    setLabelFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">{t.allLabels}</option>
                  {configuration.data?.labels.map((label) => (
                    <option key={label.id} value={label.id}>
                      {label.name}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Field name="sort" label={t.sortBy}>
            <select
              name="sort"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value);
                setPage(1);
              }}
            >
              {[
                ["position", t.order],
                ["title", t.title],
                ["dueAt", t.dueAt],
                ["priority", t.priority],
                ["estimatedMinutes", t.estimatedMinutes],
                ["createdAt", t.createdAt],
                ["updatedAt", t.updatedAt],
                ["workflow", t.workflowStatus],
              ].map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field name="direction" label={t.sortDirection}>
            <select
              name="direction"
              value={direction}
              onChange={(e) => {
                setDirection(e.target.value);
                setPage(1);
              }}
            >
              <option value="asc">{t.ascending}</option>
              <option value="desc">{t.descending}</option>
            </select>
          </Field>
          <Field name="effortMin" label={t.effortMin}>
            <input
              name="effortMin"
              type="number"
              min={0}
              max={10000000}
              step={1}
              value={effortMin}
              onChange={(e) => {
                setEffortMin(e.target.value);
                setPage(1);
              }}
            />
          </Field>
          <Field name="effortMax" label={t.effortMax}>
            <input
              name="effortMax"
              type="number"
              min={0}
              max={10000000}
              step={1}
              value={effortMax}
              onChange={(e) => {
                setEffortMax(e.target.value);
                setPage(1);
              }}
            />
          </Field>
        </div>
        {configuration.error && (
          <p role="alert">
            {message(t, configuration.error)}{" "}
            <Button onClick={() => void configuration.refetch()}>
              {t.retry}
            </Button>
          </p>
        )}
      </details>

      {project && (
        <div className="section-heading">
          <h2>{t.taskCount}</h2>
          {canCreate && (
            <Button
              onClick={() => {
                setError("");
                setQuickColumn(null);
                setCalendarCreate(null);
                setCreating(true);
              }}
            >
              <Plus size={16} />
              {t.newTask}
            </Button>
          )}
        </div>
      )}
      <div className="core-toolbar task-filters">
        <input
          aria-label={t.search}
          placeholder={t.search}
          value={search}
          maxLength={120}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <select
          aria-label={t.status}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">
            {t.status}: {t.all}
          </option>
          {taskStatuses.map((s) => (
            <option value={s} key={s}>
              {text(t, s)}
            </option>
          ))}
        </select>
        <select
          aria-label={t.priority}
          value={priority}
          onChange={(e) => {
            setPriority(e.target.value);
            setPage(1);
          }}
        >
          <option value="">
            {t.priority}: {t.all}
          </option>
          {priorities.map((s) => (
            <option value={s} key={s}>
              {text(t, s)}
            </option>
          ))}
        </select>
        {project && (
          <select
            aria-label={t.assignees}
            value={assignee}
            onChange={(e) => {
              setAssignee(e.target.value);
              setPage(1);
            }}
          >
            <option value="">
              {t.assignees}: {t.all}
            </option>
            {project.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.membership.user.name}
              </option>
            ))}
          </select>
        )}
        <label className="core-inline-check">
          <input
            type="checkbox"
            checked={overdue}
            onChange={(e) => {
              setOverdue(e.target.checked);
              setPage(1);
            }}
          />
          {t.overdue}
        </label>
        {project?.canManage && (
          <label className="core-inline-check">
            <input
              type="checkbox"
              checked={trash}
              onChange={(e) => {
                setTrash(e.target.checked);
                setPage(1);
              }}
            />
            {t.trash}
          </label>
        )}
        <Field label={t.dueAfter} name="dueAfter" type="date">
          <input
            type="date"
            value={dueAfter}
            onChange={(e) => {
              setDueAfter(e.target.value);
              setPage(1);
            }}
          />
        </Field>
        <Field label={t.dueBefore} name="dueBefore" type="date">
          <input
            type="date"
            value={dueBefore}
            onChange={(e) => {
              setDueBefore(e.target.value);
              setPage(1);
            }}
          />
        </Field>
      </div>
      {error && (
        <p className="core-alert" role="alert">
          {error}
          <Button variant="ghost" onClick={() => void tasks.refetch()}>
            {t.reload}
          </Button>
        </p>
      )}
      {project &&
        !kanban &&
        !calendar &&
        !gantt &&
        !trash &&
        selectedRows.length > 0 && (
          <div className="core-toolbar">
            <Button
              disabled={busy}
              onClick={() => {
                setBulkError("");
                setReplaceAssignees(false);
                setBulkRows(selectedRows);
              }}
            >
              {t.bulkEdit} ({selectedRows.length})
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setSelection({ key: "", rows: [] })}
            >
              {t.clearSelection}
            </Button>
          </div>
        )}
      {deletingTask && project && (
        <CoreDialog
          title={t.confirm}
          t={t}
          onClose={() => {
            if (!busy) setDeletingTask(null);
          }}
        >
          <p>{t.confirmDeleteTask}</p>
          <p>
            <strong>{deletingTask.title}</strong>
          </p>
          {error && <p role="alert">{error}</p>}
          <div className="core-actions">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setDeletingTask(null)}
            >
              {t.cancel}
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await api(
                    base + "/" + deletingTask.id,
                    { version: deletingTask.version },
                    true,
                    "DELETE",
                  );
                  setDeletingTask(null);
                  await client.invalidateQueries();
                } catch (cause) {
                  setError(message(t, cause));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? t.loading : t.confirm}
            </Button>
          </div>
        </CoreDialog>
      )}
      {drawerTask && project && (
        <CoreDialog title={t.task} t={t} drawer onClose={closeTaskDrawer}>
          <TaskContent
            key={drawerTask}
            wid={wid}
            role={role}
            userId={userId}
            t={t}
            projectId={project.id}
            taskId={drawerTask}
          />
        </CoreDialog>
      )}
      {bulkRows && project && (
        <CoreDialog
          title={t.bulkEdit}
          t={t}
          onClose={() => {
            if (!busy) setBulkRows(null);
          }}
        >
          <form
            className="core-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveBulk(event.currentTarget);
            }}
          >
            {bulkError && (
              <p className="core-alert" role="alert">
                {bulkError}
              </p>
            )}
            <fieldset disabled={busy}>
              <Field name="priority" label={t.priority}>
                <select name="priority">
                  <option value="">{t.keepCurrent}</option>
                  {priorities.map((value) => (
                    <option key={value} value={value}>
                      {text(t, value)}
                    </option>
                  ))}
                </select>
              </Field>
              {project.canManage && (
                <label className="core-inline-check">
                  <input
                    type="checkbox"
                    checked={replaceAssignees}
                    onChange={(event) =>
                      setReplaceAssignees(event.target.checked)
                    }
                  />
                  {t.replaceAssignees}
                </label>
              )}
              {replaceAssignees && (
                <AssigneeFields
                  t={t}
                  members={project.members}
                  workspaceId={wid}
                />
              )}
            </fieldset>
            <Button disabled={busy || !bulkRows.length}>{t.save}</Button>
          </form>
        </CoreDialog>
      )}
      {gantt && project && !trash ? (
        <TaskGantt
          project={project}
          base={base}
          filters={params.toString()}
          t={t}
          locale={locale}
          onOpen={openTaskDrawer}
        />
      ) : calendar && project && !trash ? (
        <TaskCalendar
          base={base}
          filters={params.toString()}
          t={t}
          locale={locale}
          onOpen={openTaskDrawer}
          onCreate={
            canCreate
              ? (day) => {
                  setQuickColumn(null);
                  setCalendarCreate(day);
                  setCreating(true);
                }
              : undefined
          }
        />
      ) : project && kanban && !trash ? (
        configuration.isPending ? (
          <p role="status">{t.loading}</p>
        ) : configuration.error ? (
          <p role="alert">{message(t, configuration.error)}</p>
        ) : (
          <KanbanBoard
            statuses={statuses}
            tasks={
              boardPreview?.key === boardKey ? boardPreview.items : boardItems
            }
            columns={Object.fromEntries(
              statuses.map((column, index) => [
                column.id,
                {
                  total: columnsQuery[index]?.data?.total ?? 0,
                  page:
                    columnsQuery[index]?.data?.page ?? pages[column.id] ?? 1,
                  pending: columnsQuery[index]?.isPending ?? true,
                  error: columnsQuery[index]?.error,
                  retry: () => void columnsQuery[index]?.refetch(),
                },
              ]),
            )}
            locked={busy || !!project.archivedAt}
            locale={locale}
            t={t}
            onOpen={openTaskDrawer}
            onDelete={(task) => {
              setError("");
              setDeletingTask(task);
            }}
            onPage={(id, page) =>
              setColumnPages({ key: boardKey, pages: { ...pages, [id]: page } })
            }
            onCreate={
              canCreate
                ? (id) => {
                    setCalendarCreate(null);
                    setQuickColumn(id);
                    setCreating(true);
                  }
                : undefined
            }
            onMove={(task, target, anchor) =>
              void moveCard(task, target, anchor)
            }
          />
        )
      ) : tasks.isPending ? (
        <p role="status">{t.loading}</p>
      ) : tasks.error ? (
        <p role="alert">
          {message(t, tasks.error)}
          <Button onClick={() => void tasks.refetch()}>{t.retry}</Button>
        </p>
      ) : !displayedItems.length ? (
        <div className="core-empty">
          <ListTodo size={30} />
          <h2>{t.empty}</h2>
        </div>
      ) : (
        <div
          className="core-table-wrap task-sheet-scroll"
          role="region"
          aria-label={project ? project.name : t.myTasks}
          tabIndex={0}
        >
          <table
            className="core-table task-table task-sheet"
            onKeyDown={(event) => {
              if (
                !(event.target instanceof HTMLElement) ||
                event.target.matches("input, select, textarea") ||
                event.target.closest("form") ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey
              )
                return;
              const cell = event.target.closest("tbody td");
              if (!(cell instanceof HTMLTableCellElement)) return;
              const row = cell.parentElement;
              const target =
                event.key === "ArrowLeft"
                  ? cell.previousElementSibling
                  : event.key === "ArrowRight"
                    ? cell.nextElementSibling
                    : event.key === "ArrowUp"
                      ? row?.previousElementSibling?.children[cell.cellIndex]
                      : event.key === "ArrowDown"
                        ? row?.nextElementSibling?.children[cell.cellIndex]
                        : null;
              if (target instanceof HTMLElement) {
                event.preventDefault();
                (
                  target.querySelector<HTMLElement>(
                    "a, button:not(:disabled), input:not(:disabled)",
                  ) ?? target
                ).focus();
              }
            }}
          >
            <thead>
              <tr>
                {project && !trash && role !== "VIEWER" && (
                  <th scope="col">
                    <input
                      type="checkbox"
                      aria-label={t.selectPage}
                      checked={allPageSelected}
                      disabled={busy || !selectableRows.length}
                      onChange={(event) => {
                        const existing = new Map(
                          selectedRows.map((row) => [row.id, row]),
                        );
                        setSelection({
                          key: selectionKey,
                          rows: event.target.checked
                            ? selectableRows.map(
                                ({ id, version }) =>
                                  existing.get(id) ?? { id, version },
                              )
                            : [],
                        });
                      }}
                    />
                  </th>
                )}
                {sortColumn("title", t.title)}
                {!project && <th>{t.project}</th>}
                {visibleDataColumns.map((key) => {
                  const label = columns.find(([id]) => id === key)![1];
                  return (
                    <Fragment key={key}>
                      {key === "assignees" ? (
                        <th scope="col" style={columnStyle(key)}>
                          {label}
                        </th>
                      ) : (
                        sortColumn(key, label)
                      )}
                    </Fragment>
                  );
                })}
                {project && !trash && <th>{t.order}</th>}
              </tr>
            </thead>
            <tbody>
              {displayedItems.map((task, index) => {
                const editable =
                  !project?.archivedAt &&
                  !task.deletedAt &&
                  role !== "VIEWER" &&
                  (project?.canManage ||
                    task.createdById === userId ||
                    task.assignees.some((a) => a.userId === userId));
                const previous = displayedItems[index - 1],
                  next = displayedItems[index + 1];
                return (
                  <Fragment key={task.id}>
                    {!project &&
                      groupBy !== "none" &&
                      (index === 0 ||
                        groupValue(previous!) !== groupValue(task)) && (
                        <tr className="personal-task-group">
                          <th
                            scope="row"
                            colSpan={2 + visibleDataColumns.length}
                          >
                            {groupLabel(groupValue(task))}
                          </th>
                        </tr>
                      )}
                    <tr>
                      {project && !trash && role !== "VIEWER" && (
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`${t.selectRow}: ${task.title}`}
                            disabled={!task.canEdit || busy}
                            checked={selectedRows.some(
                              (row) => row.id === task.id,
                            )}
                            onChange={(event) =>
                              setSelection({
                                key: selectionKey,
                                rows: event.target.checked
                                  ? [
                                      ...selectedRows,
                                      { id: task.id, version: task.version },
                                    ]
                                  : selectedRows.filter(
                                      (row) => row.id !== task.id,
                                    ),
                              })
                            }
                          />
                        </td>
                      )}
                      <td
                        tabIndex={0}
                        onKeyDown={(event) => {
                          if (
                            event.key === "F2" &&
                            project &&
                            !trash &&
                            task.canEdit &&
                            !busy &&
                            !event.currentTarget.querySelector("form")
                          ) {
                            event.preventDefault();
                            setError("");
                            setTitleEdit({
                              id: task.id,
                              key: selectionKey,
                              task,
                              title: task.title,
                              version: task.version,
                            });
                          }
                        }}
                      >
                        {titleEdit?.id === task.id && project && !trash ? (
                          <form
                            className="task-inline-edit"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void saveTitle(event.currentTarget);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Escape" && !busy) {
                                event.stopPropagation();
                                event.currentTarget.closest("td")?.focus();
                                setTitleEdit(null);
                              }
                            }}
                          >
                            <input
                              autoFocus
                              aria-label={t.title}
                              required
                              maxLength={120}
                              value={titleEdit.title}
                              disabled={busy}
                              onChange={(event) =>
                                setTitleEdit({
                                  ...titleEdit,
                                  title: event.target.value,
                                })
                              }
                            />
                            <Button
                              variant="ghost"
                              disabled={busy || !titleEdit.title.trim()}
                            >
                              {t.save}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={busy}
                              onClick={(event) => {
                                event.currentTarget.closest("td")?.focus();
                                setTitleEdit(null);
                              }}
                            >
                              {t.cancel}
                            </Button>
                          </form>
                        ) : (
                          <div className="task-sheet-title">
                            <Link
                              className="task-title"
                              href={toHref(
                                `/workspaces/${wid}/projects/${task.projectId}/tasks/${task.id}`,
                              )}
                            >
                              {task.hiddenFromKanban ? (
                                <s>{task.title}</s>
                              ) : (
                                task.title
                              )}
                            </Link>
                            {project && (
                              <Button
                                type="button"
                                variant="ghost"
                                aria-label={`${t.task}: ${task.title}`}
                                onClick={(event) =>
                                  openTaskDrawer(task.id, event.currentTarget)
                                }
                              >
                                {t.task}
                              </Button>
                            )}
                            {project && !trash && task.canEdit && (
                              <Button
                                type="button"
                                variant="ghost"
                                disabled={busy}
                                aria-label={`${t.edit}: ${task.title}`}
                                onClick={() => {
                                  setError("");
                                  setTitleEdit({
                                    id: task.id,
                                    key: selectionKey,
                                    task,
                                    title: task.title,
                                    version: task.version,
                                  });
                                }}
                              >
                                {t.edit}
                              </Button>
                            )}
                          </div>
                        )}
                        {task.labels.length > 0 && (
                          <span className="task-row-labels">
                            {task.labels.map(({ label }) => (
                              <span key={label.id} className="task-label">
                                <i style={{ backgroundColor: label.color }} />
                                {label.name}
                              </span>
                            ))}
                          </span>
                        )}
                        {task.deletedAt && (
                          <small className="core-caption"> · {t.deleted}</small>
                        )}
                      </td>
                      {!project && <td>{task.project.name}</td>}
                      {visibleDataColumns.map((key) => (
                        <Fragment key={key}>
                          {
                            {
                              workflow: sheetCell(
                                task,
                                "workflow",
                                t.status,
                                task.workflowStatusId,
                                <StatusBadge status={task.status}>
                                  {workflowName(task.workflowStatus, t)}
                                </StatusBadge>,
                                (
                                  configuration.data?.statuses ?? [
                                    task.workflowStatus,
                                  ]
                                )
                                  .filter(
                                    (status) =>
                                      status.id === task.workflowStatusId ||
                                      ((status.category === task.status ||
                                        (
                                          taskTransitions[task.status] ?? []
                                        ).includes(status.category)) &&
                                        (task.canManage ||
                                          (status.category !== "DONE" &&
                                            task.status !== "DONE"))),
                                  )
                                  .map((status) => ({
                                    id: status.id,
                                    label: workflowName(status, t),
                                    category: status.category,
                                  })),
                              ),
                              priority: sheetCell(
                                task,
                                "priority",
                                t.priority,
                                task.priority,
                                <PriorityIndicator
                                  priority={task.priority}
                                  label={text(t, task.priority)}
                                />,
                                priorities.map((priority) => ({
                                  id: priority,
                                  label: text(t, priority),
                                })),
                              ),
                              assignees: (
                                <td tabIndex={0}>
                                  {task.assignees.length
                                    ? task.assignees.map((a) => (
                                        <Link
                                          key={a.userId}
                                          href={toHref(
                                            `/workspaces/${wid}/members/${a.userId}`,
                                          )}
                                        >
                                          <Avatar
                                            name={a.member.membership.user.name}
                                            userId={a.userId}
                                            workspaceId={wid}
                                            size="small"
                                          />{" "}
                                          {a.member.membership.user.name}
                                        </Link>
                                      ))
                                    : t.noAssignees}
                                </td>
                              ),
                              dueAt: sheetCell(
                                task,
                                "dueAt",
                                t.dueAt,
                                dateInput(task.dueAt),
                                task.deadlineAt ? (
                                  <span
                                    className={
                                      deadlineState(
                                        task.deadlineAt,
                                        task.completedAt,
                                        now,
                                      ) === "OVERDUE"
                                        ? "task-overdue"
                                        : ""
                                    }
                                  >
                                    {formatDeadline(task.deadlineAt, locale)}{" "}
                                    <DeadlineBadge
                                      deadlineAt={task.deadlineAt}
                                      completedAt={task.completedAt}
                                      now={now}
                                      t={t}
                                      locale={locale}
                                    />
                                  </span>
                                ) : (
                                  <span
                                    className={
                                      task.overdue ? "task-overdue" : ""
                                    }
                                  >
                                    {displayDate(task.dueAt, locale)}
                                    {task.overdue ? ` · ${t.overdue}` : ""}
                                  </span>
                                ),
                              ),
                              estimatedMinutes: deadlineInputCell(task),
                            }[key]
                          }
                        </Fragment>
                      ))}
                      {project && !trash && (
                        <td>
                          <div className="task-order">
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label={`${t.up}: ${task.title}`}
                              disabled={
                                !editable ||
                                sort !== "position" ||
                                direction !== "asc" ||
                                busy ||
                                !previous ||
                                previous.status !== task.status ||
                                previous.workflowStatusId !==
                                  task.workflowStatusId
                              }
                              onClick={() =>
                                void reorder(task, previous!, true)
                              }
                            >
                              <ArrowUp size={15} />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label={`${t.down}: ${task.title}`}
                              disabled={
                                !editable ||
                                sort !== "position" ||
                                direction !== "asc" ||
                                busy ||
                                !next ||
                                next.status !== task.status ||
                                next.workflowStatusId !== task.workflowStatusId
                              }
                              onClick={() => void reorder(task, next!, false)}
                            >
                              <ArrowDown size={15} />
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {tasks.data && ((!kanban && !calendar && !gantt) || trash) && (
        <div className="core-pager">
          <Button
            variant="outline"
            disabled={page <= 1 || tasks.isFetching}
            onClick={() => setPage((p) => p - 1)}
          >
            {t.previous}
          </Button>
          <span>
            {page} / {Math.max(1, Math.ceil(tasks.data.total / 20))}
          </span>
          <Button
            variant="outline"
            disabled={page * 20 >= tasks.data.total || tasks.isFetching}
            onClick={() => setPage((p) => p + 1)}
          >
            {t.next}
          </Button>
        </div>
      )}
      {viewDeleting && (
        <CoreDialog
          title={t.deleteView}
          t={t}
          onClose={() => setViewDeleting(false)}
        >
          <p>{t.confirmSavedViewDelete}</p>
          {viewError && <p role="alert">{viewError}</p>}
          <div className="core-toolbar">
            <Button
              type="button"
              variant="outline"
              onClick={() => setViewDeleting(false)}
            >
              {t.cancel}
            </Button>
            <Button
              type="button"
              disabled={viewBusy}
              onClick={() => void removeView()}
            >
              {t.deleteView}
            </Button>
          </div>
        </CoreDialog>
      )}
      {creating && project && (
        <CoreDialog
          title={t.newTask}
          t={t}
          onClose={() => {
            createKey.current = null;
            setCreating(false);
          }}
        >
          <form
            className="core-form"
            onSubmit={async (e) => {
              e.preventDefault();
              // A ref, not `busy`: a second submit in the same render must not send.
              if (createPending.current) return;
              createPending.current = true;
              createKey.current ??= crypto.randomUUID();
              const body = taskBody(e.currentTarget),
                f = new FormData(e.currentTarget);
              setBusy(true);
              setError("");
              try {
                const task = await api<Task>(
                  base,
                  {
                    ...body,
                    ...(calendarCreate
                      ? {
                          startAt: f.get("startAt")
                            ? calendarDate(String(f.get("startAt")))
                            : null,
                          dueAt: f.get("dueAt")
                            ? calendarDate(String(f.get("dueAt")), true)
                            : null,
                        }
                      : {}),
                    ...(quickColumn ? { workflowStatusId: quickColumn } : {}),
                    assigneeIds: f.getAll("assigneeIds"),
                  },
                  true,
                  undefined,
                  { "Idempotency-Key": createKey.current },
                );
                createKey.current = null;
                await client.invalidateQueries();
                setCreating(false);
                if (!quickColumn && !calendarCreate)
                  router.push(
                    toHref(
                      `/workspaces/${wid}/projects/${project.id}/tasks/${task.id}`,
                    ),
                  );
              } catch (e) {
                // Keep the key on every failure: an earlier lost response may already have committed.
                setError(message(t, e));
              } finally {
                createPending.current = false;
                setBusy(false);
              }
            }}
          >
            <TaskFields t={t} initialDate={calendarCreate ?? undefined} />
            {project.canManage && (
              <AssigneeFields
                t={t}
                members={project.members}
                workspaceId={wid}
              />
            )}
            <p className="core-caption">{t.TODO}</p>
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{busy ? t.loading : t.create}</Button>
          </form>
        </CoreDialog>
      )}
    </section>
  );
}
export function TaskDetail({
  workspaceId,
  projectId,
  taskId,
}: {
  workspaceId: string;
  projectId: string;
  taskId: string;
}) {
  return (
    <ManagementShell workspaceId={workspaceId} title="task">
      {(ctx) => (
        <TaskContent
          key={ctx.wid + projectId + taskId}
          {...ctx}
          projectId={projectId}
          taskId={taskId}
        />
      )}
    </ManagementShell>
  );
}
function TaskContent({
  wid,
  projectId,
  taskId,
  calendarDates = false,
  role,
  userId,
  t,
}: ManagementContext & {
  projectId: string;
  taskId: string;
  calendarDates?: boolean;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const toHref = useHref();
  const { locale } = usePreferences();
  const base = `/workspaces/${wid}/projects/${projectId}/tasks/${taskId}`;
  const task = useQuery({
    queryKey: ["task", wid, projectId, taskId],
    queryFn: () => api<Task>(base),
  });
  // A deleted task is not recorded as viewed: the API answers 404 for it.
  useRememberRecent(
    wid,
    userId,
    base,
    task.data?.deletedAt ? undefined : task.data?.title,
    true,
  );
  const now = useDeadlineClock([task.data?.deadlineAt], wid, true);
  const project = useQuery({
    queryKey: ["project", wid, projectId],
    queryFn: () => api<Project>(`/workspaces/${wid}/projects/${projectId}`),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [assigning, setAssigning] = useState<Task | null>(null);
  const [moving, setMoving] = useState<Task | null>(null);
  // Set by the first edit of the properties form; the form keeps showing this
  // snapshot so a refresh cannot discard typed values.
  const [draft, setDraft] = useState<{ task: Task; version: number } | null>(
    null,
  );
  const [confirm, setConfirm] = useState<{
    text: string;
    path: string;
    method?: "DELETE";
    version: number;
  } | null>(null);
  const [destinationSearch, setDestinationSearch] = useState("");
  const [destinationPage, setDestinationPage] = useState(1);
  const destinations = useQuery({
    queryKey: ["task-destinations", wid, destinationSearch, destinationPage],
    queryFn: () =>
      api<PageResult<Project>>(
        `/workspaces/${wid}/projects?${new URLSearchParams({ search: destinationSearch, page: String(destinationPage), pageSize: "20" })}`,
      ),
    enabled: !!moving,
  });
  async function run(
    path: string,
    body: Record<string, unknown> & { version: number },
    method: "PATCH" | "DELETE" | undefined,
    // Lets the open form retry against the version the user was just told about.
    adopt: (version: number) => void,
    hint: string = t.draftKept,
  ) {
    setBusy(true);
    setError("");
    setNotice(false);
    try {
      const result = await api<Task>(path, body, true, method);
      if (result.projectId && result.projectId !== projectId) {
        router.push(
          toHref(
            `/workspaces/${wid}/projects/${result.projectId}/tasks/${taskId}`,
          ),
        );
      }
      // A just-deleted task must not refetch its comments, attachments or
      // recurrence (404) before the deleted state renders and unmounts them.
      if (result.deletedAt)
        client.setQueryData(["task", wid, projectId, taskId], result);
      await client.invalidateQueries(
        result.deletedAt
          ? {
              predicate: ({ queryKey: [kind, key] }) =>
                key !== base ||
                ![
                  "task-comments",
                  "task-attachments",
                  "task-recurrence",
                ].includes(String(kind)),
            }
          : undefined,
      );
      setNotice(true);
      setAssigning(null);
      setMoving(null);
      setConfirm(null);
      return true;
    } catch (e) {
      const fresh = await newerTask(e, base, body.version);
      if (fresh) {
        adopt(fresh.version);
        client.setQueryData(["task", wid, projectId, taskId], fresh);
      }
      setError(
        fresh ? `${taskChanged(t, fresh)} ${hint}`.trim() : message(t, e),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (task.isPending || project.isPending)
    return <p role="status">{t.loading}</p>;
  if (task.error || project.error)
    return (
      <p role="alert">
        {message(t, task.error ?? project.error)}
        <Button
          onClick={() => {
            void task.refetch();
            void project.refetch();
          }}
        >
          {t.retry}
        </Button>
      </p>
    );
  const item = task.data,
    p = project.data;
  return (
    <div className="task-detail-content">
      <Link
        className="core-back"
        href={toHref(`/workspaces/${wid}/projects/${projectId}`)}
      >
        ← {p.name}
      </Link>
      {error && (
        <p role="alert" className="core-alert">
          {error}
          <Button
            variant="ghost"
            onClick={() => {
              void task.refetch();
              void project.refetch();
            }}
          >
            {t.reload}
          </Button>
        </p>
      )}
      {notice && <p role="status">{t.success}</p>}
      <div className="task-detail-layout">
        <div className="task-detail-main">
          <section className="task-detail-intro">
            <div className="core-list-meta">
              <StatusBadge status={item.status}>
                {text(t, item.status)}
              </StatusBadge>
              <PriorityIndicator
                priority={item.priority}
                label={text(t, item.priority)}
              />
              {item.deletedAt && <span>{t.deleted}</span>}
              {item.overdue && (
                <span className="task-overdue">{t.overdue}</span>
              )}
              {item.project.archivedAt && <span>{t.archived}</span>}
            </div>
            <span className="task-identifier">
              TF-{item.id.slice(0, 8).toUpperCase()}
            </span>
            {editing ? (
              <form
                className="core-form task-content-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  void run(
                    base,
                    {
                      version: editing.version,
                      title: fields.get("title"),
                      description: fields.get("description"),
                    },
                    "PATCH",
                    (version) => setEditing({ ...editing, version }),
                  ).then((saved) => {
                    if (saved) setEditing(null);
                  });
                }}
              >
                <fieldset disabled={busy}>
                  <Field
                    name="title"
                    label={t.title}
                    value={editing.title}
                    required
                    maxLength={120}
                  />
                  <Field
                    name="description"
                    label={t.description}
                    type="textarea"
                    value={editing.description}
                    maxLength={5000}
                  />
                </fieldset>
                {error && <p role="alert">{error}</p>}
                <div className="core-actions">
                  <Button disabled={busy}>{busy ? t.loading : t.save}</Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setEditing(null)}
                  >
                    {t.cancel}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <div className="task-title-row">
                  <h2>{item.title}</h2>
                  {item.canEdit && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setError("");
                        setEditing(item);
                      }}
                    >
                      <Pencil size={16} />
                      {t.edit}
                    </Button>
                  )}
                </div>
                <h3>{t.description}</h3>
                {item.canEdit ? (
                  <button
                    type="button"
                    className="task-description task-description-editable"
                    aria-label={t.editDescription}
                    onClick={() => {
                      setError("");
                      setEditing(item);
                    }}
                  >
                    {item.description || t.addDescription}
                  </button>
                ) : (
                  <p className="task-description">{item.description || "—"}</p>
                )}
              </>
            )}
          </section>
          {(!item.deletedAt || p.canManage) && (
            <TaskComments
              base={base}
              userId={userId}
              canWrite={
                !item.deletedAt &&
                !p.archivedAt &&
                role !== "VIEWER" &&
                (p.canManage ||
                  p.members.some((member) => member.userId === userId))
              }
              canModerate={p.canManage}
              deleted={!!item.deletedAt}
              t={t}
              locale={locale}
            />
          )}
          {!item.deletedAt && (
            <>
              <TaskAttachments
                base={base}
                userId={userId}
                canWrite={
                  !p.archivedAt &&
                  role !== "VIEWER" &&
                  (p.canManage ||
                    p.members.some((member) => member.userId === userId))
                }
                canModerate={p.canManage}
                t={t}
              />
              <TaskRecurrence
                base={base}
                canManage={p.canManage && !p.archivedAt}
                t={t}
              />
            </>
          )}
        </div>
        <aside className="task-detail-sidebar" aria-label={t.taskDetails}>
          <AdvancedTaskDetails
            wid={wid}
            projectId={projectId}
            task={item}
            t={t}
          />
          <dl className="task-facts">
            <div>
              <dt>{t.project}</dt>
              <dd>{p.name}</dd>
            </div>
            <div>
              <dt>{t.assignees}</dt>
              <dd>
                {item.assignees.length
                  ? item.assignees.map((a) => (
                      <Link
                        key={a.userId}
                        href={toHref(`/workspaces/${wid}/members/${a.userId}`)}
                      >
                        <Avatar
                          name={a.member.membership.user.name}
                          userId={a.userId}
                          workspaceId={wid}
                          size="small"
                        />{" "}
                        {a.member.membership.user.name}
                      </Link>
                    ))
                  : t.noAssignees}
              </dd>
            </div>
            <div>
              <dt>{t.startAt}</dt>
              <dd>{displayDate(item.startAt, locale)}</dd>
            </div>
            <div>
              <dt>{t.dueAt}</dt>
              <dd>{displayDate(item.dueAt, locale)}</dd>
            </div>
            {item.deadlineMode === "ESTIMATED_DURATION" && (
              <div>
                <dt>{t.estimatedEffort}</dt>
                <dd>
                  {t.minutesValue.replace("{n}", String(item.estimatedMinutes))}
                </dd>
              </div>
            )}
            {item.deadlineMode === "FIXED_COMPLETION_TIME" && (
              <div>
                <dt>{t.completionTimeShort}</dt>
                <dd>{item.completionTime}</dd>
              </div>
            )}
            {item.deadlineAt && (
              <>
                <div>
                  <dt>{t.effectiveDeadline}</dt>
                  <dd>
                    {formatDeadlineDetail(item.deadlineAt)}{" "}
                    <DeadlineBadge
                      deadlineAt={item.deadlineAt}
                      completedAt={item.completedAt}
                      now={now}
                      t={t}
                      locale={locale}
                    />
                  </dd>
                </div>
                {deadlineState(item.deadlineAt, item.completedAt, now) !==
                  "NONE" && (
                  <div>
                    <dt>{t.timeRemaining}</dt>
                    <dd>
                      {Date.parse(item.deadlineAt) > now
                        ? formatDuration(Date.parse(item.deadlineAt) - now, t)
                        : t.overdue}
                    </dd>
                  </div>
                )}
              </>
            )}
            {item.completedAt && (
              <div>
                <dt>{t.completed}</dt>
                <dd>{displayDate(item.completedAt, locale)}</dd>
              </div>
            )}
          </dl>
          {item.canEdit && (
            <form
              className="core-form task-properties-form"
              key={draft?.task.version ?? item.version}
              onChange={() => {
                if (!draft) setDraft({ task: item, version: item.version });
              }}
              onSubmit={(event) => {
                event.preventDefault();
                const fields = taskBody(event.currentTarget, calendarDates);
                void run(
                  base,
                  {
                    version: draft?.version ?? item.version,
                    priority: fields.priority,
                    estimatedMinutes: fields.estimatedMinutes,
                    completionTime: fields.completionTime,
                    startAt: fields.startAt,
                    dueAt: fields.dueAt,
                  },
                  "PATCH",
                  (version) => setDraft({ task: draft?.task ?? item, version }),
                ).then((saved) => {
                  if (saved) setDraft(null);
                });
              }}
            >
              {draft && draft.version !== item.version && (
                <p role="status">
                  {taskChanged(t, item)} {t.draftKept}
                </p>
              )}
              <fieldset disabled={busy}>
                <TaskPropertiesFields
                  task={draft?.task ?? item}
                  t={t}
                  calendarDates={calendarDates}
                />
              </fieldset>
              <div className="core-actions">
                <Button disabled={busy}>{busy ? t.loading : t.save}</Button>
                {draft && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setDraft(null);
                    }}
                  >
                    {t.cancel}
                  </Button>
                )}
              </div>
            </form>
          )}
          <div className="task-access">
            <h3>{t.yourAccess}</h3>
            <p>
              {item.canManage && !item.deletedAt
                ? t.taskManageAccess
                : item.canEdit
                  ? t.taskEditAccess
                  : t.readOnly}
            </p>
          </div>
          <div className="core-actions">
            {item.canManage && !item.deletedAt && (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    setError("");
                    setAssigning(item);
                  }}
                >
                  {t.manageAssignees}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setError("");
                    setMoving(item);
                  }}
                >
                  {t.moveTask}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    setConfirm({
                      text: t.confirmDeleteTask,
                      path: base,
                      method: "DELETE",
                      version: item.version,
                    });
                  }}
                >
                  {t.deleteTask}
                </Button>
              </>
            )}
            {item.canManage && item.deletedAt && (
              <Button
                disabled={busy}
                onClick={() => {
                  setError("");
                  setConfirm({
                    text: t.confirmTaskRestore,
                    path: base + "/restore",
                    version: item.version,
                  });
                }}
              >
                {t.restore}
              </Button>
            )}
          </div>
        </aside>
      </div>
      {assigning && (
        <CoreDialog
          title={t.manageAssignees}
          t={t}
          onClose={() => setAssigning(null)}
        >
          <form
            className="core-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void run(
                base + "/assignees",
                {
                  version: assigning.version,
                  assigneeIds: f.getAll("assigneeIds"),
                },
                undefined,
                (version) => setAssigning({ ...assigning, version }),
              );
            }}
          >
            <AssigneeFields
              workspaceId={wid}
              t={t}
              members={p.members}
              selected={assigning.assignees.map((a) => a.userId)}
            />
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{busy ? t.loading : t.save}</Button>
          </form>
        </CoreDialog>
      )}
      {moving && (
        <CoreDialog title={t.moveTask} t={t} onClose={() => setMoving(null)}>
          <label className="core-field">
            {t.search}
            <input
              type="search"
              maxLength={120}
              value={destinationSearch}
              onChange={(e) => {
                setDestinationSearch(e.target.value);
                setDestinationPage(1);
              }}
            />
          </label>
          {destinations.isPending ? (
            <p>{t.loading}</p>
          ) : destinations.error ? (
            <p role="alert">
              {message(t, destinations.error)}
              <Button onClick={() => void destinations.refetch()}>
                {t.retry}
              </Button>
            </p>
          ) : (
            <form
              className="core-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(
                  base + "/move",
                  {
                    version: moving.version,
                    projectId: f.get("projectId"),
                    clearAssignees: f.has("clearAssignees"),
                  },
                  undefined,
                  (version) => setMoving({ ...moving, version }),
                );
              }}
            >
              <p>{t.moveHelp}</p>
              <Field name="projectId" label={t.project}>
                <select name="projectId" required>
                  <option value="">{t.project}</option>
                  {destinations.data.items
                    .filter(
                      (d) =>
                        d.id !== projectId &&
                        (role === "OWNER" ||
                          role === "MANAGER" ||
                          d.ownerId === userId),
                    )
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                </select>
              </Field>
              <div className="core-pager">
                <Button
                  type="button"
                  disabled={destinationPage === 1}
                  onClick={() => setDestinationPage((p) => p - 1)}
                >
                  {t.previous}
                </Button>
                <span>
                  {destinationPage} /{" "}
                  {Math.max(
                    1,
                    Math.ceil(
                      destinations.data.total / destinations.data.pageSize,
                    ),
                  )}
                </span>
                <Button
                  type="button"
                  disabled={
                    destinationPage * destinations.data.pageSize >=
                    destinations.data.total
                  }
                  onClick={() => setDestinationPage((p) => p + 1)}
                >
                  {t.next}
                </Button>
              </div>
              <label className="core-inline-check">
                <input name="clearAssignees" type="checkbox" />
                {t.clearAssignees}
              </label>
              {error && <p role="alert">{error}</p>}
              <Button disabled={busy}>{busy ? t.loading : t.moveTask}</Button>
            </form>
          )}
        </CoreDialog>
      )}
      {confirm && (
        <CoreDialog
          title={t.confirm}
          t={t}
          onClose={() => {
            if (!busy) setConfirm(null);
          }}
        >
          <p>{confirm.text}</p>
          {error && <p role="alert">{error}</p>}
          <div className="core-actions">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setConfirm(null)}
            >
              {t.cancel}
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                void run(
                  confirm.path,
                  { version: confirm.version },
                  confirm.method,
                  (version) => setConfirm({ ...confirm, version }),
                  "",
                )
              }
            >
              {busy ? t.loading : t.confirm}
            </Button>
          </div>
        </CoreDialog>
      )}
    </div>
  );
}
