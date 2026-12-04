import { ProjectAnalytics } from "@/components/project-analytics";

export default async function Page({
  params,
}: {
  params: Promise<{ workspaceId: string; projectId: string }>;
}) {
  const { workspaceId, projectId } = await params;
  return <ProjectAnalytics workspaceId={workspaceId} projectId={projectId} />;
}
