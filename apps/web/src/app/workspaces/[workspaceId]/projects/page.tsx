import { ProjectIndex } from "@/components/project-management";
export default async function Page({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId } = await params;
  return <ProjectIndex workspaceId={workspaceId} />;
}
