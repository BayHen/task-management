"use client";
import { ProjectIndex } from "@/components/project-management";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId } = useRouteIds();
  return <ProjectIndex workspaceId={workspaceId} />;
}
