"use client";
import { useCanonicalPath, useHref } from "@/lib/route-path";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { DragDropProvider, useDraggable, useDroppable } from "@dnd-kit/react";
import {
  ChevronRight,
  Folder,
  GripVertical,
  MoreHorizontal,
  Star,
} from "lucide-react";
import { api } from "@/lib/api";
import { PageResult, Project, WorkspaceMember } from "@/lib/core-types";
import { coreDictionary, message } from "@/lib/core-dictionary";
import { enterpriseText } from "@/lib/enterprise-text";
import { usePreferences } from "@/lib/store";
import {
  defaultProjectNavigation,
  reorderProjects,
  useProjectNavigation,
} from "@/lib/project-navigation-store";
import { CoreDialog, Field } from "./core-form";
import { Button } from "./ui/button";
import { forgetRecentProject } from "./recent-items";

function ProjectRow({
  project,
  starred,
  active,
  wid,
  onMenu,
  onNavigate,
  dragLabel,
  menuLabel,
}: {
  project: Project;
  starred: boolean;
  active: boolean;
  wid: string;
  onMenu: () => void;
  onNavigate: () => void;
  dragLabel: string;
  menuLabel: string;
}) {
  const toHref = useHref();
  const { ref, handleRef, isDragging } = useDraggable({ id: project.id });
  const { ref: dropRef, isDropTarget } = useDroppable({
    id: `project:${project.id}`,
    disabled: isDragging,
  });
  return (
    <li ref={dropRef} data-over={isDropTarget}>
      <div ref={ref} className="sidebar-project-row" data-dragging={isDragging}>
        <button
          type="button"
          ref={handleRef}
          className="sidebar-project-drag"
          aria-label={`${dragLabel}: ${project.name}`}
        >
          <GripVertical size={13} />
        </button>
        <Link
          href={toHref(`/workspaces/${wid}/projects/${project.id}`)}
          aria-label={project.name}
          title={project.name}
          aria-current={active ? "page" : undefined}
          onClick={onNavigate}
        >
          <span className="project-monogram">{project.name[0]}</span>
          <span className="nav-label">{project.name}</span>
          {starred && (
            <Star size={12} className="sidebar-project-star" aria-hidden />
          )}
        </Link>
        <button
          type="button"
          className="sidebar-project-menu"
          aria-label={`${menuLabel}: ${project.name}`}
          onClick={onMenu}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
    </li>
  );
}

export function SidebarProjects({
  wid,
  userId,
  collapsed,
  onNavigate,
}: {
  wid: string;
  userId: string;
  collapsed: boolean;
  onNavigate: () => void;
}) {
  const { locale } = usePreferences();
  const t = coreDictionary[locale];
  const ui = enterpriseText[locale];
  const pathname = useCanonicalPath();
  const toHref = useHref();
  const router = useRouter();
  const client = useQueryClient();
  const { groups, update } = useProjectNavigation();
  const key = `${userId}:${wid}`;
  const prefs = groups[key] ?? defaultProjectNavigation;
  useEffect(() => {
    void useProjectNavigation.persist?.rehydrate();
  }, []);
  const projects = useInfiniteQuery({
    queryKey: ["project-shortcuts", wid],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<PageResult<Project>>(
        `/workspaces/${wid}/projects?pageSize=20&page=${pageParam}`,
      ),
    getNextPageParam: (page) =>
      page.page * page.pageSize < page.total ? page.page + 1 : undefined,
    staleTime: 60000,
  });
  const loaded = projects.data?.pages.flatMap((page) => page.items) ?? [];
  const visible = loaded.filter(
    (project) => !prefs.hidden.includes(project.id),
  );
  const order = [
    ...prefs.order.filter((id) => visible.some((project) => project.id === id)),
    ...visible
      .map((project) => project.id)
      .filter((id) => !prefs.order.includes(id)),
  ];
  const sorted = [...visible].sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
  );
  const [selected, setSelected] = useState<Project | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const detail = useQuery({
    queryKey: ["project", wid, selected?.id],
    queryFn: () => api<Project>(`/workspaces/${wid}/projects/${selected!.id}`),
    enabled: !!selected,
  });
  const members = useQuery({
    queryKey: ["members", wid],
    queryFn: () => api<WorkspaceMember[]>(`/workspaces/${wid}/members`),
    enabled: adding,
  });
  const canManage = detail.data?.canManage && !detail.data.archivedAt;
  const canDelete = detail.data?.canDelete === true;
  // Workspace invitations need a workspace OWNER/MANAGER; the API enforces it too.
  const [inviteLink, setInviteLink] = useState("");
  const [inviteNotice, setInviteNotice] = useState("");
  // Bumped on close and each submit so late invite responses are dropped.
  const inviteRequest = useRef(0);
  function closeMenu() {
    setSelected(null);
    setAdding(false);
    inviteRequest.current++;
    setBusy(false);
    setInviteLink("");
    setInviteNotice("");
    setDeleting(false);
    setConfirmation("");
    setError("");
  }
  function move(source: string, target: string) {
    if (prefs.starred.includes(source) !== prefs.starred.includes(target))
      return;
    const next = reorderProjects(order, source, target);
    update(key, {
      order: [...next, ...prefs.order.filter((id) => !next.includes(id))].slice(
        0,
        500,
      ),
    });
  }
  const peers = sorted.filter(
    (project) =>
      prefs.starred.includes(project.id) ===
      prefs.starred.includes(selected?.id ?? ""),
  );
  const selectedIndex = peers.findIndex(
    (project) => project.id === selected?.id,
  );
  const base = `/workspaces/${wid}/projects`;
  if (collapsed)
    return (
      <Link href={toHref(base)} title={t.projects} onClick={onNavigate}>
        <Folder size={18} />
        <span className="nav-label">{t.projects}</span>
      </Link>
    );
  return (
    <div
      className="sidebar-projects"
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="sidebar-project-heading"
        aria-expanded={!prefs.collapsed}
        onClick={() => update(key, { collapsed: !prefs.collapsed })}
      >
        <ChevronRight
          size={14}
          className={prefs.collapsed ? "" : "is-expanded"}
        />
        <Folder size={18} />
        <span>{t.projects}</span>
      </button>
      {!prefs.collapsed && (
        <>
          <DragDropProvider
            onDragEnd={(event) => {
              const { source, target } = event.operation;
              if (
                !event.canceled &&
                typeof source?.id === "string" &&
                typeof target?.id === "string"
              )
                move(source.id, target.id.replace(/^project:/, ""));
            }}
          >
            {[true, false].map((starred) => {
              const group = sorted.filter(
                (project) => prefs.starred.includes(project.id) === starred,
              );
              return (
                !!group.length && (
                  <section
                    key={String(starred)}
                    aria-label={starred ? ui.starred : t.projects}
                  >
                    {starred && (
                      <span className="nav-section-label">{ui.starred}</span>
                    )}
                    <ul>
                      {group.map((project) => (
                        <ProjectRow
                          key={project.id}
                          project={project}
                          wid={wid}
                          starred={starred}
                          active={pathname.includes(`/projects/${project.id}`)}
                          dragLabel={ui.dragProject}
                          menuLabel={ui.projectMenu}
                          onNavigate={onNavigate}
                          onMenu={() => {
                            setSelected(project);
                            setError("");
                          }}
                        />
                      ))}
                    </ul>
                  </section>
                )
              );
            })}
          </DragDropProvider>
          {projects.isPending && <p role="status">{t.loading}</p>}
          {projects.error && (
            <p role="alert">
              {message(t, projects.error)}
              <Button variant="ghost" onClick={() => void projects.refetch()}>
                {t.retry}
              </Button>
            </p>
          )}
          {projects.hasNextPage && (
            <button
              type="button"
              className="sidebar-project-footer"
              disabled={projects.isFetchingNextPage}
              onClick={() => void projects.fetchNextPage()}
            >
              {projects.isFetchingNextPage ? t.loading : ui.moreProjects}
            </button>
          )}
          <Link
            className="sidebar-project-footer"
            href={toHref(base)}
            onClick={onNavigate}
          >
            {ui.allProjects}
          </Link>
          {!!prefs.hidden.length && (
            <button
              type="button"
              className="sidebar-project-footer"
              onClick={() => update(key, { hidden: [] })}
            >
              {ui.restoreProjects}
            </button>
          )}
        </>
      )}
      {selected &&
        createPortal(
          <CoreDialog
            title={
              deleting ? ui.deleteProject : adding ? t.addMember : selected.name
            }
            t={t}
            onClose={closeMenu}
          >
            <div className="sidebar-project-actions">
              {error && <p role="alert">{error}</p>}
              {deleting ? (
                <form
                  className="core-form"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    if (
                      busy ||
                      !canDelete ||
                      !detail.data ||
                      confirmation !== detail.data.name
                    )
                      return;
                    const id = selected.id;
                    setBusy(true);
                    setError("");
                    try {
                      await api(`${base}/${id}/purge`, {
                        name: confirmation,
                        version: detail.data.version,
                      });
                      forgetRecentProject(wid, id);
                      update(key, {
                        order: prefs.order.filter((value) => value !== id),
                        starred: prefs.starred.filter((value) => value !== id),
                        hidden: prefs.hidden.filter((value) => value !== id),
                      });
                      closeMenu();
                      if (pathname.includes(`/projects/${id}`))
                        router.push(toHref(base));
                      await client.invalidateQueries();
                    } catch (cause) {
                      setError(message(t, cause));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <p>{ui.confirmDeleteProject}</p>
                  <strong>{detail.data?.name}</strong>
                  <Field label={ui.confirmProjectName} name="name">
                    <input
                      name="name"
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                      autoComplete="off"
                      required
                    />
                  </Field>
                  <Button
                    type="submit"
                    variant="outline"
                    className="sidebar-project-confirm"
                    disabled={
                      busy || !canDelete || confirmation !== detail.data?.name
                    }
                  >
                    {busy ? t.loading : ui.deleteProject}
                  </Button>
                </form>
              ) : !adding ? (
                <>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      update(key, {
                        starred: prefs.starred.includes(selected.id)
                          ? prefs.starred.filter((id) => id !== selected.id)
                          : [...prefs.starred, selected.id].slice(-500),
                      });
                      closeMenu();
                    }}
                  >
                    <Star size={16} />
                    {prefs.starred.includes(selected.id) ? ui.unstar : ui.star}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={selectedIndex <= 0}
                    onClick={() => {
                      move(selected.id, peers[selectedIndex - 1]!.id);
                      closeMenu();
                    }}
                  >
                    {ui.moveUp}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={
                      selectedIndex < 0 || selectedIndex >= peers.length - 1
                    }
                    onClick={() => {
                      move(selected.id, peers[selectedIndex + 1]!.id);
                      closeMenu();
                    }}
                  >
                    {ui.moveDown}
                  </Button>
                  {detail.isPending ? (
                    <p role="status">{t.loading}</p>
                  ) : detail.error ? (
                    <p role="alert">
                      {message(t, detail.error)}
                      <Button onClick={() => void detail.refetch()}>
                        {t.retry}
                      </Button>
                    </p>
                  ) : (
                    canManage && (
                      <>
                        <Button variant="ghost" onClick={() => setAdding(true)}>
                          {t.addMember}
                        </Button>
                        <Link
                          href={toHref(`${base}/${selected.id}?view=settings`)}
                          onClick={() => {
                            closeMenu();
                            onNavigate();
                          }}
                        >
                          {ui.settings}
                        </Link>
                      </>
                    )
                  )}
                  {canDelete && (
                    <Button
                      variant="ghost"
                      className="sidebar-project-delete"
                      onClick={() => setDeleting(true)}
                    >
                      {ui.deleteProject}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() => {
                      update(key, {
                        hidden: [...prefs.hidden, selected.id].slice(-500),
                      });
                      closeMenu();
                    }}
                  >
                    {ui.hideProject}
                  </Button>
                </>
              ) : (
                <form
                  className="core-form"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    if (busy || !canManage || !detail.data) return;
                    const form = event.currentTarget;
                    const data = new FormData(
                      form,
                      (event.nativeEvent as SubmitEvent).submitter,
                    );
                    const value = String(data.get("email") ?? "").trim();
                    const email = value.toLowerCase();
                    // Emails match by email only; names match only members whose
                    // email is hidden from the caller.
                    const matches =
                      members.data?.filter((member) =>
                        value.includes("@")
                          ? member.user.email?.toLowerCase() === email
                          : !member.user.email && member.user.name === value,
                      ) ?? [];
                    const existing =
                      matches.length === 1 ? matches[0] : undefined;
                    setBusy(true);
                    setError("");
                    setInviteNotice("");
                    setInviteLink("");
                    const request = ++inviteRequest.current;
                    try {
                      if (existing) {
                        await api(`${base}/${selected.id}/members`, {
                          userId: existing.userId,
                          version: detail.data.version,
                        });
                        await client.invalidateQueries({
                          queryKey: ["project", wid, selected.id],
                        });
                        if (request === inviteRequest.current) closeMenu();
                        return;
                      }
                      const result = await api<{ link?: string }>(
                        `/workspaces/${wid}/invitations`,
                        {
                          email,
                          role: "MEMBER",
                          delivery: data.get("delivery"),
                          projectId: selected.id,
                        },
                      );
                      if (request !== inviteRequest.current) return;
                      setInviteLink(result?.link ?? "");
                      setInviteNotice(result?.link ? "" : t.emailQueued);
                      form.reset();
                      await client.invalidateQueries({
                        queryKey: ["invitations", wid],
                      });
                    } catch (cause) {
                      if (request === inviteRequest.current)
                        setError(message(t, cause));
                    } finally {
                      if (request === inviteRequest.current) setBusy(false);
                    }
                  }}
                >
                  <p>{t.inviteToProjectHelp}</p>
                  {members.error && (
                    <p role="alert">
                      {message(t, members.error)}
                      <Button
                        type="button"
                        onClick={() => void members.refetch()}
                      >
                        {t.retry}
                      </Button>
                    </p>
                  )}
                  <Field label={t.emailOrName} name="email">
                    <input
                      name="email"
                      type="text"
                      required
                      list="project-member-emails"
                      autoComplete="off"
                    />
                  </Field>
                  <datalist id="project-member-emails">
                    {members.data
                      ?.filter(
                        (member) =>
                          member.role !== "VIEWER" &&
                          !detail.data?.members.some(
                            (current) => current.userId === member.userId,
                          ),
                      )
                      .map((member) => (
                        <option
                          key={member.userId}
                          value={member.user.email ?? member.user.name}
                        >
                          {member.user.name}
                        </option>
                      ))}
                  </datalist>
                  <Button
                    type="submit"
                    name="delivery"
                    value="MANUAL"
                    disabled={busy || !members.data}
                  >
                    {busy ? t.loading : t.inviteByLink}
                  </Button>
                  <Button
                    type="submit"
                    name="delivery"
                    value="EMAIL"
                    variant="ghost"
                    disabled={busy || !members.data}
                  >
                    {t.inviteByEmail}
                  </Button>
                  {inviteNotice && <p role="status">{inviteNotice}</p>}
                  {inviteLink && (
                    <>
                      <p>{t.copyHelp}</p>
                      <textarea
                        aria-label={t.token}
                        readOnly
                        value={inviteLink}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          const request = inviteRequest.current;
                          void navigator.clipboard
                            .writeText(inviteLink)
                            .then(() => {
                              if (request === inviteRequest.current)
                                setInviteNotice(t.copied);
                            })
                            .catch(() => undefined);
                        }}
                      >
                        {t.copyLink}
                      </Button>
                    </>
                  )}
                </form>
              )}
            </div>
          </CoreDialog>,
          document.body,
        )}
    </div>
  );
}
