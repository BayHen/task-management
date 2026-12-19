"use client";
import { ProjectDetail } from "@/components/project-management";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId, projectId } = useRouteIds();
  return <ProjectDetail workspaceId={workspaceId} projectId={projectId} />;
}
