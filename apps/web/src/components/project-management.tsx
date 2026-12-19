"use client";
import { useHref } from "@/lib/route-path";
import { ProjectTaskSettings } from "./advanced-task";
import { ProjectHeader, ProjectNavigation } from "./project-navigation";
import { PriorityIndicator, StatusBadge } from "./ui/patterns";
import { useSearchParams } from "next/navigation";
import { FormEvent, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, ArrowUpRight, Flag, CalendarDays } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { usePreferences } from "@/lib/store";
import { CoreText, message } from "@/lib/core-dictionary";
import {
  Project,
  Milestone,
  WorkspaceMember,
  PageResult,
  priorities,
  projectStatuses,
  projectTransitions,
  dateInput,
  dateValue,
  displayDate,
} from "@/lib/core-types";
import { ManagementShell, ManagementContext } from "./management-shell";
import { Field, CoreDialog } from "./core-form";
import { Button } from "./ui/button";
import { ProjectTasks } from "./task-management";
function label(t: CoreText, value: string) {
  return t[value as keyof CoreText] ?? value;
}
function ProjectFields({
  project,
  members,
  t,
}: {
  project?: Project;
  members: WorkspaceMember[];
  t: CoreText;
}) {
  return (
    <>
      <Field
        name="name"
        label={t.name}
        value={project?.name}
        required
        maxLength={120}
      />
      <Field
        name="description"
        label={t.description}
        value={project?.description}
        type="textarea"
        maxLength={5000}
      />
      <div className="core-split">
        <Field name="priority" label={t.priority}>
          <select name="priority" defaultValue={project?.priority ?? "MEDIUM"}>
            {priorities.map((p) => (
              <option key={p} value={p}>
                {label(t, p)}
              </option>
            ))}
          </select>
        </Field>
        <Field name="visibility" label={t.visibility}>
          <select
            name="visibility"
            defaultValue={project?.visibility ?? "WORKSPACE"}
          >
            {["WORKSPACE", "PRIVATE"].map((p) => (
              <option key={p} value={p}>
                {label(t, p)}
              </option>
            ))}
          </select>
        </Field>
        <Field
          name="startAt"
          label={t.startAt}
          type="date"
          value={dateInput(project?.startAt)}
        />
        <Field
          name="dueAt"
          label={t.dueAt}
          type="date"
          value={dateInput(project?.dueAt)}
        />
      </div>
      {project ? (
        <Field name="status" label={t.status}>
          <select name="status" defaultValue={project.status}>
            {[
              project.status,
              ...(projectTransitions[project.status] ?? []),
            ].map((s) => (
              <option key={s} value={s}>
                {label(t, s)}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <Field name="ownerId" label={t.owner}>
          <select name="ownerId" required>
            <option value="">{t.selectMembers}</option>
            {members
              .filter((m) => m.role !== "VIEWER")
              .map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.user.name}
                </option>
              ))}
          </select>
        </Field>
      )}
    </>
  );
}
function projectBody(form: HTMLFormElement) {
  const f = new FormData(form);
  return {
    name: f.get("name"),
    description: f.get("description"),
    priority: f.get("priority"),
    visibility: f.get("visibility"),
    startAt: dateValue(f.get("startAt")),
    dueAt: dateValue(f.get("dueAt"), true),
    ...(f.has("ownerId")
      ? { ownerId: f.get("ownerId") }
      : { status: f.get("status") }),
  };
}
export function ProjectIndex({ workspaceId }: { workspaceId: string }) {
  return (
    <ManagementShell workspaceId={workspaceId} title="projects">
      {(ctx) => <ProjectList key={ctx.wid} {...ctx} />}
    </ManagementShell>
  );
}
function ProjectList({ wid, role, t }: ManagementContext) {
  const client = useQueryClient();
  const toHref = useHref();
  const { locale } = usePreferences();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canCreate = role === "OWNER" || role === "MANAGER";
  const params = new URLSearchParams({
    search,
    page: String(page),
    pageSize: "20",
    archived: String(archived),
    ...(status ? { status } : {}),
    ...(priority ? { priority } : {}),
  });
  const projects = useQuery({
    queryKey: ["projects", wid, params.toString()],
    queryFn: () =>
      api<PageResult<Project>>(`/workspaces/${wid}/projects?${params}`),
  });
  const members = useQuery({
    queryKey: ["members", wid],
    queryFn: () => api<WorkspaceMember[]>(`/workspaces/${wid}/members`),
    enabled: canCreate,
  });
  return (
    <>
      <div className="core-toolbar">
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
          {projectStatuses.map((s) => (
            <option key={s} value={s}>
              {label(t, s)}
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
            <option key={s} value={s}>
              {label(t, s)}
            </option>
          ))}
        </select>
        <label className="core-inline-check">
          <input
            type="checkbox"
            checked={archived}
            onChange={(e) => {
              setArchived(e.target.checked);
              setPage(1);
            }}
          />
          {t.archived}
        </label>
        {canCreate && (
          <Button
            onClick={() => {
              setError("");
              setOpen(true);
            }}
          >
            <Plus size={16} />
            {t.newProject}
          </Button>
        )}
      </div>
      {projects.isPending ? (
        <p role="status">{t.loading}</p>
      ) : projects.error ? (
        <div role="alert">
          {message(t, projects.error)}
          <Button onClick={() => void projects.refetch()}>{t.retry}</Button>
        </div>
      ) : !projects.data.items.length ? (
        <div className="core-empty">
          <Flag size={30} />
          <h2>{t.empty}</h2>
        </div>
      ) : (
        <div className="core-list">
          {projects.data.items.map((p) => (
            <Link
              href={toHref(`/workspaces/${wid}/projects/${p.id}`)}
              className="core-list-item"
              key={p.id}
            >
              <div>
                <div className="project-row-heading">
                  <span className="project-monogram">{p.name.slice(0, 1)}</span>
                  <h2>{p.name}</h2>
                </div>
                <p>{p.description}</p>
                <div className="core-list-meta">
                  <StatusBadge status={p.status}>
                    {label(t, p.status)}
                  </StatusBadge>
                  <PriorityIndicator
                    priority={p.priority}
                    label={label(t, p.priority)}
                  />
                  <span>
                    <CalendarDays size={14} />
                    {displayDate(p.dueAt, locale)}
                  </span>
                  <span>
                    {p.taskCount} {t.taskCount.toLowerCase()}
                  </span>
                </div>
              </div>
              <div className="project-row-progress">
                <strong>{p.progress}%</strong>
                <progress
                  className="core-progress"
                  value={p.progress}
                  max={100}
                  aria-label={t.progress}
                />
                <ArrowUpRight size={18} />
              </div>
            </Link>
          ))}
        </div>
      )}
      {projects.data && (
        <div className="core-pager">
          <Button
            variant="outline"
            disabled={page <= 1 || projects.isFetching}
            onClick={() => setPage((p) => p - 1)}
          >
            {t.previous}
          </Button>
          <span>
            {page} / {Math.max(1, Math.ceil(projects.data.total / 20))}
          </span>
          <Button
            variant="outline"
            disabled={page * 20 >= projects.data.total || projects.isFetching}
            onClick={() => setPage((p) => p + 1)}
          >
            {t.next}
          </Button>
        </div>
      )}
      {open && (
        <CoreDialog title={t.newProject} t={t} onClose={() => setOpen(false)}>
          {members.isPending ? (
            <p>{t.loading}</p>
          ) : members.error ? (
            <p role="alert">
              {message(t, members.error)}
              <Button onClick={() => void members.refetch()}>{t.retry}</Button>
            </p>
          ) : (
            <form
              className="core-form"
              onSubmit={async (e) => {
                e.preventDefault();
                const body = projectBody(e.currentTarget);
                setBusy(true);
                setError("");
                try {
                  await api(`/workspaces/${wid}/projects`, body);
                  await client.invalidateQueries({
                    queryKey: ["projects", wid],
                  });
                  setOpen(false);
                } catch (e) {
                  setError(message(t, e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <ProjectFields t={t} members={members.data ?? []} />
              {error && <p role="alert">{error}</p>}
              <Button disabled={busy}>{busy ? t.loading : t.create}</Button>
            </form>
          )}
        </CoreDialog>
      )}
    </>
  );
}
export function ProjectDetail({
  workspaceId,
  projectId,
}: {
  workspaceId: string;
  projectId: string;
}) {
  return (
    <ManagementShell workspaceId={workspaceId} title="projects">
      {(ctx) => (
        <ProjectContent
          key={ctx.wid + projectId}
          {...ctx}
          projectId={projectId}
        />
      )}
    </ManagementShell>
  );
}
function ProjectContent({
  userId,
  wid,
  projectId,
  role,
  t,
}: ManagementContext & { projectId: string }) {
  const client = useQueryClient();
  const view = useSearchParams().get("view") ?? "list";
  const { locale } = usePreferences();
  const toHref = useHref();
  const base = `/workspaces/${wid}/projects/${projectId}`;
  const project = useQuery({
    queryKey: ["project", wid, projectId],
    queryFn: () => api<Project>(base),
  });
  const workspaceMembers = useQuery({
    queryKey: ["members", wid],
    queryFn: () => api<WorkspaceMember[]>(`/workspaces/${wid}/members`),
  });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [milestone, setMilestone] = useState<Milestone | "new" | null>(null);
  const [memberForm, setMemberForm] = useState<{
    version: number;
    transfer: boolean;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    text: string;
    run: () => Promise<boolean>;
  } | null>(null);
  async function run(
    path: string,
    body: unknown,
    method?: "PATCH" | "DELETE",
    // Moves an open form to the current version; returns false when unchanged.
    adopt?: (current: Project) => boolean,
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, body, true, method);
      await client.invalidateQueries();
      setNotice(t.success);
      setEditing(null);
      setMilestone(null);
      setMemberForm(null);
      setConfirm(null);
      return true;
    } catch (e) {
      const current =
        e instanceof ApiError && e.status === 409
          ? (await project.refetch()).data
          : undefined;
      setError(
        current && adopt?.(current)
          ? `${t.itemChanged} ${t.draftKept}`
          : message(t, e),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (project.isPending) return <p role="status">{t.loading}</p>;
  if (project.error)
    return (
      <p role="alert">
        {message(t, project.error)}
        <Button onClick={() => void project.refetch()}>{t.retry}</Button>
      </p>
    );
  const p = project.data;
  const writable = p.canManage && !p.archivedAt;
  const members = workspaceMembers.data ?? [];
  async function saveMilestone(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const fields = {
      name: f.get("name"),
      description: f.get("description"),
      dueAt: dateValue(f.get("dueAt"), true),
      completed: f.has("completed"),
    };
    if (milestone && milestone !== "new")
      await run(
        base + `/milestones/${milestone.id}`,
        { ...fields, version: milestone.version },
        "PATCH",
        ({ milestones }) => {
          const version = milestones.find(
            (row) => row.id === milestone.id,
          )?.version;
          if (!version || version === milestone.version) return false;
          setMilestone({ ...milestone, version });
          return true;
        },
      );
    else await run(base + "/milestones", fields);
  }
  return (
    <div className="project-workspace" data-view={view}>
      <Link className="core-back" href={toHref(`/workspaces/${wid}/projects`)}>
        ← {t.allProjects}
      </Link>
      {error && (
        <p role="alert" className="core-alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <ProjectHeader
        project={p}
        actions={
          <div className="core-actions">
            {writable && (
              <Button
                variant="outline"
                onClick={() => {
                  setError("");
                  setEditing(p);
                }}
              >
                {t.edit}
              </Button>
            )}
            {p.canManage && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  setConfirm({
                    text: p.archivedAt ? t.confirmRestore : t.confirmArchive,
                    run: () =>
                      run(base + (p.archivedAt ? "/restore" : "/archive"), {
                        version: p.version,
                      }),
                  })
                }
              >
                {p.archivedAt ? t.restore : t.archive}
              </Button>
            )}
          </div>
        }
      />
      <div className="core-list-meta">
        <span>
          {t.startAt}: {displayDate(p.startAt, locale)}
        </span>
        <span>
          {t.dueAt}: {displayDate(p.dueAt, locale)}
        </span>
        <span>
          {t.owner}:{" "}
          {p.members.find((m) => m.userId === p.ownerId)?.membership.user
            .name ?? "—"}
        </span>
      </div>
      <ProjectNavigation
        wid={wid}
        projectId={projectId}
        canManage={p.canManage}
      />
      {view === "settings" && p.canManage && (
        <ProjectTaskSettings wid={wid} projectId={projectId} t={t} />
      )}
      <div
        className="project-task-panel"
        hidden={view === "summary" || view === "settings"}
      >
        <ProjectTasks wid={wid} role={role} userId={userId} t={t} project={p} />
      </div>
      <section
        className={`core-section project-summary-section ${view === "summary" || view === "settings" ? "" : "project-section-hidden"}`}
      >
        <div className="section-heading">
          <h2>{t.milestones}</h2>
          {writable && (
            <Button
              variant="outline"
              onClick={() => {
                setError("");
                setMilestone("new");
              }}
            >
              <Plus size={16} />
              {t.newMilestone}
            </Button>
          )}
        </div>
        {!p.milestones.length ? (
          <p>{t.empty}</p>
        ) : (
          p.milestones.map((m) => (
            <div className="member-row" key={m.id}>
              <div>
                <strong>{m.name}</strong>
                <small>{m.description}</small>
                <small>
                  {displayDate(m.dueAt, locale)}
                  {m.completedAt ? ` · ${t.completed}` : ""}
                </small>
              </div>
              {writable && (
                <>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setError("");
                      setMilestone(m);
                    }}
                  >
                    {t.edit}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      setConfirm({
                        text: t.confirmMilestoneRemove,
                        run: () =>
                          run(
                            base + `/milestones/${m.id}`,
                            { version: m.version },
                            "DELETE",
                          ),
                      })
                    }
                  >
                    {t.removeMilestone}
                  </Button>
                </>
              )}
            </div>
          ))
        )}
      </section>
      <section
        className={`core-section project-summary-section ${view === "summary" || view === "settings" ? "" : "project-section-hidden"}`}
      >
        <div className="section-heading">
          <h2>{t.members}</h2>
          {writable && (
            <Button
              variant="outline"
              onClick={() => {
                setError("");
                setMemberForm({ version: p.version, transfer: false });
              }}
            >
              {t.addMember}
            </Button>
          )}
        </div>
        {workspaceMembers.error && (
          <p role="alert">
            {message(t, workspaceMembers.error)}
            <Button onClick={() => void workspaceMembers.refetch()}>
              {t.retry}
            </Button>
          </p>
        )}
        {p.members.map((m) => (
          <div className="member-row" key={m.userId}>
            <div>
              <strong>{m.membership.user.name}</strong>
              {m.membership.user.email && (
                <small>{m.membership.user.email}</small>
              )}
            </div>
            <span className="core-badge">
              {m.userId === p.ownerId ? t.owner : label(t, m.membership.role)}
            </span>
            {writable && m.userId !== p.ownerId && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  setConfirm({
                    text: t.confirmProjectMemberRemove,
                    run: () =>
                      run(
                        base + `/members/${m.userId}`,
                        { version: p.version },
                        "DELETE",
                      ),
                  })
                }
              >
                {t.remove}
              </Button>
            )}
          </div>
        ))}
        {writable && (role === "OWNER" || role === "MANAGER") && (
          <Button
            variant="outline"
            onClick={() => {
              setError("");
              setMemberForm({ version: p.version, transfer: true });
            }}
          >
            {t.transfer}
          </Button>
        )}
      </section>
      {editing && (
        <CoreDialog title={t.edit} t={t} onClose={() => setEditing(null)}>
          <form
            className="core-form"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                base,
                { ...projectBody(e.currentTarget), version: editing.version },
                "PATCH",
                ({ version }) => {
                  setEditing({ ...editing, version });
                  return version !== editing.version;
                },
              );
            }}
          >
            <ProjectFields t={t} project={editing} members={members} />
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{busy ? t.loading : t.save}</Button>
          </form>
        </CoreDialog>
      )}
      {milestone && (
        <CoreDialog
          title={milestone === "new" ? t.newMilestone : t.edit}
          t={t}
          onClose={() => setMilestone(null)}
        >
          <form className="core-form" onSubmit={saveMilestone}>
            <Field
              name="name"
              label={t.name}
              value={milestone === "new" ? "" : milestone.name}
              required
              maxLength={120}
            />
            <Field
              name="description"
              label={t.description}
              value={milestone === "new" ? "" : milestone.description}
              type="textarea"
              maxLength={5000}
            />
            <Field
              name="dueAt"
              label={t.dueAt}
              type="date"
              value={dateInput(milestone === "new" ? null : milestone.dueAt)}
            />
            <label className="core-inline-check">
              <input
                name="completed"
                type="checkbox"
                defaultChecked={milestone !== "new" && !!milestone.completedAt}
              />
              {t.completed}
            </label>
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{busy ? t.loading : t.save}</Button>
          </form>
        </CoreDialog>
      )}
      {memberForm && (
        <CoreDialog
          title={memberForm.transfer ? t.transfer : t.addMember}
          t={t}
          onClose={() => setMemberForm(null)}
        >
          {workspaceMembers.isPending ? (
            <p>{t.loading}</p>
          ) : workspaceMembers.error ? (
            <p>{t.error}</p>
          ) : (
            <form
              className="core-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(
                  base +
                    (memberForm.transfer ? "/transfer-ownership" : "/members"),
                  { userId: f.get("userId"), version: memberForm.version },
                  undefined,
                  ({ version }) => {
                    setMemberForm({ ...memberForm, version });
                    return version !== memberForm.version;
                  },
                );
              }}
            >
              {memberForm.transfer && <p>{t.confirmProjectTransfer}</p>}
              <Field
                label={memberForm.transfer ? t.owner : t.members}
                name="userId"
              >
                <select required name="userId">
                  <option value="">{t.selectMembers}</option>
                  {members
                    .filter((m) =>
                      memberForm.transfer
                        ? m.role !== "VIEWER" && m.userId !== p.ownerId
                        : !p.members.some((pm) => pm.userId === m.userId),
                    )
                    .map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.user.name}
                      </option>
                    ))}
                </select>
              </Field>
              {error && <p role="alert">{error}</p>}
              <Button disabled={busy}>{busy ? t.loading : t.confirm}</Button>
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
    </div>
  );
}
