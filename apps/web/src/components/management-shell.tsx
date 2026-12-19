"use client";
import {
  ReactNode,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Layers,
  Globe,
  Moon,
  Sun,
  LogOut,
  LayoutDashboard,
  ListTodo,
  Settings,
  Users,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  BarChart3,
  ChartNoAxesCombined,
  Inbox,
  Plus,
} from "lucide-react";
import {
  api,
  restore,
  logout,
  onAuthReset,
  LogoutPendingError,
  StaleAuthOperation,
} from "@/lib/api";
import { usePreferences } from "@/lib/store";
import { coreDictionary, CoreText, message } from "@/lib/core-dictionary";
import { Button } from "./ui/button";
import { RealtimeBridge } from "./realtime-bridge";
import { NotificationCenter } from "./notification-center";
import { GlobalSearch } from "./global-search";
import { Avatar, Breadcrumbs, PageHeader, Skeleton } from "./ui/patterns";
import { enterpriseText } from "@/lib/enterprise-text";
import { PageResult, Project } from "@/lib/core-types";
import { CoreDialog, Field } from "./core-form";
import { RecentItems } from "./recent-items";
import { SidebarProjects } from "./sidebar-projects";
import { profileText, AccountProfile, AccountPreferences } from "@/lib/profile";
import {
  RouteContext,
  parseCanonicalRoute,
  parseSlugRoute,
  prettyPath,
  useCanonicalPath,
  useHref,
} from "@/lib/route-path";
export type Membership = {
  role: string;
  workspace: { id: string; name: string; slug: string };
};
export type ManagementContext = {
  wid: string;
  role: string;
  userId: string;
  t: CoreText;
};

function QuickCreateTask({
  wid,
  initialProject,
  t,
  onClose,
}: {
  wid: string;
  initialProject?: string;
  t: CoreText;
  onClose: () => void;
}) {
  const { locale } = usePreferences();
  const ui = enterpriseText[locale];
  const router = useRouter();
  const href = useHref();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(initialProject ?? "");
  const [busy, setBusy] = useState(false);
  // Same retry key and same-render submit guard as the project create dialog.
  const createKey = useRef<string | null>(null);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const projects = useQuery({
    queryKey: ["projects", wid, "create-task", search, page],
    queryFn: () =>
      api<PageResult<Project>>(
        `/workspaces/${wid}/projects?search=${encodeURIComponent(search)}&page=${page}&pageSize=20`,
      ),
  });
  const selectedProject = useQuery({
    queryKey: ["project", wid, selected],
    queryFn: () => api<Project>(`/workspaces/${wid}/projects/${selected}`),
    enabled:
      !!selected &&
      !!projects.data &&
      !projects.data.items.some((project) => project.id === selected),
    staleTime: 30000,
  });
  return (
    <CoreDialog title={t.newTask} t={t} onClose={onClose}>
      <form
        className="core-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending.current || !selected) return;
          pending.current = true;
          createKey.current ??= crypto.randomUUID();
          const form = new FormData(event.currentTarget);
          setBusy(true);
          setError("");
          try {
            const created = await api<{ id: string }>(
              `/workspaces/${wid}/projects/${selected}/tasks`,
              { title: form.get("title"), priority: form.get("priority") },
              true,
              undefined,
              { "Idempotency-Key": createKey.current },
            );
            await client.invalidateQueries({
              queryKey: ["tasks", wid, selected],
            });
            await client.invalidateQueries({
              queryKey: ["project", wid, selected],
            });
            onClose();
            router.push(
              href(
                `/workspaces/${wid}/projects/${selected}/tasks/${created.id}`,
              ),
            );
          } catch (cause) {
            // Keep the key on every failure: an earlier lost response may already have committed.
            setError(message(t, cause));
          } finally {
            pending.current = false;
            setBusy(false);
          }
        }}
      >
        <Field label={ui.projectSearch} name="projectSearch">
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </Field>
        <Field label={t.project} name="project">
          <select
            value={selected}
            required
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">{ui.selectProject}</option>
            {selected &&
              !projects.data?.items.some(
                (project) => project.id === selected,
              ) && (
                <option value={selected}>
                  {selectedProject.data?.name ??
                    (selectedProject.error ? t.missing : t.loading)}
                </option>
              )}
            {projects.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        {projects.data && projects.data.total > 20 && (
          <div className="core-toolbar">
            <Button
              type="button"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              {t.previous}
            </Button>
            <span>{page}</span>
            <Button
              type="button"
              variant="outline"
              disabled={projects.data.total <= page * 20}
              onClick={() => setPage(page + 1)}
            >
              {t.next}
            </Button>
          </div>
        )}
        {projects.isPending && <p role="status">{t.loading}</p>}
        {projects.error && <p role="alert">{message(t, projects.error)}</p>}
        <Field label={t.title} name="title" required maxLength={120} />
        <Field label={t.priority} name="priority">
          <select name="priority" defaultValue="MEDIUM">
            {["LOW", "MEDIUM", "HIGH", "URGENT"].map((priority) => (
              <option key={priority} value={priority}>
                {t[priority as keyof CoreText]}
              </option>
            ))}
          </select>
        </Field>
        {error && <p role="alert">{error}</p>}
        <Button disabled={busy || !selected}>{t.newTask}</Button>
      </form>
    </CoreDialog>
  );
}
const ShellContext = createContext<ManagementContext | null>(null);
function subscribePreferencesHydration(listener: () => void) {
  return usePreferences.persist?.onFinishHydration(listener) ?? (() => {});
}
const preferencesHydrated = () => usePreferences.persist?.hasHydrated() ?? true;

export function ApplicationFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return pathname === "/dashboard" ||
    pathname.startsWith("/workspaces") ||
    pathname.startsWith("/w/") ||
    pathname.startsWith("/profile") ? (
    <ApplicationShell>{children}</ApplicationShell>
  ) : (
    children
  );
}

export function ManagementShell({
  workspaceId = "",
  title,
  children,
}: {
  workspaceId?: string;
  title: keyof CoreText;
  children: (context: ManagementContext) => ReactNode;
}) {
  const context = useContext(ShellContext);
  const pathname = useCanonicalPath();
  if (!context)
    return (
      <ApplicationShell>
        <ManagementShell workspaceId={workspaceId} title={title}>
          {children}
        </ManagementShell>
      </ApplicationShell>
    );
  if (workspaceId && workspaceId !== context.wid)
    return <p role="alert">{context.t.missing}</p>;
  return (
    <>
      {!(title === "projects" && /\/projects\/[^/]+/.test(pathname)) && (
        <PageHeader title={context.t[title]} />
      )}
      {children(context)}
    </>
  );
}

function ApplicationShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const slugRoute = parseSlugRoute(pathname);
  // Old id links (/workspaces/<id>/...) redirect to their slug path below.
  const legacyRoute = parseCanonicalRoute(pathname);
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    if (!mobileOpen) return;
    const opener = document.activeElement;
    const navigation = document.getElementById("application-navigation");
    const controls = () =>
      Array.from(
        navigation?.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled]), select:not([disabled])",
        ) ?? [],
      ).filter((node) => node.getClientRects().length > 0);
    controls()[0]?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobileOpen(false);
      }
      if (event.key === "Tab") {
        const items = controls();
        const first = items[0];
        const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [mobileOpen]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const {
    locale,
    setLocale,
    dark,
    toggleTheme,
    collapsed,
    toggleSidebar,
    workspaceId: activeWorkspace,
    setWorkspaceId: setActiveWorkspace,
  } = usePreferences();
  const hydrated = useSyncExternalStore(
    subscribePreferencesHydration,
    preferencesHydrated,
    () => false,
  );
  const ui = enterpriseText[locale];
  const t = coreDictionary[locale];
  const [state, setState] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(
    () =>
      onAuthReset((reason) => {
        setState(reason === "logout-pending" ? "logout" : "loading");
        if (reason !== "logout-pending" && reason !== "account")
          router.replace("/login");
      }),
    [router],
  );
  useEffect(() => {
    let active = true;
    restore()
      .then((ok) => {
        if (active) {
          if (ok) setState("ready");
          else router.replace("/login");
        }
      })
      .catch((e) => {
        if (active && !(e instanceof StaleAuthOperation))
          setState(e instanceof LogoutPendingError ? "logout" : "error");
      });
    return () => {
      active = false;
    };
  }, [router, attempt]);
  const memberships = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api<Membership[]>("/workspaces"),
    enabled: state === "ready",
  });
  const routeWorkspace = slugRoute
    ? (memberships.data?.find((m) => m.workspace.slug === slugRoute.workspace)
        ?.workspace.id ?? "")
    : (legacyRoute?.workspaceId ?? "");
  const routeMissing = !!slugRoute && !!memberships.data && !routeWorkspace;
  useEffect(() => {
    if (hydrated && routeWorkspace && routeWorkspace !== activeWorkspace)
      setActiveWorkspace(routeWorkspace);
  }, [hydrated, routeWorkspace, activeWorkspace, setActiveWorkspace]);
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => api<{ id: string; name: string; email: string }>("/auth/me"),
    enabled: state === "ready",
  });
  const profile = useQuery({
    queryKey: ["profile"],
    queryFn: () => api<AccountProfile>("/profile"),
    enabled: state === "ready",
    refetchInterval: 60000,
  });
  const profileClient = useQueryClient();
  const [preferenceError, setPreferenceError] = useState("");
  const [savingPreference, setSavingPreference] = useState(false);
  async function saveHeaderPreference(change: Partial<AccountPreferences>) {
    setPreferenceError("");
    if (!profile.data) return;
    setSavingPreference(true);
    try {
      const preferences = await api<AccountPreferences>(
        "/profile/preferences",
        {
          ...profile.data.preferences,
          locale: usePreferences.getState().locale,
          theme: usePreferences.getState().theme,
          ...change,
        },
        true,
        "PATCH",
      );
      profileClient.setQueryData<AccountProfile>(["profile"], (old) =>
        old ? { ...old, preferences, preferencesSaved: true } : old,
      );
    } catch (cause) {
      setPreferenceError(message(t, cause));
    } finally {
      setSavingPreference(false);
    }
  }
  useEffect(() => {
    if (!profile.data?.preferencesSaved) return;
    const { locale, theme } = profile.data.preferences;
    usePreferences.setState({
      locale,
      theme,
      dark:
        theme === "system"
          ? window.matchMedia("(prefers-color-scheme: dark)").matches
          : theme === "dark",
    });
  }, [profile.data]);
  const workspaceId =
    routeWorkspace ||
    memberships.data?.find(
      (membership) => membership.workspace.id === activeWorkspace,
    )?.workspace.id ||
    memberships.data?.[0]?.workspace.id ||
    "";
  const selected = memberships.data?.find(
    (m) => m.workspace.id === workspaceId,
  );
  const projectSlugs = useQuery({
    queryKey: ["projects", workspaceId, "slugs"],
    queryFn: () =>
      api<{ id: string; slug: string }[]>(
        `/workspaces/${workspaceId}/projects/slugs`,
      ),
    enabled: !!selected,
    staleTime: 60000,
  });
  const projectId = slugRoute?.project
    ? projectSlugs.data?.find((p) => p.slug === slugRoute.project)?.id
    : legacyRoute?.projectId;
  const legacyProject = useQuery({
    queryKey: ["project", workspaceId, legacyRoute?.projectId],
    queryFn: () =>
      api<Project>(
        `/workspaces/${workspaceId}/projects/${legacyRoute?.projectId}`,
      ),
    enabled: !!selected && !!legacyRoute?.projectId,
  });
  const legacyTarget =
    legacyRoute && selected
      ? legacyRoute.projectId
        ? legacyProject.data &&
          `/w/${selected.workspace.slug}/p/${legacyProject.data.slug}${legacyRoute.rest}`
        : `/w/${selected.workspace.slug}${legacyRoute.rest}`
      : undefined;
  useEffect(() => {
    if (legacyTarget)
      router.replace(
        `${legacyTarget}${window.location.search}${window.location.hash}`,
      );
  }, [legacyTarget, router]);
  const slugMaps = useMemo(
    () => ({
      workspaces: new Map(
        memberships.data?.map((m) => [m.workspace.id, m.workspace.slug]),
      ),
      projects: new Map(projectSlugs.data?.map((p) => [p.id, p.slug])),
      projectWorkspace: workspaceId,
    }),
    [memberships.data, projectSlugs.data, workspaceId],
  );
  const canonical =
    slugRoute && routeWorkspace
      ? `/workspaces/${routeWorkspace}${projectId ? `/projects/${projectId}` : ""}${slugRoute.rest}`
      : pathname;
  const route = useMemo(
    () => ({
      canonical,
      href: (path: string) => prettyPath(path, slugMaps),
    }),
    [canonical, slugMaps],
  );
  function closeNavigation() {
    setMobileOpen(false);
  }
  async function signOut() {
    try {
      await logout();
      router.replace("/login");
    } catch {
      setState("logout");
    }
  }
  const href = route.href;
  return (
    <RouteContext.Provider value={route}>
      <div
        className={`management-layout enterprise-shell ${collapsed ? "nav-collapsed" : ""} ${mobileOpen ? "nav-open" : ""}`}
      >
        <a href="#management-main" className="skip-link">
          {t.overview}
        </a>
        {mobileOpen && (
          <button
            className="nav-backdrop"
            aria-label={ui.close}
            onClick={closeNavigation}
          />
        )}
        <aside
          className="management-nav"
          id="application-navigation"
          aria-label={ui.navigation}
          role={mobileOpen ? "dialog" : undefined}
          aria-modal={mobileOpen ? true : undefined}
          onKeyDown={(event) => {
            if (event.key === "Escape") closeNavigation();
          }}
        >
          <Link className="brand" href="/dashboard" aria-label="TaskFlow">
            <Layers aria-hidden size={24} />
            <span className="nav-label">TaskFlow</span>
            <span className="brand-period">.</span>
          </Link>
          <Button
            className="mobile-nav-close"
            variant="ghost"
            size="icon"
            aria-label={ui.close}
            onClick={closeNavigation}
          >
            <X size={18} />
          </Button>
          <label className="workspace-picker">
            <span>{t.workspaces}</span>
            <select
              aria-label={t.workspaces}
              value={selected?.workspace.id ?? ""}
              onChange={(e) => {
                setActiveWorkspace(e.target.value);
                closeNavigation();
                if (pathname !== "/dashboard")
                  router.push(
                    e.target.value
                      ? href(`/workspaces/${e.target.value}/settings`)
                      : "/workspaces",
                  );
              }}
            >
              <option value="">{t.workspaces}</option>
              {memberships.data?.map((m) => (
                <option key={m.workspace.id} value={m.workspace.id}>
                  {m.workspace.name}
                </option>
              ))}
            </select>
          </label>
          <nav aria-label={ui.navigation} onClick={closeNavigation}>
            {selected && me.data && (
              <RecentItems
                key={`${me.data.id}:${workspaceId}`}
                wid={workspaceId}
                userId={me.data.id}
              />
            )}
            <Link
              href="/dashboard"
              title={t.overview}
              aria-current={pathname === "/dashboard" ? "page" : undefined}
            >
              <LayoutDashboard size={18} />
              <span className="nav-label">{t.overview}</span>
            </Link>
            <Link
              href="/workspaces"
              title={t.workspaces}
              aria-current={pathname === "/workspaces" ? "page" : undefined}
            >
              <Users size={18} />
              <span className="nav-label">{t.workspaces}</span>
            </Link>
            {selected && (
              <>
                {me.data && (
                  <SidebarProjects
                    key={`${me.data.id}:${workspaceId}`}
                    wid={workspaceId}
                    userId={me.data.id}
                    collapsed={collapsed && !mobileOpen}
                    onNavigate={closeNavigation}
                  />
                )}
                <Link
                  href={href(`/workspaces/${workspaceId}/my-tasks`)}
                  title={t.myTasks}
                  aria-current={
                    pathname.includes("/my-tasks") ? "page" : undefined
                  }
                >
                  <ListTodo size={18} />
                  <span className="nav-label">{t.myTasks}</span>
                </Link>
                <button
                  type="button"
                  title={ui.inbox}
                  onClick={() => setNotificationsOpen(true)}
                >
                  <Inbox size={18} />
                  <span className="nav-label">{ui.inbox}</span>
                </button>
                <Link href="/dashboard#analytics" title={ui.analytics}>
                  <BarChart3 size={18} />
                  <span className="nav-label">{ui.analytics}</span>
                </Link>
                {(selected.role === "OWNER" || selected.role === "MANAGER") && (
                  <Link href="/dashboard#workload" title={ui.workload}>
                    <ChartNoAxesCombined size={18} />
                    <span className="nav-label">{ui.workload}</span>
                  </Link>
                )}
                <Link
                  href={href(`/workspaces/${workspaceId}/reports`)}
                  aria-label={t.reports}
                  aria-current={
                    pathname.endsWith("/reports") ? "page" : undefined
                  }
                >
                  <ListTodo size={18} />
                  <span className="nav-label">{t.reports}</span>
                </Link>
                <Link
                  href={href(`/workspaces/${workspaceId}/settings`)}
                  aria-label={t.settings}
                  aria-current={
                    pathname.endsWith("/settings") ? "page" : undefined
                  }
                >
                  <Settings size={18} />
                  <span className="nav-label">{t.settings}</span>
                </Link>
              </>
            )}
          </nav>
          <div className="management-account">
            <div className="nav-user">
              <Avatar
                name={me.data?.name ?? "TaskFlow"}
                userId={me.data?.id}
                own
              />
              <span className="nav-label">{me.data?.name}</span>
            </div>
            <Button variant="ghost" onClick={signOut} aria-label={t.logout}>
              <LogOut size={16} />
              <span className="nav-label">{t.logout}</span>
            </Button>
          </div>
        </aside>
        <div className="management-frame">
          <header className="management-topbar">
            <div className="shell-location">
              <Button
                variant="ghost"
                size="icon"
                className="desktop-nav-toggle"
                aria-label={collapsed ? ui.expand : ui.collapse}
                aria-expanded={!collapsed}
                aria-controls="application-navigation"
                onClick={toggleSidebar}
              >
                {collapsed ? (
                  <PanelLeftOpen size={18} />
                ) : (
                  <PanelLeftClose size={18} />
                )}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="mobile-nav-toggle"
                aria-label={mobileOpen ? ui.close : ui.navigation}
                aria-expanded={mobileOpen}
                aria-controls="application-navigation"
                onClick={() => setMobileOpen(!mobileOpen)}
              >
                {mobileOpen ? <X size={18} /> : <Menu size={18} />}
              </Button>
              <span className="shell-workspace-name">
                {selected?.workspace.name ?? "TaskFlow"}
              </span>
            </div>
            <div>
              {selected && (
                <GlobalSearch
                  key={workspaceId}
                  wid={workspaceId}
                  locale={locale}
                />
              )}
              {selected && selected.role !== "VIEWER" && (
                <Button
                  className="shell-create"
                  aria-label={t.newTask}
                  onClick={() => setCreating(true)}
                >
                  <Plus size={16} />
                  <span>{t.newTask}</span>
                </Button>
              )}
              {state === "ready" && selected && (
                <RealtimeBridge workspaceId={workspaceId} locale={locale} />
              )}
              {state === "ready" && selected && (
                <NotificationCenter
                  open={notificationsOpen}
                  onOpenChange={setNotificationsOpen}
                  workspaceId={workspaceId}
                  t={t}
                  locale={locale}
                />
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label={t.language}
                disabled={savingPreference}
                onClick={() => {
                  const next = locale === "vi" ? "en" : "vi";
                  setLocale(next);
                  void saveHeaderPreference({ locale: next });
                }}
              >
                <Globe size={18} />
              </Button>
              <details
                className="account-menu"
                onClick={(event) => {
                  if (
                    event.target instanceof Element &&
                    event.target.closest("a")
                  )
                    event.currentTarget.open = false;
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector("summary")?.focus();
                  }
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget))
                    event.currentTarget.open = false;
                }}
              >
                <summary aria-label={ui.account}>
                  <Avatar
                    name={me.data?.name ?? "TaskFlow"}
                    userId={me.data?.id}
                    own
                  />
                </summary>
                <div>
                  <strong>{me.data?.name}</strong>
                  <small>{me.data?.email}</small>
                  {profile.data && (
                    <small>
                      {profileText[locale][profile.data.profile.availability]}
                    </small>
                  )}
                  <Link href="/profile">{profileText[locale].profile}</Link>
                  <Link href="/profile/settings">
                    {profileText[locale].settings}
                  </Link>
                  <Link href="/profile/preferences">
                    {profileText[locale].preferences}
                  </Link>
                  <Link href="/profile/appearance">
                    {profileText[locale].appearance}
                  </Link>
                  <Link href="/profile/security">
                    {profileText[locale].security}
                  </Link>
                  {selected && (
                    <Link href={href(`/workspaces/${workspaceId}/settings`)}>
                      {t.settings}
                    </Link>
                  )}
                  <button type="button" onClick={signOut}>
                    {t.logout}
                  </button>
                </div>
              </details>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t.theme}
                disabled={savingPreference}
                onClick={() => {
                  const theme = dark ? "light" : "dark";
                  toggleTheme();
                  void saveHeaderPreference({ theme });
                }}
              >
                {dark ? <Sun size={18} /> : <Moon size={18} />}
              </Button>
            </div>
          </header>
          <main id="management-main" className="management-main">
            {preferenceError && <p role="alert">{preferenceError}</p>}
            <Breadcrumbs
              items={[
                { label: ui.workspace, href: "/workspaces" },
                { label: selected?.workspace.name ?? "TaskFlow" },
              ]}
            />
            {state === "logout" ? (
              <div role="alert">
                {t.pendingLogout}
                <Button onClick={signOut}>{t.retry}</Button>
              </div>
            ) : state === "error" ? (
              <div role="alert">
                {t.sessionUnavailable}
                <Button onClick={() => setAttempt((v) => v + 1)}>
                  {t.retry}
                </Button>
              </div>
            ) : state !== "ready" || memberships.isPending || me.isPending ? (
              <Skeleton label={t.loading} />
            ) : memberships.error || me.error ? (
              <div role="alert">
                {t.error}
                <Button
                  onClick={() => {
                    void memberships.refetch();
                    void me.refetch();
                  }}
                >
                  {t.retry}
                </Button>
              </div>
            ) : routeMissing || (workspaceId && !selected) ? (
              <p role="alert">{t.missing}</p>
            ) : slugRoute?.project && !projectId ? (
              projectSlugs.isFetching ? (
                <Skeleton label={t.loading} />
              ) : (
                <p role="alert">
                  {projectSlugs.error
                    ? message(t, projectSlugs.error)
                    : t.missing}
                </p>
              )
            ) : legacyRoute ? (
              legacyProject.error ? (
                <p role="alert">{message(t, legacyProject.error)}</p>
              ) : (
                <Skeleton label={t.loading} />
              )
            ) : (
              <ShellContext.Provider
                value={{
                  wid: workspaceId,
                  role: selected?.role ?? "",
                  userId: me.data!.id,
                  t,
                }}
              >
                {children}
              </ShellContext.Provider>
            )}
          </main>
        </div>
        {creating && selected && (
          <QuickCreateTask
            wid={workspaceId}
            initialProject={projectId}
            t={t}
            onClose={() => setCreating(false)}
          />
        )}
      </div>
    </RouteContext.Provider>
  );
}
