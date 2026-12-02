import { TaskDetail } from "@/components/task-management";
export default async function Page({
  params,
}: {
  params: Promise<{ workspaceId: string; projectId: string; taskId: string }>;
}) {
  const { workspaceId, projectId, taskId } = await params;
  return (
    <TaskDetail
      workspaceId={workspaceId}
      projectId={projectId}
      taskId={taskId}
    />
  );
}
