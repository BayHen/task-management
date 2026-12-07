"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { AccountPreferences, AccountProfile, profileText } from "@/lib/profile";
import { usePreferences } from "@/lib/store";
import { coreDictionary, message } from "@/lib/core-dictionary";
import { Button } from "./ui/button";

export function AccountPreferencesForm({
  user,
  wid,
}: {
  user: AccountProfile;
  wid: string;
}) {
  const { locale } = usePreferences();
  const p = profileText[locale];
  const t = coreDictionary[locale];
  const client = useQueryClient();
  const [form, setForm] = useState({
    ...user.preferences,
    ...(!user.preferencesSaved
      ? {
          locale: usePreferences.getState().locale,
          theme: usePreferences.getState().theme,
        }
      : {}),
  });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const base = `/workspaces/${wid}/notifications`;
  const notification = useQuery({
    queryKey: ["notification-preferences"],
    queryFn: () =>
      api<{
        inApp: boolean;
        email: boolean;
        zalo: boolean;
        categories?: Record<string, boolean>;
      }>(`${base}/preferences`),
    enabled: !!wid,
  });
  const providers = useQuery({
    queryKey: ["notification-providers"],
    queryFn: () => api<{ email: boolean }>(`${base}/providers`),
    enabled: !!wid,
  });
  const options = {
    locale: [
      ["vi", "Tiếng Việt"],
      ["en", "English"],
    ],
    theme: [
      ["light", p.light],
      ["dark", p.dark],
      ["system", p.system],
    ],
    dateFormat: ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"].map((v) => [v, v]),
    timeFormat: [
      ["12", "12h"],
      ["24", "24h"],
    ],
    firstDayOfWeek: [
      ["monday", p.monday],
      ["sunday", p.sunday],
    ],
  };
  return (
    <section>
      <h2>{p.preferences}</h2>
      <form
        className="core-form profile-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setFeedback("");
          try {
            const next = await api<AccountPreferences>(
              "/profile/preferences",
              form,
              true,
              "PATCH",
            );
            client.setQueryData<AccountProfile>(["profile"], (old) =>
              old ? { ...old, preferences: next, preferencesSaved: true } : old,
            );
            setFeedback(p.saved);
          } catch (cause) {
            setFeedback(message(t, cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          {Object.entries(options).map(([key, values]) => (
            <label className="core-field" key={key}>
              {p[key as keyof typeof options]}
              <select
                aria-label={p[key as keyof typeof options]}
                value={form[key as keyof AccountPreferences]}
                onChange={(e) =>
                  setForm((old) => ({ ...old, [key]: e.target.value }))
                }
              >
                {values.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="core-field">
            {p.timezone}
            <input
              required
              maxLength={80}
              value={form.timezone}
              onChange={(e) =>
                setForm((old) => ({ ...old, timezone: e.target.value }))
              }
              list="profile-timezones"
            />
            <datalist id="profile-timezones">
              {Intl.supportedValuesOf("timeZone").map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
          </label>
          <Button>{t.save}</Button>
        </fieldset>
      </form>
      {wid && (
        <section>
          <h2>{p.notifications}</h2>
          {notification.error || providers.error ? (
            <p role="alert">
              {t.error}
              <Button
                onClick={() => {
                  void notification.refetch();
                  void providers.refetch();
                }}
              >
                {t.retry}
              </Button>
            </p>
          ) : !notification.data || !providers.data ? (
            <p>{t.loading}</p>
          ) : (
            (["inApp", "email"] as const).map((key) => (
              <label className="core-inline-check" key={key}>
                <input
                  type="checkbox"
                  checked={notification.data[key]}
                  disabled={busy || (key === "email" && !providers.data.email)}
                  onChange={async (e) => {
                    setBusy(true);
                    setFeedback("");
                    try {
                      await api(
                        `${base}/preferences`,
                        {
                          inApp: notification.data.inApp,
                          email: notification.data.email,
                          zalo: notification.data.zalo,
                          [key]: e.target.checked,
                        },
                        true,
                        "PATCH",
                      );
                      await notification.refetch();
                      setFeedback(p.saved);
                    } catch (cause) {
                      setFeedback(message(t, cause));
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
                {p[key]}
                {key === "email" &&
                  !providers.data.email &&
                  ` (${p.unavailable})`}
              </label>
            ))
          )}
        </section>
      )}
      {notification.data && (
        <div className="core-form">
          {(
            [
              [
                "assignment",
                locale === "vi" ? "Giao công việc" : "Task assignment",
              ],
              [
                "status",
                locale === "vi" ? "Thay đổi trạng thái" : "Task status changes",
              ],
              ["mentions", locale === "vi" ? "Nhắc đến tôi" : "Mentions"],
              ["comments", locale === "vi" ? "Bình luận" : "Comments"],
              [
                "reminders",
                locale === "vi" ? "Nhắc hạn chót" : "Due date reminders",
              ],
              [
                "projects",
                locale === "vi" ? "Cập nhật dự án" : "Project updates",
              ],
            ] as const
          ).map(([key, label]) => (
            <label className="core-inline-check" key={key}>
              <input
                type="checkbox"
                checked={notification.data.categories?.[key] !== false}
                disabled={busy}
                onChange={async (e) => {
                  setBusy(true);
                  setFeedback("");
                  try {
                    await api(
                      `${base}/preferences`,
                      {
                        inApp: notification.data.inApp,
                        email: notification.data.email,
                        zalo: notification.data.zalo,
                        categories: {
                          ...notification.data.categories,
                          [key]: e.target.checked,
                        },
                      },
                      true,
                      "PATCH",
                    );
                    await notification.refetch();
                    setFeedback(p.saved);
                  } catch (cause) {
                    setFeedback(message(t, cause));
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              {label}
            </label>
          ))}
        </div>
      )}
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}
type Session = {
  id: string;
  createdAt: string;
  expiresAt: string;
  current: boolean;
};
export function AccountSecurity({ user }: { user: AccountProfile }) {
  const { locale } = usePreferences();
  const p = profileText[locale];
  const t = coreDictionary[locale];
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const sessions = useQuery({
    queryKey: ["account-sessions"],
    queryFn: () => api<Session[]>("/auth/sessions"),
  });
  async function action(path: string, body: unknown) {
    setBusy(true);
    setFeedback("");
    try {
      await api(path, body);
      await sessions.refetch();
      setFeedback(p.saved);
      return true;
    } catch (cause) {
      setFeedback(message(t, cause));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2>{p.security}</h2>
      {user.providers.length > 0 && <p>{user.providers.join(", ")}</p>}
      {user.hasPassword ? (
        <>
          <form
            className="core-form profile-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const data = new FormData(form);
              if (
                await action("/profile/password", {
                  currentPassword: data.get("currentPassword"),
                  password: data.get("password"),
                })
              )
                form.reset();
            }}
          >
            <fieldset disabled={busy}>
              <label className="core-field">
                {p.currentPassword}
                <input
                  name="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={128}
                />
              </label>
              <label className="core-field">
                {p.newPassword}
                <input
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  maxLength={128}
                />
              </label>
              <Button>{p.changePassword}</Button>
            </fieldset>
          </form>
          <form
            className="core-form profile-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              if (
                await action("/profile/sessions/revoke-others", {
                  currentPassword: new FormData(form).get("currentPassword"),
                })
              )
                form.reset();
            }}
          >
            <label className="core-field">
              {p.currentPassword}
              <input
                name="currentPassword"
                type="password"
                autoComplete="current-password"
                required
                maxLength={128}
                disabled={busy}
              />
            </label>
            <Button disabled={busy} variant="outline">
              {p.revokeOthers}
            </Button>
          </form>
        </>
      ) : (
        <p>{p.oauth}</p>
      )}
      <h2>{p.sessions}</h2>
      {sessions.isPending ? (
        <p>{t.loading}</p>
      ) : sessions.error ? (
        <p role="alert">
          {message(t, sessions.error)}
          <Button onClick={() => void sessions.refetch()}>{t.retry}</Button>
        </p>
      ) : (
        <ul className="profile-session-list">
          {sessions.data.map((s) => (
            <li key={s.id}>
              <span>
                {new Date(s.createdAt).toLocaleString(locale)}
                {s.current && ` · ${p.currentSession}`}
              </span>
              <Button
                variant="outline"
                disabled={busy || s.current}
                onClick={() => void action(`/auth/sessions/${s.id}/revoke`, {})}
              >
                {p.revoke}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}
