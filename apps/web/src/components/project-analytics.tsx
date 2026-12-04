"use client";
import { ManagementShell } from "./management-shell";
import { AnalyticsDashboard } from "./analytics-dashboard";
import { usePreferences } from "@/lib/store";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Project } from "@/lib/core-types";
import { ProjectHeader, ProjectNavigation } from "./project-navigation";

function Header({ wid, projectId }: { wid: string; projectId: string }) {
  const project = useQuery({
    queryKey: ["project", wid, projectId],
    queryFn: () => api<Project>(`/workspaces/${wid}/projects/${projectId}`),
  });
  return project.data ? (
    <>
      <ProjectHeader project={project.data} />
      <ProjectNavigation
        wid={wid}
        projectId={projectId}
        canManage={project.data.canManage}
      />
    </>
  ) : null;
}

export function ProjectAnalytics({
  workspaceId,
  projectId,
}: {
  workspaceId: string;
  projectId: string;
}) {
  const { locale } = usePreferences();
  return (
    <ManagementShell workspaceId={workspaceId} title="projects">
      {(ctx) => (
        <>
          <Header wid={ctx.wid} projectId={projectId} />
          <AnalyticsDashboard
            key={`${ctx.wid}:${projectId}`}
            wid={ctx.wid}
            locale={locale}
            projectId={projectId}
            role={ctx.role}
          />
        </>
      )}
    </ManagementShell>
  );
}
