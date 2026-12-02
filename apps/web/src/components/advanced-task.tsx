"use client";
import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import {
  PageResult,
  Task,
  TaskSummary,
  TaskConfiguration,
  taskStatuses,
  taskTransitions,
  workflowName,
} from "@/lib/core-types";
import { Button } from "./ui/button";
import { CoreDialog, Field } from "./core-form";

function name(t: CoreText, key: string) {
  return t[key as keyof CoreText] ?? key;
}

export function ProjectTaskSettings({
  wid,
  projectId,
  t,
}: {
  wid: string;
  projectId: string;
  t: CoreText;
}) {
  const client = useQueryClient(),
    base = `/workspaces/${wid}/projects/${projectId}/task-configuration`;
  const config = useQuery({
    queryKey: ["task-configuration", wid, projectId],
    queryFn: () => api<TaskConfiguration>(base),
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(false);
  const [editing, setEditing] = useState<{
    kind: "labels" | "statuses";
    id: string;
    version: number;
    name: string;
    color: string;
    position?: number;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    path: string;
    version: number;
    text: string;
  } | null>(null);
  async function run(path: string, body: unknown, method?: "PATCH" | "DELETE") {
    setBusy(true);
    setError("");
    setNotice(false);
    try {
      await api(base + path, body, true, method);
      await client.invalidateQueries();
      setEditing(null);
      setConfirm(null);
      setNotice(true);
      return true;
    } catch (e) {
      setError(message(t, e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      id="task-configuration"
      className="core-section task-configuration"
    >
      <summary>{t.manageTaskFields}</summary>
      {config.isPending ? (
        <p role="status">{t.loading}</p>
      ) : config.error ? (
        <p role="alert">
          {message(t, config.error)}{" "}
          <Button onClick={() => void config.refetch()}>{t.retry}</Button>
        </p>
      ) : (
        <>
          {error && (
            <p role="alert" className="core-alert">
              {error}
            </p>
          )}
          {notice && <p role="status">{t.changesSaved}</p>}
          <div className="task-detail-grid">
            <section>
              <h3>{t.labels}</h3>
              <ul className="task-plain-list">
                {config.data.labels.map((label) => (
                  <li key={label.id}>
                    <span className="task-label">
                      <i style={{ backgroundColor: label.color }} />
                      {label.name}
                    </span>
                    {config.data.canManage && (
                      <div className="core-actions">
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            setError("");
                            setEditing({ ...label, kind: "labels" });
                          }}
                        >
                          {t.edit}
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            setError("");
                            setConfirm({
                              path: `/labels/${label.id}`,
                              version: label.version,
                              text: t.confirmLabelDelete,
                            });
                          }}
                        >
                          {t.removeEntry}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {!config.data.labels.length && (
                <p className="core-caption">{t.empty}</p>
              )}
              {config.data.canManage && (
                <form
                  className="core-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget,
                      f = new FormData(form);
                    void run("/labels", {
                      name: f.get("name"),
                      color: f.get("color"),
                    }).then((ok) => {
                      if (ok) form.reset();
                    });
                  }}
                >
                  <Field name="name" label={t.name} required maxLength={120} />
                  <Field
                    name="color"
                    label={t.color}
                    type="color"
                    value="#d35436"
                  />
                  <Button disabled={busy || config.data.labels.length >= 100}>
                    {t.createLabel}
                  </Button>
                </form>
              )}
            </section>
            <section>
              <h3>{t.workflowStatuses}</h3>
              <ul className="task-plain-list">
                {config.data.statuses.map((status) => (
                  <li key={status.id}>
                    <span>
                      <span className="task-label">
                        <i style={{ backgroundColor: status.color }} />
                        {workflowName(status, t)}
                      </span>
                      <small className="core-caption">
                        {name(t, status.category)}
                        {status.isDefault ? ` · ${t.defaultStatus}` : ""}
                      </small>
                    </span>
                    {config.data.canManage && (
                      <div className="core-actions">
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            setError("");
                            setEditing({ ...status, kind: "statuses" });
                          }}
                        >
                          {t.edit}
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={busy || status.isDefault}
                          onClick={() => {
                            setError("");
                            setConfirm({
                              path: `/statuses/${status.id}`,
                              version: status.version,
                              text: t.confirmStatusDelete,
                            });
                          }}
                        >
                          {t.removeEntry}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {config.data.canManage && (
                <form
                  className="core-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget,
                      f = new FormData(form);
                    void run("/statuses", {
                      name: f.get("name"),
                      color: f.get("color"),
                      category: f.get("category"),
                    }).then((ok) => {
                      if (ok) form.reset();
                    });
                  }}
                >
                  <Field
                    name="name"
                    label={t.statusName}
                    required
                    maxLength={120}
                  />
                  <div className="core-split">
                    <Field
                      name="color"
                      label={t.color}
                      type="color"
                      value="#2563eb"
                    />
                    <Field name="category" label={t.canonicalStatus}>
                      <select name="category" defaultValue="IN_PROGRESS">
                        {taskStatuses.map((status) => (
                          <option key={status} value={status}>
                            {name(t, status)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Button disabled={busy || config.data.statuses.length >= 50}>
                    {t.createStatus}
                  </Button>
                </form>
              )}
            </section>
          </div>
        </>
      )}
      {editing && (
        <CoreDialog title={t.edit} t={t} onClose={() => setEditing(null)}>
          <form
            className="core-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void run(
                `/${editing.kind}/${editing.id}`,
                {
                  version: editing.version,
                  name: f.get("name"),
                  color: f.get("color"),
                  ...(editing.kind === "statuses"
                    ? { position: Number(f.get("position")) }
                    : {}),
                },
                "PATCH",
              );
            }}
          >
            <Field
              name="name"
              label={t.name}
              value={editing.name}
              required
              maxLength={120}
            />
            <Field
              name="color"
              label={t.color}
              type="color"
              value={editing.color}
            />
            {editing.kind === "statuses" && (
              <Field name="position" label={t.order}>
                <input
                  name="position"
                  type="number"
                  defaultValue={editing.position}
                  min={0}
                  max={1000000}
                  step={1}
                  required
                />
              </Field>
            )}
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{t.save}</Button>
          </form>
        </CoreDialog>
      )}
      {confirm && (
        <CoreDialog title={t.confirm} t={t} onClose={() => setConfirm(null)}>
          <p>{confirm.text}</p>
          {error && <p role="alert">{error}</p>}
          <Button
            disabled={busy}
            onClick={() =>
              void run(confirm.path, { version: confirm.version }, "DELETE")
            }
          >
            {t.confirm}
          </Button>
        </CoreDialog>
      )}
    </details>
  );
}

export function AdvancedTaskDetails({
  wid,
  projectId,
  task,
  t,
  canCreate,
}: {
  wid: string;
  projectId: string;
  task: Task;
  t: CoreText;
  canCreate: boolean;
}) {
  const client = useQueryClient(),
    tasks = `/workspaces/${wid}/projects/${projectId}/tasks`,
    base = tasks + "/" + task.id;
  const config = useQuery({
    queryKey: ["task-configuration", wid, projectId],
    queryFn: () =>
      api<TaskConfiguration>(
        `/workspaces/${wid}/projects/${projectId}/task-configuration`,
      ),
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(false);
  const [search, setSearch] = useState(""),
    [candidatePage, setCandidatePage] = useState(1),
    [childPage, setChildPage] = useState(1);
  const [workflow, setWorkflow] = useState<{
    id: string;
    version: number;
  } | null>(null);
  const [editing, setEditing] = useState<{
    path: string;
    value: string;
    kind: "name" | "text";
    version: number;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    path: string;
    body: Record<string, unknown>;
    version: number;
    text: string;
  } | null>(null);
  const manage = task.canManage && !task.deletedAt,
    writable = task.canEdit && !task.deletedAt;
  const candidates = useQuery({
    queryKey: ["tasks", wid, projectId, "candidates", search, candidatePage],
    queryFn: () =>
      api<PageResult<TaskSummary>>(
        tasks +
          "?" +
          new URLSearchParams({
            search,
            page: String(candidatePage),
            pageSize: "20",
            sort: "title",
          }),
      ),
    enabled: manage,
  });
  const children = useQuery({
    queryKey: ["tasks", wid, projectId, "children", task.id, childPage],
    queryFn: () =>
      api<PageResult<TaskSummary>>(
        tasks +
          "?" +
          new URLSearchParams({
            parentId: task.id,
            page: String(childPage),
            pageSize: "20",
          }),
      ),
  });
  async function run(
    path: string,
    body: Record<string, unknown>,
    method?: "PATCH" | "DELETE",
    version: number | null = task.version,
  ) {
    setBusy(true);
    setError("");
    setNotice(false);
    try {
      await api(
        path,
        { ...(version === null ? {} : { version }), ...body },
        true,
        method,
      );
      await client.invalidateQueries();
      setEditing(null);
      setConfirm(null);
      setWorkflow(null);
      setNotice(true);
      return true;
    } catch (e) {
      setError(message(t, e));
      await client.invalidateQueries();
      setWorkflow(null);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const choices =
    candidates.data?.items.filter((candidate) => candidate.id !== task.id) ??
    [];
  const statusChoices =
    config.data?.statuses.filter(
      (s) =>
        (s.category === task.status ||
          (taskTransitions[task.status] ?? []).includes(s.category)) &&
        (task.canManage || (s.category !== "DONE" && task.status !== "DONE")),
    ) ?? [];
  return (
    <div className="advanced-task-details">
      {error && (
        <p role="alert" className="core-alert">
          {error}{" "}
          <Button
            variant="ghost"
            onClick={() => void client.invalidateQueries()}
          >
            {t.reload}
          </Button>
        </p>
      )}
      {notice && <p role="status">{t.changesSaved}</p>}
      {config.isPending ? (
        <p role="status">{t.loading}</p>
      ) : config.error ? (
        <p role="alert">
          {message(t, config.error)}{" "}
          <Button onClick={() => void config.refetch()}>{t.retry}</Button>
        </p>
      ) : (
        <>
          <div className="task-detail-grid">
            <section className="core-section">
              <div className="section-heading">
                <h3>{t.workflowStatus}</h3>
                <span className="task-label">
                  <i style={{ backgroundColor: task.workflowStatus.color }} />
                  {workflowName(task.workflowStatus, t)}
                </span>
              </div>
              {task.blockedBy.length > 0 && (
                <p role="status" className="core-caption">
                  {t.blockedByTasks}
                </p>
              )}
              {writable && statusChoices.length > 1 && (
                <form
                  className="core-toolbar"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (workflow) {
                      const status = config.data.statuses.find(
                        (s) => s.id === workflow.id,
                      );
                      if (status)
                        void run(
                          base + "/transition",
                          {
                            status: status.category,
                            workflowStatusId: status.id,
                          },
                          undefined,
                          workflow.version,
                        );
                    }
                  }}
                >
                  <select
                    aria-label={t.workflowStatus}
                    value={workflow?.id ?? task.workflowStatusId}
                    onChange={(e) =>
                      setWorkflow({ id: e.target.value, version: task.version })
                    }
                  >
                    {statusChoices.map((status) => (
                      <option key={status.id} value={status.id}>
                        {workflowName(status, t)}
                      </option>
                    ))}
                  </select>
                  <Button
                    disabled={
                      busy || !workflow || workflow.id === task.workflowStatusId
                    }
                  >
                    {t.save}
                  </Button>
                </form>
              )}
              <p className="core-caption">
                {t.estimatedMinutes}: {task.estimatedMinutes ?? "—"}
              </p>
            </section>
            <section className="core-section">
              <h3>{t.labels}</h3>
              {config.data.labels.length ? (
                <fieldset className="core-checks" disabled={!writable || busy}>
                  <legend className="sr-only">{t.labels}</legend>
                  {config.data.labels.map((label) => {
                    const checked = task.labels.some(
                      (x) => x.labelId === label.id,
                    );
                    return (
                      <label key={label.id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && task.labels.length >= 50}
                          onChange={(e) =>
                            void run(base + "/labels", {
                              labelIds: e.target.checked
                                ? [
                                    ...task.labels.map((x) => x.labelId),
                                    label.id,
                                  ]
                                : task.labels
                                    .map((x) => x.labelId)
                                    .filter((id) => id !== label.id),
                            })
                          }
                        />
                        <span className="task-label">
                          <i style={{ backgroundColor: label.color }} />
                          {label.name}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              ) : (
                <p className="core-caption">{t.empty}</p>
              )}
            </section>
          </div>
        </>
      )}
      <section className="core-section">
        <div className="section-heading">
          <h3>{t.subtasks}</h3>
          {task.subtaskTotal > 0 && (
            <span className="core-caption">
              {task.subtaskCompleted} / {task.subtaskTotal}
            </span>
          )}
        </div>
        <p>
          {t.parentTask}:{" "}
          {task.parent ? (
            <Link
              className="task-inline-link"
              href={`/workspaces/${wid}/projects/${projectId}/tasks/${task.parent.id}`}
            >
              {task.parent.title}
            </Link>
          ) : (
            t.noParent
          )}
        </p>
        {task.subtaskTotal > 0 && (
          <progress
            className="core-progress"
            aria-label={t.subtaskProgress}
            max={100}
            value={task.subtaskProgress}
          />
        )}
        {children.isPending ? (
          <p role="status">{t.loading}</p>
        ) : children.error ? (
          <p role="alert">
            {message(t, children.error)}{" "}
            <Button onClick={() => void children.refetch()}>{t.retry}</Button>
          </p>
        ) : (
          <>
            <ul className="task-plain-list">
              {children.data.items.map((child) => (
                <li key={child.id}>
                  <Link
                    className="task-inline-link"
                    href={`/workspaces/${wid}/projects/${projectId}/tasks/${child.id}`}
                  >
                    {child.title}
                  </Link>
                  <span className="core-badge">
                    {workflowName(child.workflowStatus, t)}
                  </span>
                </li>
              ))}
            </ul>
            {!children.data.items.length && (
              <p className="core-caption">{t.empty}</p>
            )}
            {(children.data.total > 20 || childPage > 1) && (
              <div className="core-pager">
                <Button
                  variant="outline"
                  disabled={childPage === 1 || children.isFetching}
                  onClick={() => setChildPage((p) => p - 1)}
                >
                  {t.previous}
                </Button>
                <span>
                  {childPage} / {Math.ceil(children.data.total / 20)}
                </span>
                <Button
                  variant="outline"
                  disabled={
                    childPage * 20 >= children.data.total || children.isFetching
                  }
                  onClick={() => setChildPage((p) => p + 1)}
                >
                  {t.next}
                </Button>
              </div>
            )}
          </>
        )}
        {canCreate && (
          <form
            className="core-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                f = new FormData(form);
              void run(
                tasks,
                { title: f.get("title"), parentId: task.id },
                undefined,
                null,
              ).then((ok) => {
                if (ok) form.reset();
              });
            }}
          >
            <Field name="title" label={t.title} required maxLength={120} />
            <Button disabled={busy}>
              <Plus size={16} />
              {t.addSubtask}
            </Button>
          </form>
        )}
      </section>
      <section className="core-section">
        <div className="section-heading">
          <h3>{t.checklists}</h3>
          {task.checklistTotal > 0 && (
            <span className="core-caption">
              {task.checklistCompleted} / {task.checklistTotal}
            </span>
          )}
        </div>
        <p className="core-caption">{t.checklistLimit}</p>
        {task.checklistTotal > 0 && (
          <progress
            className="core-progress"
            aria-label={t.checklistProgress}
            max={100}
            value={task.checklistProgress}
          />
        )}
        {task.checklists.map((checklist, index) => (
          <div className="task-checklist" key={checklist.id}>
            <div className="section-heading">
              <h4>{checklist.name}</h4>
              {writable && (
                <div className="core-actions">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t.up}: ${checklist.name}`}
                    disabled={busy || index === 0}
                    onClick={() =>
                      void run(base + `/checklists/${checklist.id}/reorder`, {
                        beforeId: task.checklists[index - 1]!.id,
                      })
                    }
                  >
                    <ArrowUp size={16} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t.down}: ${checklist.name}`}
                    disabled={busy || index === task.checklists.length - 1}
                    onClick={() =>
                      void run(base + `/checklists/${checklist.id}/reorder`, {
                        afterId: task.checklists[index + 1]!.id,
                      })
                    }
                  >
                    <ArrowDown size={16} />
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`${t.edit}: ${checklist.name}`}
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setEditing({
                        path: base + `/checklists/${checklist.id}`,
                        value: checklist.name,
                        kind: "name",
                        version: task.version,
                      });
                    }}
                  >
                    {t.edit}
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`${t.removeEntry}: ${checklist.name}`}
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setConfirm({
                        path: base + `/checklists/${checklist.id}`,
                        body: {},
                        version: task.version,
                        text: t.confirmChecklistDelete,
                      });
                    }}
                  >
                    {t.removeEntry}
                  </Button>
                </div>
              )}
            </div>
            <ul className="task-checklist-items">
              {checklist.items.map((item, i) => (
                <li key={item.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!item.completedAt}
                      disabled={!writable || busy}
                      onChange={(e) =>
                        void run(
                          base + `/checklists/${checklist.id}/items/${item.id}`,
                          { completed: e.target.checked },
                          "PATCH",
                        )
                      }
                    />
                    <span className={item.completedAt ? "task-checked" : ""}>
                      {item.text}
                    </span>
                  </label>
                  {writable && (
                    <div className="core-actions">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${t.up}: ${item.text}`}
                        disabled={busy || i === 0}
                        onClick={() =>
                          void run(
                            base +
                              `/checklists/${checklist.id}/items/${item.id}/reorder`,
                            { beforeId: checklist.items[i - 1]!.id },
                          )
                        }
                      >
                        <ArrowUp size={15} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${t.down}: ${item.text}`}
                        disabled={busy || i === checklist.items.length - 1}
                        onClick={() =>
                          void run(
                            base +
                              `/checklists/${checklist.id}/items/${item.id}/reorder`,
                            { afterId: checklist.items[i + 1]!.id },
                          )
                        }
                      >
                        <ArrowDown size={15} />
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={`${t.edit}: ${item.text}`}
                        disabled={busy}
                        onClick={() => {
                          setError("");
                          setEditing({
                            path:
                              base +
                              `/checklists/${checklist.id}/items/${item.id}`,
                            value: item.text,
                            kind: "text",
                            version: task.version,
                          });
                        }}
                      >
                        {t.edit}
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={`${t.removeEntry}: ${item.text}`}
                        disabled={busy}
                        onClick={() => {
                          setError("");
                          setConfirm({
                            path:
                              base +
                              `/checklists/${checklist.id}/items/${item.id}`,
                            body: {},
                            version: task.version,
                            text: t.confirmItemDelete,
                          });
                        }}
                      >
                        {t.removeEntry}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {writable && (
              <form
                className="core-toolbar"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget,
                    f = new FormData(form);
                  void run(base + `/checklists/${checklist.id}/items`, {
                    text: f.get("text"),
                  }).then((ok) => {
                    if (ok) form.reset();
                  });
                }}
              >
                <Field
                  name="text"
                  label={t.itemText}
                  required
                  maxLength={500}
                />
                <Button disabled={busy || task.checklistTotal >= 100}>
                  {t.addItem}
                </Button>
              </form>
            )}
          </div>
        ))}
        {writable && (
          <form
            className="core-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                f = new FormData(form);
              void run(base + "/checklists", { name: f.get("name") }).then(
                (ok) => {
                  if (ok) form.reset();
                },
              );
            }}
          >
            <Field
              name="name"
              label={t.checklistName}
              required
              maxLength={120}
            />
            <Button disabled={busy || task.checklists.length >= 10}>
              {t.addChecklist}
            </Button>
          </form>
        )}
      </section>
      <section className="core-section">
        <h3>{t.dependencies}</h3>
        <p className="core-caption">{t.relationshipHelp}</p>
        <div className="task-detail-grid">
          <div>
            <h4>{t.predecessors}</h4>
            <ul className="task-plain-list">
              {task.predecessors.map((edge) => (
                <li key={edge.predecessorId}>
                  <Link
                    className="task-inline-link"
                    href={`/workspaces/${wid}/projects/${projectId}/tasks/${edge.predecessor.id}`}
                  >
                    {edge.predecessor.title}
                  </Link>
                  <span className="core-badge">
                    {name(t, edge.predecessor.status)}
                  </span>
                  {manage && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setError("");
                        setConfirm({
                          path: base + "/dependencies",
                          body: { predecessorId: edge.predecessorId },
                          version: task.version,
                          text: t.confirmDetach,
                        });
                      }}
                    >
                      {t.removeEntry}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {!task.predecessors.length && (
              <p className="core-caption">{t.empty}</p>
            )}
          </div>
          <div>
            <h4>{t.successors}</h4>
            <ul className="task-plain-list">
              {task.successors.map((edge) => (
                <li key={edge.successorId}>
                  <Link
                    className="task-inline-link"
                    href={`/workspaces/${wid}/projects/${projectId}/tasks/${edge.successor.id}`}
                  >
                    {edge.successor.title}
                  </Link>
                  <span className="core-badge">
                    {name(t, edge.successor.status)}
                  </span>
                </li>
              ))}
            </ul>
            {!task.successors.length && (
              <p className="core-caption">{t.empty}</p>
            )}
          </div>
        </div>
      </section>
      {manage && (
        <details className="core-section task-relation-editor">
          <summary>{t.editRelationships}</summary>
          <p className="core-caption">{t.hierarchyHelp}</p>
          <Field name="relationSearch" label={t.taskSearch}>
            <input
              name="relationSearch"
              type="search"
              maxLength={120}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCandidatePage(1);
              }}
            />
          </Field>
          {candidates.isPending ? (
            <p role="status">{t.loading}</p>
          ) : candidates.error ? (
            <p role="alert">
              {message(t, candidates.error)}{" "}
              <Button onClick={() => void candidates.refetch()}>
                {t.retry}
              </Button>
            </p>
          ) : (
            <>
              <div className="task-detail-grid">
                <form
                  className="core-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void run(base + "/parent", {
                      parentId: f.get("parentId") || null,
                    });
                  }}
                >
                  <Field name="parentId" label={t.parentTask}>
                    <select
                      name="parentId"
                      defaultValue={task.parentId ?? ""}
                      key={task.version}
                    >
                      <option value="">{t.noParent}</option>
                      {task.parent &&
                        !choices.some((c) => c.id === task.parentId) && (
                          <option value={task.parent.id}>
                            {task.parent.title}
                          </option>
                        )}
                      {choices.map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.title}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Button disabled={busy}>{t.save}</Button>
                </form>
                <form
                  className="core-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void run(base + "/dependencies", {
                      predecessorId: f.get("predecessorId"),
                    });
                  }}
                >
                  <Field name="predecessorId" label={t.predecessors}>
                    <select name="predecessorId" required defaultValue="">
                      <option value="">{t.chooseTask}</option>
                      {choices
                        .filter(
                          (c) =>
                            !task.predecessors.some(
                              (p) => p.predecessorId === c.id,
                            ),
                        )
                        .map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.title}
                          </option>
                        ))}
                    </select>
                  </Field>
                  <Button disabled={busy}>{t.addDependency}</Button>
                </form>
              </div>
              <div className="core-pager">
                <Button
                  variant="outline"
                  disabled={candidatePage === 1 || candidates.isFetching}
                  onClick={() => setCandidatePage((p) => p - 1)}
                >
                  {t.previous}
                </Button>
                <span>
                  {candidatePage} /{" "}
                  {Math.max(1, Math.ceil(candidates.data.total / 20))}
                </span>
                <Button
                  variant="outline"
                  disabled={
                    candidatePage * 20 >= candidates.data.total ||
                    candidates.isFetching
                  }
                  onClick={() => setCandidatePage((p) => p + 1)}
                >
                  {t.next}
                </Button>
              </div>
            </>
          )}
        </details>
      )}
      {editing && (
        <CoreDialog title={t.edit} t={t} onClose={() => setEditing(null)}>
          <form
            className="core-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void run(
                editing.path,
                { [editing.kind]: f.get("value") },
                "PATCH",
                editing.version,
              );
            }}
          >
            <Field
              name="value"
              label={editing.kind === "name" ? t.checklistName : t.itemText}
              value={editing.value}
              required
              maxLength={editing.kind === "name" ? 120 : 500}
            />
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{t.save}</Button>
          </form>
        </CoreDialog>
      )}
      {confirm && (
        <CoreDialog title={t.confirm} t={t} onClose={() => setConfirm(null)}>
          <p>{confirm.text}</p>
          {error && <p role="alert">{error}</p>}
          <Button
            disabled={busy}
            onClick={() =>
              void run(confirm.path, confirm.body, "DELETE", confirm.version)
            }
          >
            {t.confirm}
          </Button>
        </CoreDialog>
      )}
    </div>
  );
}
