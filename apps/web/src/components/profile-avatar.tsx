"use client";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiDownload, ApiError } from "@/lib/api";

export function AvatarImage({
  userId,
  workspaceId,
  own = false,
}: {
  userId: string;
  workspaceId?: string;
  own?: boolean;
}) {
  const element = useRef<HTMLImageElement>(null);
  const image = useQuery({
    queryKey: ["avatar", userId, own ? "self" : workspaceId],
    queryFn: async () => {
      try {
        const bytes = await apiDownload(
          own
            ? "/profile/avatar"
            : `/workspaces/${workspaceId}/members/${userId}/profile/avatar`,
        );
        return bytes.size ? bytes : null;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: !!userId && (own || !!workspaceId),
    staleTime: 60000,
  });
  useEffect(() => {
    if (!image.data) return;
    const next = URL.createObjectURL(image.data);
    if (element.current) element.current.src = next;
    return () => URL.revokeObjectURL(next);
  }, [image.data]);
  return image.data ? (
    <img ref={element} alt="" className="profile-avatar-image" />
  ) : null;
}
