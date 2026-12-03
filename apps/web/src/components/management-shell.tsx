"use client";
import { ReactNode, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  Layers,
  Globe,
  Moon,
  Sun,
  LogOut,
  LayoutDashboard,
  Folder,
  ListTodo,
  Settings,
  Users,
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
import { coreDictionary, CoreText } from "@/lib/core-dictionary";
import { Button } from "./ui/button";
import { RealtimeBridge } from "./realtime-bridge";
import { NotificationCenter } from "./notification-center";
export type Membership = {
  role: string;
  workspace: { id: string; name: string };
};
export type ManagementContext = {
  wid: string;
  role: string;
  userId: string;
  t: CoreText;
};
export function ManagementShell({
  workspaceId = "",
  title,
  children,
}: {
  workspaceId?: string;
  title: keyof CoreText;
  children: (context: ManagementContext) => ReactNode;
}) {
  const router = useRouter();
  const { locale, setLocale, dark, toggleTheme } = usePreferences();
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
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => api<{ id: string; name: string; email: string }>("/auth/me"),
    enabled: state === "ready",
  });
  const selected = memberships.data?.find(
    (m) => m.workspace.id === workspaceId,
  );
  async function signOut() {
    try {
      await logout();
      router.replace("/login");
    } catch {
      setState("logout");
    }
  }
  return (
    <div className="management-layout">
      <a href="#management-main" className="skip-link">
        {t.overview}
      </a>
      <aside className="management-nav">
        <Link className="brand" href="/dashboard">
          <Layers aria-hidden size={24} /> TaskFlow
          <span className="brand-period">.</span>
        </Link>
        <label className="workspace-picker">
          <span>{t.workspaces}</span>
          <select
            aria-label={t.workspaces}
            value={selected?.workspace.id ?? ""}
            onChange={(e) =>
              router.push(
                e.target.value
                  ? `/workspaces/${e.target.value}/settings`
                  : "/workspaces",
              )
            }
          >
            <option value="">{t.workspaces}</option>
            {memberships.data?.map((m) => (
              <option key={m.workspace.id} value={m.workspace.id}>
                {m.workspace.name}
              </option>
            ))}
          </select>
        </label>
        <nav>
          <Link href="/dashboard">
            <LayoutDashboard size={18} />
            {t.overview}
          </Link>
          <Link href="/workspaces">
            <Users size={18} />
            {t.workspaces}
          </Link>
          {selected && (
            <>
              <Link href={`/workspaces/${workspaceId}/projects`}>
                <Folder size={18} />
                {t.projects}
              </Link>
              <Link href={`/workspaces/${workspaceId}/my-tasks`}>
                <ListTodo size={18} />
                {t.myTasks}
              </Link>
              <Link href={`/workspaces/${workspaceId}/settings`}>
                <Settings size={18} />
                {t.settings}
              </Link>
            </>
          )}
        </nav>
        <div className="management-account">
          <span>{me.data?.name}</span>
          <Button variant="ghost" onClick={signOut}>
            <LogOut size={16} />
            {t.logout}
          </Button>
        </div>
      </aside>
      <div className="management-frame">
        <header className="management-topbar">
          <span>{selected?.workspace.name ?? "TaskFlow"}</span>
          <div>
            {state === "ready" && selected && (
              <RealtimeBridge workspaceId={workspaceId} locale={locale} />
            )}
            {state === "ready" && selected && (
              <NotificationCenter
                workspaceId={workspaceId}
                t={t}
                locale={locale}
              />
            )}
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
          </div>
        </header>
        <main id="management-main" className="management-main">
          <div className="management-heading">
            <span className="eyebrow">
              TASKFLOW / {selected?.workspace.name ?? t.workspaces}
            </span>
            <h1>{t[title]}</h1>
          </div>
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
            <p role="status">{t.loading}</p>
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
          ) : workspaceId && !selected ? (
            <p role="alert">{t.missing}</p>
          ) : (
            children({
              wid: workspaceId,
              role: selected?.role ?? "",
              userId: me.data!.id,
              t,
            })
          )}
        </main>
      </div>
    </div>
  );
}
