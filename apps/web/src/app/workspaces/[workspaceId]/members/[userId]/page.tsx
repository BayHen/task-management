import { MemberProfile } from "@/components/member-profile";
export default async function Page({
  params,
}: {
  params: Promise<{ workspaceId: string; userId: string }>;
}) {
  const { workspaceId, userId } = await params;
  return <MemberProfile wid={workspaceId} uid={userId} />;
}
