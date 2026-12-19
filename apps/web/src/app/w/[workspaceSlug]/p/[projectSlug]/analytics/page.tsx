"use client";
import { ProjectAnalytics } from "@/components/project-analytics";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId, projectId } = useRouteIds();
  return <ProjectAnalytics workspaceId={workspaceId} projectId={projectId} />;
}
