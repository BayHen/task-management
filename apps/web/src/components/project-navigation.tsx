"use client";
import { useHref } from "@/lib/route-path";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { usePreferences } from "@/lib/store";
import { enterpriseText } from "@/lib/enterprise-text";
import { Button } from "./ui/button";
import { Project } from "@/lib/core-types";
import { AvatarGroup, StatusBadge } from "./ui/patterns";
import { coreDictionary } from "@/lib/core-dictionary";
import { ReactNode } from "react";

export function ProjectHeader({
  project,
  actions,
}: {
  project: Project;
  actions?: ReactNode;
}) {
  const { locale } = usePreferences();
  const t = coreDictionary[locale];
  return (
    <header className="project-detail-intro project-header">
      <div className="project-heading-copy">
        <span className="project-monogram">{project.name.slice(0, 1)}</span>
        <div>
          <h1>{project.name}</h1>
          {project.description && <p>{project.description}</p>}
          <div className="project-heading-meta">
            <StatusBadge status={project.status}>
              {t[project.status as keyof typeof t] ?? project.status}
            </StatusBadge>
            <span>
              {project.completedCount}/{project.taskCount} {t.taskCount}
            </span>
            <AvatarGroup
              users={project.members.map((member) => member.membership.user)}
              workspaceId={project.workspaceId}
              names={project.members.map(
                (member) => member.membership.user.name,
              )}
            />
            {actions}
          </div>
        </div>
      </div>
      <div className="project-completion">
        <span>{t.progress}</span>
        <strong>{project.progress}%</strong>
        <progress
          className="core-progress"
          max={100}
          value={project.progress}
          aria-label={t.progress}
        />
      </div>
    </header>
  );
}

export function ProjectNavigation({
  wid,
  projectId,
  canManage,
}: {
  wid: string;
  projectId: string;
  canManage: boolean;
}) {
  const { locale } = usePreferences();
  const t = enterpriseText[locale];
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const base = useHref()(`/workspaces/${wid}/projects/${projectId}`);
  const active = pathname.endsWith("/analytics")
    ? "reports"
    : (params.get("view") ?? "list");
  return (
    <nav
      className="project-navigation"
      aria-label={locale === "vi" ? "Chế độ xem dự án" : "Project views"}
    >
      {(["summary", "list", "board", "calendar", "timeline"] as const).map(
        (view) => (
          <Button
            key={view}
            variant="ghost"
            aria-pressed={active === view}
            onClick={() => {
              const next = new URLSearchParams(params.toString());
              next.set("view", view);
              router.push(`${base}?${next}`, { scroll: false });
            }}
          >
            {t[view]}
          </Button>
        ),
      )}
      <Link
        href={`${base}/analytics`}
        aria-current={active === "reports" ? "page" : undefined}
      >
        {locale === "vi" ? "Báo cáo" : "Reports"}
      </Link>
      {canManage && (
        <Button
          variant="ghost"
          aria-pressed={active === "settings"}
          onClick={() => {
            const next = new URLSearchParams(params.toString());
            next.set("view", "settings");
            router.push(`${base}?${next}`, { scroll: false });
          }}
        >
          {t.settings}
        </Button>
      )}
    </nav>
  );
}
