"use client";
import { WorkspaceSettings } from "@/components/workspace-management";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId } = useRouteIds();
  return <WorkspaceSettings workspaceId={workspaceId} />;
}
