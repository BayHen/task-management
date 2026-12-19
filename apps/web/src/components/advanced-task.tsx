"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import {
  Task,
  TaskConfiguration,
  taskStatuses,
  taskTransitions,
  workflowName,
} from "@/lib/core-types";
import { Button } from "./ui/button";
import { CoreDialog, Field } from "./core-form";
import { newerTask, taskChanged } from "@/lib/edit-conflict";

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
}: {
  wid: string;
  projectId: string;
  task: Task;
  t: CoreText;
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
  const [workflow, setWorkflow] = useState<{
    id: string;
    version: number;
  } | null>(null);
  const writable = task.canEdit && !task.deletedAt;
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
      setWorkflow(null);
      setNotice(true);
      return true;
    } catch (e) {
      const fresh = version === null ? null : await newerTask(e, base, version);
      setError(fresh ? taskChanged(t, fresh) : message(t, e));
      await client.invalidateQueries();
      setWorkflow(null);
      return false;
    } finally {
      setBusy(false);
    }
  }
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
              {task.deadlineMode !== "ESTIMATED_DURATION" && (
                <p className="core-caption">
                  {t.estimatedMinutes}: {task.estimatedMinutes ?? "—"}
                </p>
              )}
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
    </div>
  );
}
