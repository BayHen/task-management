"use client";
import { MyTasks } from "@/components/task-management";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId } = useRouteIds();
  return <MyTasks workspaceId={workspaceId} />;
}
