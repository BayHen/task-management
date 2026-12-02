"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, ArrowUp, ArrowDown, ListTodo } from "lucide-react";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { usePreferences } from "@/lib/store";
import {
  Task,
  Project,
  ProjectMember,
  PageResult,
  priorities,
  taskStatuses,
  taskTransitions,
  dateInput,
  dateValue,
  displayDate,
} from "@/lib/core-types";
import { ManagementShell, ManagementContext } from "./management-shell";
import { CoreDialog, Field } from "./core-form";
import { Button } from "./ui/button";
function text(t: CoreText, key: string) {
  return t[key as keyof CoreText] ?? key;
}
function AssigneeFields({
  t,
  members,
  selected = [],
}: {
  t: CoreText;
  members: ProjectMember[];
  selected?: string[];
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
              {m.membership.user.name}
            </label>
          ))}
      </div>
    </fieldset>
  );
}
function TaskFields({ t, task }: { t: CoreText; task?: Task }) {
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
      <div className="core-split">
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
          value={dateInput(task?.startAt)}
        />
        <Field
          name="dueAt"
          label={t.dueAt}
          type="date"
          value={dateInput(task?.dueAt)}
        />
      </div>
    </>
  );
}
function taskBody(form: HTMLFormElement) {
  const f = new FormData(form);
  return {
    title: f.get("title"),
    description: f.get("description"),
    priority: f.get("priority"),
    startAt: dateValue(f.get("startAt")),
    dueAt: dateValue(f.get("dueAt"), true),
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
      {(ctx) => <TaskList key={ctx.wid} {...ctx} />}
    </ManagementShell>
  );
}
function TaskList({
  wid,
  role,
  userId,
  t,
  project,
}: ManagementContext & { project?: Project }) {
  const client = useQueryClient();
  const router = useRouter();
  const { locale } = usePreferences();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [assignee, setAssignee] = useState("");
  const [overdue, setOverdue] = useState(false);
  const [trash, setTrash] = useState(false);
  const [dueAfter, setDueAfter] = useState("");
  const [dueBefore, setDueBefore] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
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
    page: String(page),
    pageSize: "20",
    ...(status ? { status } : {}),
    ...(priority ? { priority } : {}),
    ...(assignee ? { assigneeId: assignee } : {}),
    ...(overdue ? { overdue: "true" } : {}),
    ...(trash ? { deleted: "true" } : {}),
    ...(dueAfter ? { dueAfter: String(dateValue(dueAfter)) } : {}),
    ...(dueBefore ? { dueBefore: String(dateValue(dueBefore, true)) } : {}),
  });
  const tasks = useQuery({
    queryKey: [
      project ? "tasks" : "my-tasks",
      wid,
      project?.id ?? "",
      params.toString(),
    ],
    queryFn: () => api<PageResult<Task>>(base + "?" + params),
  });
  async function reorder(task: Task, anchor: Task, before: boolean) {
    setBusy(true);
    setError("");
    try {
      await api(base + `/${task.id}/reorder`, {
        version: task.version,
        ...(before ? { beforeId: anchor.id } : { afterId: anchor.id }),
      });
      await client.invalidateQueries({ queryKey: ["tasks", wid, project?.id] });
    } catch (e) {
      setError(message(t, e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="core-section task-section">
      {project && (
        <div className="section-heading">
          <h2>{t.taskCount}</h2>
          {canCreate && (
            <Button
              onClick={() => {
                setError("");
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
      {tasks.isPending ? (
        <p role="status">{t.loading}</p>
      ) : tasks.error ? (
        <p role="alert">
          {message(t, tasks.error)}
          <Button onClick={() => void tasks.refetch()}>{t.retry}</Button>
        </p>
      ) : !tasks.data.items.length ? (
        <div className="core-empty">
          <ListTodo size={30} />
          <h2>{t.empty}</h2>
        </div>
      ) : (
        <div className="core-table-wrap">
          <table className="core-table task-table">
            <thead>
              <tr>
                <th>{t.title}</th>
                {!project && <th>{t.project}</th>}
                <th>{t.status}</th>
                <th>{t.priority}</th>
                <th>{t.assignees}</th>
                <th>{t.dueAt}</th>
                {project && !trash && <th>{t.order}</th>}
              </tr>
            </thead>
            <tbody>
              {tasks.data.items.map((task, index) => {
                const editable =
                  !project?.archivedAt &&
                  !task.deletedAt &&
                  role !== "VIEWER" &&
                  (project?.canManage ||
                    task.createdById === userId ||
                    task.assignees.some((a) => a.userId === userId));
                const previous = tasks.data.items[index - 1],
                  next = tasks.data.items[index + 1];
                return (
                  <tr key={task.id}>
                    <td>
                      <Link
                        className="task-title"
                        href={`/workspaces/${wid}/projects/${task.projectId}/tasks/${task.id}`}
                      >
                        {task.title}
                      </Link>
                      {task.deletedAt && (
                        <small className="core-caption"> · {t.deleted}</small>
                      )}
                    </td>
                    {!project && <td>{task.project.name}</td>}
                    <td>
                      <span className="core-badge">{text(t, task.status)}</span>
                    </td>
                    <td>{text(t, task.priority)}</td>
                    <td>
                      {task.assignees
                        .map((a) => a.member.membership.user.name)
                        .join(", ") || t.noAssignees}
                    </td>
                    <td>
                      <span className={task.overdue ? "task-overdue" : ""}>
                        {displayDate(task.dueAt, locale)}
                        {task.overdue ? ` · ${t.overdue}` : ""}
                      </span>
                    </td>
                    {project && !trash && (
                      <td>
                        <div className="task-order">
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`${t.up}: ${task.title}`}
                            disabled={
                              !editable ||
                              busy ||
                              !previous ||
                              previous.status !== task.status
                            }
                            onClick={() => void reorder(task, previous!, true)}
                          >
                            <ArrowUp size={15} />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`${t.down}: ${task.title}`}
                            disabled={
                              !editable ||
                              busy ||
                              !next ||
                              next.status !== task.status
                            }
                            onClick={() => void reorder(task, next!, false)}
                          >
                            <ArrowDown size={15} />
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {tasks.data && (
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
      {creating && project && (
        <CoreDialog title={t.newTask} t={t} onClose={() => setCreating(false)}>
          <form
            className="core-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const body = taskBody(e.currentTarget),
                f = new FormData(e.currentTarget);
              setBusy(true);
              setError("");
              try {
                const task = await api<Task>(base, {
                  ...body,
                  assigneeIds: f.getAll("assigneeIds"),
                });
                await client.invalidateQueries();
                setCreating(false);
                router.push(
                  `/workspaces/${wid}/projects/${project.id}/tasks/${task.id}`,
                );
              } catch (e) {
                setError(message(t, e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <TaskFields t={t} />
            {project.canManage && (
              <AssigneeFields t={t} members={project.members} />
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
  role,
  userId,
  t,
}: ManagementContext & { projectId: string; taskId: string }) {
  const client = useQueryClient();
  const router = useRouter();
  const { locale } = usePreferences();
  const base = `/workspaces/${wid}/projects/${projectId}/tasks/${taskId}`;
  const task = useQuery({
    queryKey: ["task", wid, projectId, taskId],
    queryFn: () => api<Task>(base),
  });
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
  const [statusDraft, setStatusDraft] = useState<{
    status: string;
    version: number;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    text: string;
    run: () => Promise<boolean>;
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
  async function run(path: string, body: unknown, method?: "PATCH" | "DELETE") {
    setBusy(true);
    setError("");
    setNotice(false);
    try {
      const result = await api<Task>(path, body, true, method);
      if (result.projectId && result.projectId !== projectId) {
        router.push(
          `/workspaces/${wid}/projects/${result.projectId}/tasks/${taskId}`,
        );
      }
      await client.invalidateQueries();
      setNotice(true);
      setEditing(null);
      setAssigning(null);
      setMoving(null);
      setStatusDraft(null);
      setConfirm(null);
      return true;
    } catch (e) {
      setError(message(t, e));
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
  const nextStatuses = (taskTransitions[item.status] ?? []).filter(
    (s) => item.canManage || (s !== "DONE" && item.status !== "DONE"),
  );
  return (
    <>
      <Link
        className="core-back"
        href={`/workspaces/${wid}/projects/${projectId}`}
      >
        ← {p.name}
      </Link>
      {error && (
        <p role="alert" className="core-alert">
          {error}
          <Button
            variant="ghost"
            onClick={() => {
              setStatusDraft(null);
              void task.refetch();
              void project.refetch();
            }}
          >
            {t.reload}
          </Button>
        </p>
      )}
      {notice && <p role="status">{t.success}</p>}
      <section className="task-detail-intro">
        <div className="core-list-meta">
          <span className="core-badge">{text(t, item.status)}</span>
          <span>{text(t, item.priority)}</span>
          {item.deletedAt && <span>{t.deleted}</span>}
          {item.overdue && <span className="task-overdue">{t.overdue}</span>}
          {item.project.archivedAt && <span>{t.archived}</span>}
        </div>
        <h2>{item.title}</h2>
        <p>{item.description || "—"}</p>
      </section>
      <dl className="task-facts">
        <div>
          <dt>{t.project}</dt>
          <dd>{p.name}</dd>
        </div>
        <div>
          <dt>{t.assignees}</dt>
          <dd>
            {item.assignees
              .map((a) => a.member.membership.user.name)
              .join(", ") || t.noAssignees}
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
        {item.completedAt && (
          <div>
            <dt>{t.completed}</dt>
            <dd>{displayDate(item.completedAt, locale)}</dd>
          </div>
        )}
      </dl>
      <div className="core-actions">
        {item.canEdit && (
          <Button
            onClick={() => {
              setError("");
              setEditing(item);
            }}
          >
            {t.edit}
          </Button>
        )}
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
              onClick={() =>
                setConfirm({
                  text: t.confirmDeleteTask,
                  run: () => run(base, { version: item.version }, "DELETE"),
                })
              }
            >
              {t.deleteTask}
            </Button>
          </>
        )}
        {item.canManage && item.deletedAt && (
          <Button
            disabled={busy}
            onClick={() =>
              setConfirm({
                text: t.confirmTaskRestore,
                run: () => run(base + "/restore", { version: item.version }),
              })
            }
          >
            {t.restore}
          </Button>
        )}
      </div>
      {item.canEdit && !!nextStatuses.length && (
        <section className="core-section">
          <h3>{t.changeStatus}</h3>
          <form
            className="core-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              if (statusDraft) void run(base + "/transition", statusDraft);
            }}
          >
            <select
              aria-label={t.status}
              value={statusDraft?.status ?? item.status}
              onChange={(e) =>
                setStatusDraft({
                  status: e.target.value,
                  version: item.version,
                })
              }
            >
              <option value={item.status}>{text(t, item.status)}</option>
              {nextStatuses.map((s) => (
                <option key={s} value={s}>
                  {text(t, s)}
                </option>
              ))}
            </select>
            <Button
              disabled={
                busy || !statusDraft || statusDraft.status === item.status
              }
            >
              {t.save}
            </Button>
          </form>
        </section>
      )}
      {editing && (
        <CoreDialog title={t.edit} t={t} onClose={() => setEditing(null)}>
          <form
            className="core-form"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                base,
                { ...taskBody(e.currentTarget), version: editing.version },
                "PATCH",
              );
            }}
          >
            <TaskFields task={editing} t={t} />
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{busy ? t.loading : t.save}</Button>
          </form>
        </CoreDialog>
      )}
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
              void run(base + "/assignees", {
                version: assigning.version,
                assigneeIds: f.getAll("assigneeIds"),
              });
            }}
          >
            <AssigneeFields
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
                void run(base + "/move", {
                  version: moving.version,
                  projectId: f.get("projectId"),
                  clearAssignees: f.has("clearAssignees"),
                });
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
        <CoreDialog title={t.confirm} t={t} onClose={() => setConfirm(null)}>
          <p>{confirm.text}</p>
          {error && <p role="alert">{error}</p>}
          <Button disabled={busy} onClick={() => void confirm.run()}>
            {t.confirm}
          </Button>
        </CoreDialog>
      )}
    </>
  );
}
