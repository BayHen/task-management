"use client";
import { useEffect, useState, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Layers,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Bell,
  Moon,
  Sun,
  Globe,
  LogOut,
  FolderKanban,
  CheckCheck,
  ListTodo,
  Clock,
  CircleHelp,
  Activity,
  ChevronRight,
  MoveUpRight,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FlowArt } from "@/components/flow-art";
import {
  api,
  ApiError,
  restore,
  logout,
  onAuthReset,
  LogoutPendingError,
  StaleAuthOperation,
} from "@/lib/api";
import { usePreferences } from "@/lib/store";
import { dictionary } from "@/lib/dictionary";
function subscribeMobile(listener: () => void) {
  const media = window.matchMedia("(max-width: 540px)");
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const mobileSnapshot = () => window.matchMedia("(max-width: 540px)").matches;
type Membership = { role: string; workspace: { id: string; name: string } };
type Dashboard = {
  projects: number;
  tasks: number;
  completed: number;
  overdue: number;
  activity: { id: string; action: string; createdAt: string }[];
};
export default function DashboardPage() {
  const router = useRouter();
  const isMobile = useSyncExternalStore(
    subscribeMobile,
    mobileSnapshot,
    () => false,
  );
  const client = useQueryClient();
  const { locale, setLocale, dark, toggleTheme, collapsed, toggleSidebar } =
    usePreferences();
  const t = dictionary[locale];
  const [ready, setReady] = useState(false);
  const [sessionError, setSessionError] = useState(false);
  const [pendingLogout, setPendingLogout] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(
    () =>
      onAuthReset((reason) => {
        setReady(false);
        if (reason === "logout-pending") {
          setPendingLogout(true);
          setSessionError(false);
        } else if (reason !== "account") router.replace("/login");
      }),
    [router],
  );
  const [workspaceId, setWorkspaceId] = useState("");
  const [command, setCommand] = useState(false);
  const [search, setSearch] = useState("");
  const [notifications, setNotifications] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const notificationPanel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let active = true;
    restore()
      .then((ok) => {
        if (active) {
          if (ok) setReady(true);
          else router.replace("/login");
        }
      })
      .catch((error) => {
        if (!active || error instanceof StaleAuthOperation) return;
        if (error instanceof LogoutPendingError) setPendingLogout(true);
        else setSessionError(true);
      });
    return () => {
      active = false;
    };
  }, [router, attempt]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommand((v) => !v);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (command) dialog.current?.showModal();
    else dialog.current?.close();
  }, [command]);
  useEffect(() => {
    if (notifications) notificationPanel.current?.showModal();
    else notificationPanel.current?.close();
  }, [notifications]);
  const user = useQuery({
    queryKey: ["me"],
    queryFn: () => api<{ name: string; email: string }>("/auth/me"),
    enabled: ready,
  });
  const memberships = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api<Membership[]>("/workspaces"),
    enabled: ready,
  });
  const selected =
    memberships.data?.find((m) => m.workspace.id === workspaceId) ??
    memberships.data?.[0];
  const dashboard = useQuery({
    queryKey: ["dashboard", selected?.workspace.id],
    queryFn: () =>
      api<Dashboard>("/workspaces/" + selected!.workspace.id + "/dashboard"),
    enabled: ready && !!selected,
  });
  const error = user.error ?? memberships.error ?? dashboard.error;
  useEffect(() => {
    if (error instanceof ApiError && error.status === 401)
      router.replace("/login");
  }, [error, router]);
  function closeMobileNav() {
    if (collapsed && window.matchMedia("(max-width: 540px)").matches)
      toggleSidebar();
  }
  async function signOut() {
    try {
      await logout();
      client.clear();
      router.replace("/login");
    } catch {
      setPendingLogout(true);
      setReady(false);
    }
  }
  return (
    <div className={"app-layout " + (collapsed ? "is-collapsed" : "")}>
      <a href="#main" className="skip-link">
        {t.overview}
      </a>
      {collapsed && (
        <button
          className="sidebar-scrim"
          onClick={toggleSidebar}
          aria-label={t.close}
        />
      )}
      <aside className="sidebar" id="workspace-sidebar">
        <a href="/dashboard" className="brand" aria-label="TaskFlow">
          <span className="brand-mark">
            <Layers size={21} />
          </span>
          <span className="sidebar-label">
            TaskFlow<span className="brand-period">.</span>
          </span>
        </a>
        <div className="workspace-switch">
          <span className="workspace-avatar">
            {selected?.workspace.name.slice(0, 1) ?? "T"}
          </span>
          <select
            aria-label={t.workspace}
            value={selected?.workspace.id ?? ""}
            onChange={(e) => setWorkspaceId(e.target.value)}
          >
            {memberships.data?.map((m) => (
              <option key={m.workspace.id} value={m.workspace.id}>
                {m.workspace.name}
              </option>
            ))}
          </select>
        </div>
        <span className="nav-caption sidebar-label">{t.navigation}</span>
        <nav aria-label={t.workspace}>
          <a
            aria-current="page"
            className="nav-active"
            href="/dashboard"
            aria-label={t.overview}
          >
            <LayoutDashboard size={19} />
            <span className="sidebar-label">{t.overview}</span>
          </a>
          <a
            href={
              selected
                ? `/workspaces/${selected.workspace.id}/projects`
                : "/workspaces"
            }
            aria-label={t.projects}
            onClick={closeMobileNav}
          >
            <FolderKanban size={19} />
            <span className="sidebar-label">{t.projects}</span>
            <ChevronRight size={14} className="nav-chevron sidebar-label" />
          </a>
          <a href="#activity" aria-label={t.recent} onClick={closeMobileNav}>
            <Activity size={19} />
            <span className="sidebar-label">{t.recent}</span>
          </a>
          <a href="/workspaces">
            <Layers size={19} />
            <span className="sidebar-label">{t.workspace}</span>
          </a>
          {selected && (
            <a href={`/workspaces/${selected.workspace.id}/my-tasks`}>
              <ListTodo size={19} />
              <span className="sidebar-label">{t.myTasks}</span>
            </a>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="foundation-note sidebar-label">
            <CircleHelp size={18} />
            <strong>{t.roadmap}</strong>
            <p>{t.roadmapText}</p>
          </div>
          <div className="sidebar-account">
            <span className="user-avatar">
              {user.data?.name.slice(0, 1) ?? "T"}
            </span>
            <div className="sidebar-label">
              <strong>{user.data?.name ?? "TaskFlow"}</strong>
              <small>
                {selected
                  ? (t[("role" + selected.role) as keyof typeof t] ??
                    selected.role)
                  : t.workspace}
              </small>
            </div>
          </div>
          <button onClick={signOut} className="signout" aria-label={t.logout}>
            <LogOut size={18} />
            <span className="sidebar-label">{t.logout}</span>
          </button>
        </div>
      </aside>
      <div className="main-frame">
        <header className="topbar">
          <div className="flex items-center gap-3">
            <Button
              size="icon"
              variant="ghost"
              onClick={toggleSidebar}
              aria-label={t.sidebar}
              aria-expanded={isMobile ? collapsed : !collapsed}
              aria-controls="workspace-sidebar"
            >
              {collapsed ? (
                <PanelLeftOpen size={19} />
              ) : (
                <PanelLeftClose size={19} />
              )}
            </Button>
            <span className="breadcrumb">
              {t.workspace}
              <span>/</span>
              <strong>{t.overview}</strong>
            </span>
          </div>
          <div className="topbar-actions">
            <Button
              variant="outline"
              className="search-button"
              aria-label={t.search}
              onClick={() => setCommand(true)}
            >
              <Search size={16} />
              <span>{t.search}</span>
              <kbd>Ctrl K</kbd>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t.language}
              onClick={() => setLocale(locale === "vi" ? "en" : "vi")}
            >
              <Globe size={18} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t.theme}
              onClick={toggleTheme}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t.notifications}
              onClick={() => setNotifications(true)}
            >
              <Bell size={18} />
            </Button>
            <span className="user-avatar" title={user.data?.name}>
              {user.data?.name.slice(0, 1) ?? "T"}
            </span>
          </div>
        </header>
        <main id="main" className="dashboard-main">
          <div className="page-intro">
            <div>
              <div className="intro-workspace">
                <span className="intro-monogram">
                  {selected?.workspace.name.slice(0, 1) ?? "T"}
                </span>
                {selected?.workspace.name ?? "TaskFlow"}
              </div>
              <h1>
                {user.data ? `${t.greeting}, ${user.data.name}` : t.overview}
                <span className="greeting-period">.</span>
              </h1>
              <p>{t.subtitle}</p>
            </div>
            <div className="intro-art">
              <FlowArt compact />
            </div>
          </div>
          {pendingLogout ? (
            <section role="alert" className="error-panel">
              <h2>{t.logoutPending}</h2>
              <p>{t.logoutPendingHint}</p>
              <Button onClick={signOut}>{t.retryLogout}</Button>
            </section>
          ) : sessionError ? (
            <section role="alert" className="error-panel">
              <h2>{t.networkError}</h2>
              <Button
                onClick={() => {
                  setSessionError(false);
                  setAttempt((v) => v + 1);
                }}
              >
                {t.retry}
              </Button>
            </section>
          ) : !ready || memberships.isPending || user.isPending ? (
            <div role="status" className="loading-skeleton">
              <span>{t.loading}</span>
              <div />
              <div />
              <div />
            </div>
          ) : error ? (
            <section role="alert" className="error-panel">
              <h2>{t.networkError}</h2>
              <Button onClick={() => client.invalidateQueries()}>
                {t.retry}
              </Button>
            </section>
          ) : !selected ? (
            <section className="empty-state">
              <h2>{t.noWorkspace}</h2>
            </section>
          ) : (
            <>
              {dashboard.isPending ? (
                <div className="loading-skeleton" role="status">
                  {t.loading}
                  <div />
                </div>
              ) : (
                <div className="stat-grid">
                  {[
                    {
                      label: t.projects,
                      value: dashboard.data?.projects,
                      Icon: FolderKanban,
                    },
                    {
                      label: t.tasks,
                      value: dashboard.data?.tasks,
                      Icon: ListTodo,
                    },
                    {
                      label: t.completed,
                      value: dashboard.data?.completed,
                      Icon: CheckCheck,
                    },
                    {
                      label: t.overdue,
                      value: dashboard.data?.overdue,
                      Icon: Clock,
                    },
                  ].map(({ label, value, Icon }) => (
                    <section className="stat" key={label}>
                      <div>
                        <span>{label}</span>
                        <Icon size={18} />
                      </div>
                      <strong>{value ?? "-"}</strong>
                    </section>
                  ))}
                </div>
              )}
              <div className="content-grid">
                <section className="projects-panel" id="projects">
                  <div className="panel-heading">
                    <h2>{t.projects}</h2>
                    <span className="project-count">
                      {dashboard.data?.projects ?? 0}
                    </span>
                  </div>
                  <div className="empty-state">
                    <div className="project-art" aria-hidden="true">
                      <div className="project-sheet sheet-back" />
                      <div className="project-sheet sheet-front">
                        <FolderKanban size={32} strokeWidth={1.5} />
                        <span />
                        <span />
                      </div>
                      <span className="project-spark">
                        <MoveUpRight size={24} />
                      </span>
                    </div>
                    <h2>
                      {dashboard.data?.projects ? t.projects : t.projectSpace}
                    </h2>
                    <p>
                      {dashboard.data?.projects
                        ? t.projectsExisting
                        : t.projectNote}
                    </p>
                    {selected && (
                      <a
                        className="project-open"
                        href={`/workspaces/${selected.workspace.id}/projects`}
                      >
                        {t.openProjects}
                        <MoveUpRight size={16} />
                      </a>
                    )}
                  </div>
                </section>
                <section className="activity-panel" id="activity">
                  <h2>{t.recent}</h2>
                  <div className="activity-list">
                    {dashboard.data?.activity.map((item) => (
                      <article key={item.id}>
                        <span className="activity-icon">
                          <Layers size={15} />
                        </span>
                        <div>
                          <strong>
                            {item.action === "workspace.created"
                              ? t.created
                              : item.action}
                          </strong>
                          <time dateTime={item.createdAt}>
                            {new Intl.DateTimeFormat(locale, {
                              dateStyle: "medium",
                              timeStyle: "short",
                            }).format(new Date(item.createdAt))}
                          </time>
                        </div>
                      </article>
                    ))}
                  </div>
                  {!dashboard.data?.activity.length && (
                    <p className="activity-empty">{t.activityEmpty}</p>
                  )}
                  <div className="progress-summary">
                    <div className="progress-heading">
                      <CheckCheck size={18} />
                      <h3>{t.progress}</h3>
                    </div>
                    {dashboard.data?.tasks ? (
                      <>
                        <strong>
                          {Math.round(
                            (dashboard.data.completed / dashboard.data.tasks) *
                              100,
                          )}
                          <span>%</span>
                        </strong>
                        <p>
                          {dashboard.data.completed}/{dashboard.data.tasks}{" "}
                          {t.progressNote}
                        </p>
                      </>
                    ) : (
                      <>
                        <strong className="progress-start">
                          {t.progressEmpty}
                        </strong>
                        <p>{t.emptyText}</p>
                      </>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
          <footer className="dashboard-footer">
            <span>TaskFlow.</span>
            <span>{t.footer}</span>
          </footer>
        </main>
      </div>
      <dialog
        ref={dialog}
        onCancel={() => setCommand(false)}
        onClose={() => setCommand(false)}
        aria-label={t.command}
      >
        <div className="dialog-header">
          <Search size={19} />
          <input
            autoFocus
            aria-label={t.search}
            placeholder={t.searchPlaceholder}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button
            size="icon"
            variant="ghost"
            aria-label={t.close}
            onClick={() => setCommand(false)}
          >
            <X size={18} />
          </Button>
        </div>
        {t.overview.toLowerCase().includes(search.toLowerCase()) ? (
          <button
            className="command-result"
            onClick={() => {
              setCommand(false);
              router.push("/dashboard");
            }}
          >
            <LayoutDashboard size={18} />
            {t.overview}
          </button>
        ) : (
          <p className="p-6 muted">{t.nothingFound}</p>
        )}
      </dialog>
      <dialog
        ref={notificationPanel}
        onCancel={() => setNotifications(false)}
        onClose={() => setNotifications(false)}
        aria-label={t.notifications}
      >
        <div className="dialog-header">
          <h2>{t.notifications}</h2>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t.close}
            onClick={() => setNotifications(false)}
          >
            <X size={18} />
          </Button>
        </div>
        <p className="p-8 muted">{t.noNotifications}</p>
      </dialog>
    </div>
  );
}
