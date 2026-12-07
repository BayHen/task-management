"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { AccountProfile, ProfileFields, profileText } from "@/lib/profile";
import { usePreferences } from "@/lib/store";
import { coreDictionary, message } from "@/lib/core-dictionary";
import { ManagementShell } from "./management-shell";
import { Avatar, Skeleton } from "./ui/patterns";
import { Button } from "./ui/button";
import { AvatarEditor } from "./avatar-editor";
import { AccountPreferencesForm, AccountSecurity } from "./account-settings";
import { ProfileWork } from "./profile-work";

export function AccountPage({ section = "overview" }: { section?: string }) {
  return (
    <ManagementShell title="overview">
      {(ctx) => (
        <AccountContent
          key={`${ctx.userId}:${ctx.wid}`}
          wid={ctx.wid}
          section={section}
        />
      )}
    </ManagementShell>
  );
}
function AccountContent({ wid, section }: { wid: string; section: string }) {
  const { locale } = usePreferences();
  const p = profileText[locale];
  const t = coreDictionary[locale];
  const pathname = usePathname();
  const account = useQuery({
    queryKey: ["profile"],
    queryFn: () => api<AccountProfile>("/profile"),
  });
  if (account.isPending) return <Skeleton label={t.loading} />;
  if (account.error)
    return (
      <p role="alert">
        {message(t, account.error)}{" "}
        <Button onClick={() => void account.refetch()}>{t.retry}</Button>
      </p>
    );
  const user = account.data;
  const fields = [
    user.profile.jobTitle,
    user.profile.department,
    user.profile.biography,
    user.profile.location,
    user.profile.website,
    user.avatarVersion,
  ];
  const completion = Math.round(
    (fields.filter(Boolean).length / fields.length) * 100,
  );
  return (
    <div className="account-page">
      <header className="profile-header">
        <div className="profile-large-avatar">
          <Avatar name={user.name} userId={user.id} own />
        </div>
        <div>
          <h1>{user.name}</h1>
          <p>
            {[user.profile.jobTitle, user.profile.department]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <span>
            {p[user.profile.availability]}
            {user.profile.statusMessage && ` · ${user.profile.statusMessage}`}
          </span>
        </div>
        <Link className="profile-edit-link" href="/profile/settings">
          {p.edit}
        </Link>
      </header>
      <nav className="profile-nav" aria-label={p.profile}>
        {(
          [
            ["overview", "/profile"],
            ["recent", "/profile/recent"],
            ["tasks", "/profile/tasks"],
            ["projects", "/profile/projects"],
            ["activity", "/profile/activity"],
            ["settings", "/profile/settings"],
            ["preferences", "/profile/preferences"],
            ["security", "/profile/security"],
          ] as const
        ).map(([key, href]) => (
          <Link
            key={key}
            href={href}
            aria-current={pathname === href ? "page" : undefined}
          >
            {p[key]}
          </Link>
        ))}
      </nav>
      {section === "settings" ? (
        <ProfileEditor user={user} />
      ) : section === "preferences" || section === "appearance" ? (
        <AccountPreferencesForm user={user} wid={wid} />
      ) : section === "security" ? (
        <AccountSecurity user={user} />
      ) : (
        <>
          {section === "overview" && (
            <section className="profile-about">
              <h2>{p.overview}</h2>
              <p>{user.profile.biography || t.empty}</p>
              <p>{user.profile.location}</p>
              {user.profile.website && (
                <a href={user.profile.website} target="_blank" rel="noreferrer">
                  {user.profile.website}
                </a>
              )}
              <label>
                {p.completion}: {completion}%
                <progress max={100} value={completion} />
              </label>
            </section>
          )}
          {wid ? (
            <ProfileWork wid={wid} section={section} user={user} />
          ) : (
            <p>{t.empty}</p>
          )}
        </>
      )}
    </div>
  );
}
function ProfileEditor({ user }: { user: AccountProfile }) {
  const { locale } = usePreferences();
  const p = profileText[locale];
  const t = coreDictionary[locale];
  const client = useQueryClient();
  const initial = { name: user.name, ...user.profile };
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    const navigate = (event: MouseEvent) => {
      const anchor =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (anchor && !window.confirm(p.unsaved)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("click", navigate, true);
    return () => {
      window.removeEventListener("beforeunload", handler);
      document.removeEventListener("click", navigate, true);
    };
  }, [dirty, p.unsaved]);
  function change<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K],
  ) {
    setForm((old) => ({ ...old, [key]: value }));
    setFeedback("");
  }
  return (
    <section>
      <h2>{p.settings}</h2>
      <AvatarEditor userId={user.id} name={user.name} />
      <p>{user.email}</p>
      <form
        className="core-form profile-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setFeedback("");
          try {
            const next = await api<AccountProfile>(
              "/profile",
              form,
              true,
              "PATCH",
            );
            client.setQueryData(["profile"], next);
            await client.invalidateQueries({ queryKey: ["me"] });
            setFeedback(p.saved);
          } catch (cause) {
            setFeedback(message(t, cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          {(
            [
              ["name", 80],
              ["jobTitle", 100],
              ["department", 100],
              ["location", 120],
              ["phone", 40],
              ["website", 500],
              ["statusMessage", 120],
            ] as const
          ).map(([key, max]) => (
            <label className="core-field" key={key}>
              {p[key]}
              <input
                name={key}
                value={form[key]}
                required={key === "name"}
                type={
                  key === "website" ? "url" : key === "phone" ? "tel" : "text"
                }
                maxLength={max}
                onChange={(e) => change(key, e.target.value)}
              />
            </label>
          ))}
          <label className="core-field">
            {p.biography}
            <textarea
              name="biography"
              value={form.biography}
              maxLength={2000}
              onChange={(e) => change("biography", e.target.value)}
            />
          </label>
          <label className="core-field">
            {p.availability}
            <select
              value={form.availability}
              onChange={(e) =>
                change(
                  "availability",
                  e.target.value as ProfileFields["availability"],
                )
              }
            >
              {(["AVAILABLE", "BUSY", "AWAY", "DND", "OFFLINE"] as const).map(
                (s) => (
                  <option key={s} value={s}>
                    {p[s]}
                  </option>
                ),
              )}
            </select>
          </label>
          <label className="core-field">
            {p.statusExpiresAt}
            <input
              type="datetime-local"
              value={
                form.statusExpiresAt
                  ? new Date(
                      new Date(form.statusExpiresAt).getTime() -
                        new Date(form.statusExpiresAt).getTimezoneOffset() *
                          60000,
                    )
                      .toISOString()
                      .slice(0, 16)
                  : ""
              }
              onChange={(e) =>
                change(
                  "statusExpiresAt",
                  e.target.value
                    ? new Date(e.target.value).toISOString()
                    : null,
                )
              }
            />
          </label>
          {(
            [
              "shareBiography",
              "shareLocation",
              "shareProfessional",
              "shareContact",
            ] as const
          ).map((key) => (
            <label className="core-inline-check" key={key}>
              <input
                type="checkbox"
                checked={form[key]}
                onChange={(e) => change(key, e.target.checked)}
              />
              {p[key]}
            </label>
          ))}
          <div className="core-actions">
            <Button disabled={!dirty}>{t.save}</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setForm(initial);
                setFeedback("");
              }}
            >
              {t.cancel}
            </Button>
          </div>
        </fieldset>
        {dirty && <p role="status">{p.unsaved}</p>}
        {feedback && <p role="status">{feedback}</p>}
      </form>
    </section>
  );
}
