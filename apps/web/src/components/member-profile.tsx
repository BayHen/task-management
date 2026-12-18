"use client";
import { useHref } from "@/lib/route-path";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ProfileFields, profileText } from "@/lib/profile";
import { usePreferences } from "@/lib/store";
import { message } from "@/lib/core-dictionary";
import { ManagementShell } from "./management-shell";
import { Avatar } from "./ui/patterns";
import { Button } from "./ui/button";
import { useState } from "react";
import { activityLabels } from "./task-activity";
type Member = {
  id: string;
  name: string;
  role: string;
  profile: Partial<ProfileFields>;
  projects: { id: string; name: string }[];
  tasks: { id: string; title: string; projectId: string }[];
};
export function MemberProfile({ wid, uid }: { wid: string; uid: string }) {
  return (
    <ManagementShell workspaceId={wid} title="overview">
      {(ctx) => (
        <MemberContent key={`${wid}:${uid}`} wid={wid} uid={uid} t={ctx.t} />
      )}
    </ManagementShell>
  );
}
function MemberContent({
  wid,
  uid,
  t,
}: {
  wid: string;
  uid: string;
  t: import("@/lib/core-dictionary").CoreText;
}) {
  const { locale } = usePreferences();
  const toHref = useHref();
  const p = profileText[locale];
  const [page, setPage] = useState(1);
  const member = useQuery({
    queryKey: ["member-profile", wid, uid],
    queryFn: () => api<Member>(`/workspaces/${wid}/members/${uid}/profile`),
  });
  const activity = useQuery({
    queryKey: ["member-profile-activity", wid, uid, page],
    queryFn: () =>
      api<{
        items: {
          id: string;
          name: string;
          action: string;
          projectId: string;
          resourceId: string;
          kind: string;
        }[];
        hasMore: boolean;
      }>(`/workspaces/${wid}/members/${uid}/profile/activity?page=${page}`),
    enabled: !!member.data,
  });
  if (member.isPending) return <p role="status">{t.loading}</p>;
  if (member.error)
    return (
      <p role="alert">
        {message(t, member.error)}
        <Button onClick={() => void member.refetch()}>{t.retry}</Button>
      </p>
    );
  const user = member.data;
  return (
    <article className="account-page">
      <header className="profile-header">
        <div className="profile-large-avatar">
          <Avatar name={user.name} userId={uid} workspaceId={wid} />
        </div>
        <div>
          <h1>{user.name}</h1>
          <p>
            {[user.profile.jobTitle, user.profile.department]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p>{t[user.role as keyof typeof t] ?? user.role}</p>
          <p>
            {user.profile.availability && p[user.profile.availability]}{" "}
            {user.profile.statusMessage}
          </p>
        </div>
      </header>
      <section className="profile-about">
        <h2>{p.overview}</h2>
        <p>{user.profile.biography || t.empty}</p>
        {user.profile.location && <p>{user.profile.location}</p>}
        {user.profile.phone && <p>{user.profile.phone}</p>}
        {user.profile.website && (
          <a href={user.profile.website} rel="noreferrer" target="_blank">
            {user.profile.website}
          </a>
        )}
      </section>
      <h2>{p.projects}</h2>
      {user.projects.length ? (
        user.projects.map((project) => (
          <p key={project.id}>
            <Link href={toHref(`/workspaces/${wid}/projects/${project.id}`)}>
              {project.name}
            </Link>
          </p>
        ))
      ) : (
        <p>{t.empty}</p>
      )}
      <h2>{p.tasks}</h2>
      {user.tasks.length ? (
        user.tasks.map((task) => (
          <p key={task.id}>
            <Link
              href={toHref(
                `/workspaces/${wid}/projects/${task.projectId}/tasks/${task.id}`,
              )}
            >
              {task.title}
            </Link>
          </p>
        ))
      ) : (
        <p>{t.empty}</p>
      )}
      <h2>{p.activity}</h2>
      {activity.isPending ? (
        <p role="status">{t.loading}</p>
      ) : activity.error ? (
        <p role="alert">
          {message(t, activity.error)}
          <Button onClick={() => void activity.refetch()}>{t.retry}</Button>
        </p>
      ) : activity.data.items.length ? (
        activity.data.items.map((item) => (
          <p key={item.id}>
            {activityLabels[locale]?.[item.action] ?? item.action} ·{" "}
            <Link
              href={toHref(
                `/workspaces/${wid}/projects/${item.projectId}${item.kind === "task" ? `/tasks/${item.resourceId}` : ""}`,
              )}
            >
              {item.name}
            </Link>
          </p>
        ))
      ) : (
        <p>{t.empty}</p>
      )}
      <div className="core-pager">
        <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
          {t.previous}
        </Button>
        <span>{page}</span>
        <Button
          disabled={!activity.data?.hasMore}
          onClick={() => setPage(page + 1)}
        >
          {t.next}
        </Button>
      </div>
    </article>
  );
}
