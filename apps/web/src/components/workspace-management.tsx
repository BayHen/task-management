"use client";
import { useHref } from "@/lib/route-path";
import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { message } from "@/lib/core-dictionary";
import { displayDate } from "@/lib/core-types";
import { usePreferences } from "@/lib/store";
import {
  ManagementShell,
  ManagementContext,
  Membership,
} from "./management-shell";
import { CoreDialog, Field } from "./core-form";
import { Button } from "./ui/button";
import { Avatar } from "./ui/patterns";
type Member = {
  userId: string;
  role: string;
  user: { id: string; name: string; email?: string };
};
type Invitation = {
  id: string;
  email: string;
  role: string;
  deliveryStatus: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
};
export function WorkspaceIndex() {
  return (
    <ManagementShell title="workspaces">
      {(ctx) => <WorkspaceList {...ctx} />}
    </ManagementShell>
  );
}
function WorkspaceList({ t }: ManagementContext) {
  const client = useQueryClient();
  const toHref = useHref();
  const list = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api<Membership[]>("/workspaces"),
  });
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <div className="core-toolbar">
        <Button
          onClick={() => {
            setError("");
            setOpen(true);
          }}
        >
          {t.createWorkspace}
        </Button>
      </div>
      <div className="workspace-grid">
        {list.data?.map((m) => (
          <Link
            className="workspace-tile"
            href={toHref(`/workspaces/${m.workspace.id}/settings`)}
            key={m.workspace.id}
          >
            <span className="workspace-initial">
              {m.workspace.name.slice(0, 1)}
            </span>
            <h2>{m.workspace.name}</h2>
            <p>{t[m.role as "OWNER"]}</p>
            <span>↗</span>
          </Link>
        ))}
      </div>
      {open && (
        <CoreDialog
          title={t.createWorkspace}
          t={t}
          onClose={() => setOpen(false)}
        >
          <form
            className="core-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const data = Object.fromEntries(new FormData(e.currentTarget));
              setBusy(true);
              setError("");
              try {
                await api("/workspaces", data);
                await client.invalidateQueries({ queryKey: ["workspaces"] });
                setOpen(false);
              } catch (e) {
                setError(message(t, e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label={t.name} name="name" required maxLength={120} />
            <Field
              label={t.description}
              name="description"
              type="textarea"
              maxLength={5000}
            />
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{busy ? t.loading : t.create}</Button>
          </form>
        </CoreDialog>
      )}
    </>
  );
}
export function WorkspaceSettings({ workspaceId }: { workspaceId: string }) {
  return (
    <ManagementShell workspaceId={workspaceId} title="settings">
      {(ctx) => <SettingsContent key={ctx.wid} {...ctx} />}
    </ManagementShell>
  );
}
function SettingsContent({ wid, role, userId, t }: ManagementContext) {
  const locale = usePreferences((state) => state.locale);
  const client = useQueryClient();
  const toHref = useHref();
  const base = `/workspaces/${wid}`;
  const manage = role === "OWNER" || role === "MANAGER";
  const settings = useQuery({
    queryKey: ["workspace-settings", wid],
    queryFn: () => api<{ name: string; description: string }>(base),
  });
  const members = useQuery({
    queryKey: ["members", wid],
    queryFn: () => api<Member[]>(base + "/members"),
  });
  const invites = useQuery({
    queryKey: ["invitations", wid],
    queryFn: () => api<Invitation[]>(base + "/invitations"),
    enabled: manage,
  });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState(false);
  const [link, setLink] = useState("");
  const [confirm, setConfirm] = useState<{
    text: string;
    run: () => Promise<unknown>;
  } | null>(null);
  async function run(
    path: string,
    body?: unknown,
    method?: "PATCH" | "DELETE",
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ link?: string }>(path, body, true, method);
      setInvite(false);
      if (result?.link) setLink(result.link);
      await client.invalidateQueries();
      setNotice(t.success);
      setInvite(false);
      setConfirm(null);
      return true;
    } catch (e) {
      setError(message(t, e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (settings.isPending || members.isPending)
    return <p role="status">{t.loading}</p>;
  if (settings.error || members.error)
    return (
      <p role="alert">
        {message(t, settings.error ?? members.error)}
        <Button
          onClick={() => {
            void settings.refetch();
            void members.refetch();
          }}
        >
          {t.retry}
        </Button>
      </p>
    );
  return (
    <>
      {error && !invite && !confirm && (
        <p className="core-alert" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <section className="core-section">
        <h2>{t.settings}</h2>
        <form
          key={settings.dataUpdatedAt}
          className="core-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              base,
              Object.fromEntries(new FormData(e.currentTarget)),
              "PATCH",
            );
          }}
        >
          <Field
            label={t.name}
            name="name"
            value={settings.data!.name}
            readOnly={!manage}
            required
            maxLength={120}
          />
          <Field
            label={t.description}
            name="description"
            type="textarea"
            value={settings.data!.description}
            readOnly={!manage}
            maxLength={5000}
          />
          {manage ? (
            <Button disabled={busy}>{t.save}</Button>
          ) : (
            <p>{t.readOnly}</p>
          )}
        </form>
      </section>
      <section className="core-section">
        <div className="section-heading">
          <h2>{t.members}</h2>
          {manage && (
            <Button
              onClick={() => {
                setError("");
                setInvite(true);
              }}
            >
              {t.invite}
            </Button>
          )}
        </div>
        <div className="core-rows">
          {members.data?.map((m) => (
            <div className="member-row" key={m.userId}>
              <div>
                <Link href={toHref(`/workspaces/${wid}/members/${m.userId}`)}>
                  <Avatar
                    name={m.user.name}
                    userId={m.userId}
                    workspaceId={wid}
                  />{" "}
                  <strong>{m.user.name}</strong>
                </Link>
                {m.user.email && <small>{m.user.email}</small>}
              </div>
              <span className="core-badge">{t[m.role as "OWNER"]}</span>
              {manage &&
                m.role !== "OWNER" &&
                (role === "OWNER" || m.role !== "MANAGER") && (
                  <>
                    <select
                      aria-label={`${t.role}: ${m.user.name}`}
                      value={m.role}
                      disabled={busy}
                      onChange={(e) =>
                        void run(
                          base + `/members/${m.userId}`,
                          { role: e.target.value },
                          "PATCH",
                        )
                      }
                    >
                      {(role === "OWNER"
                        ? ["MANAGER", "MEMBER", "VIEWER"]
                        : ["MEMBER", "VIEWER"]
                      ).map((r) => (
                        <option key={r} value={r}>
                          {t[r as "OWNER"]}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        setConfirm({
                          text: t.confirmRemove,
                          run: () =>
                            run(
                              base + `/members/${m.userId}`,
                              undefined,
                              "DELETE",
                            ),
                        })
                      }
                    >
                      {t.remove}
                    </Button>
                  </>
                )}
              {role === "OWNER" &&
                m.userId !== userId &&
                m.role !== "VIEWER" && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      setConfirm({
                        text: t.confirmTransfer,
                        run: () =>
                          run(base + "/transfer-ownership", {
                            userId: m.userId,
                          }),
                      })
                    }
                  >
                    {t.transfer}
                  </Button>
                )}
            </div>
          ))}
        </div>
        {role !== "OWNER" && (
          <Button
            variant="outline"
            onClick={() =>
              setConfirm({
                text: t.confirmLeave,
                run: () => run(base + "/leave", {}),
              })
            }
          >
            {t.leave}
          </Button>
        )}
      </section>
      {manage && (
        <section className="core-section">
          <h2>{t.invitations}</h2>
          {invites.isPending ? (
            <p>{t.loading}</p>
          ) : invites.error ? (
            <p role="alert">
              {message(t, invites.error)}
              <Button onClick={() => void invites.refetch()}>{t.retry}</Button>
            </p>
          ) : !invites.data?.length ? (
            <p>{t.empty}</p>
          ) : (
            invites.data.map((i) => (
              <div className="member-row" key={i.id}>
                <div>
                  <strong>{i.email}</strong>
                  <small>
                    {t[i.role as "OWNER"]} · {t.invitationExpires}:{" "}
                    <time dateTime={i.expiresAt}>
                      {displayDate(i.expiresAt, locale)}
                    </time>
                  </small>
                </div>
                <span>
                  {i.acceptedAt
                    ? t.accepted
                    : i.revokedAt
                      ? t.revoked
                      : new Date(i.expiresAt) <= new Date()
                        ? t.expired
                        : ["FAILED", "BOUNCED", "COMPLAINED"].includes(
                              i.deliveryStatus,
                            )
                          ? t.failed
                          : i.deliveryStatus === "DELIVERED"
                            ? t.emailDelivered
                            : i.deliveryStatus === "PENDING"
                              ? t.emailQueued
                              : i.deliveryStatus === "DELAYED"
                                ? t.emailDelayed
                                : ["ACCEPTED_BY_PROVIDER", "SENT"].includes(
                                      i.deliveryStatus,
                                    )
                                  ? t.providerAccepted
                                  : t.manual}
                </span>
                {!i.revokedAt &&
                  !i.acceptedAt &&
                  (role === "OWNER" || i.role !== "MANAGER") && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(base + `/invitations/${i.id}/revoke`, {})
                      }
                    >
                      {t.revoke}
                    </Button>
                  )}
              </div>
            ))
          )}
        </section>
      )}
      {invite && (
        <CoreDialog title={t.invite} t={t} onClose={() => setInvite(false)}>
          <form
            className="core-form"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                base + "/invitations",
                Object.fromEntries(new FormData(e.currentTarget)),
              );
            }}
          >
            <Field label={t.email} name="email" type="email" required />
            <Field label={t.role} name="role">
              <select name="role" defaultValue="MEMBER">
                {(role === "OWNER"
                  ? ["MANAGER", "MEMBER", "VIEWER"]
                  : ["MEMBER", "VIEWER"]
                ).map((r) => (
                  <option key={r} value={r}>
                    {t[r as "OWNER"]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t.delivery} name="delivery">
              <select name="delivery">
                <option value="MANUAL">{t.manual}</option>
                <option value="EMAIL">{t.resend}</option>
              </select>
            </Field>
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>{busy ? t.loading : t.invite}</Button>
          </form>
        </CoreDialog>
      )}
      {link && (
        <CoreDialog title={t.manual} t={t} onClose={() => setLink("")}>
          <p>{t.copyHelp}</p>
          <textarea aria-label={t.token} readOnly value={link} />
        </CoreDialog>
      )}
      {confirm && (
        <CoreDialog title={t.confirm} t={t} onClose={() => setConfirm(null)}>
          <p>{confirm.text}</p>
          {error && <p role="alert">{error}</p>}
          <Button disabled={busy} onClick={() => void confirm.run()}>
            {t.confirm}
          </Button>
        </CoreDialog>
      )}
    </>
  );
}
