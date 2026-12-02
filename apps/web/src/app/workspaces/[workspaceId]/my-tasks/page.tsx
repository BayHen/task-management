import { MyTasks } from "@/components/task-management";
export default async function Page({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  return <MyTasks workspaceId={workspaceId} />;
}
