"use client";
import { Reports } from "@/components/reports";
import { useRouteIds } from "@/lib/route-path";
export default function Page() {
  const { workspaceId } = useRouteIds();
  return <Reports workspaceId={workspaceId} />;
}
