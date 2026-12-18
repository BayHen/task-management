"use client";
import { useParams } from "next/navigation";
import { TaskDetail } from "@/components/task-management";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId, projectId } = useRouteIds();
  const { taskId } = useParams<{ taskId: string }>();
  return (
    <TaskDetail
      workspaceId={workspaceId}
      projectId={projectId}
      taskId={taskId}
    />
  );
}
