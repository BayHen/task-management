"use client";
import { useParams } from "next/navigation";
import { MemberProfile } from "@/components/member-profile";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId } = useRouteIds();
  const { userId } = useParams<{ userId: string }>();
  return <MemberProfile wid={workspaceId} uid={userId} />;
}
