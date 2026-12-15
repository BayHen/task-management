"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AuthForm } from "@/components/auth-form";
import { ManagementShell } from "@/components/management-shell";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/core-form";
import {
  api,
  restore,
  StaleAuthOperation,
  logout,
  LogoutPendingError,
  ApiError,
} from "@/lib/api";
import { invitationToken } from "@/lib/form-schema";
import { usePreferences } from "@/lib/store";
import { coreDictionary, message } from "@/lib/core-dictionary";
export default function Page() {
  const router = useRouter();
  const client = useQueryClient();
  const { locale } = usePreferences();
  const t = coreDictionary[locale];
  const [token, setToken] = useState("");
  const [state, setState] = useState("loading");
  const [register, setRegister] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const fragment =
      new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
    history.replaceState(null, "", location.pathname);
    void Promise.resolve(fragment).then((value) => {
      if (value) setToken(value);
    });
  }, []);
  useEffect(() => {
    let active = true;
    restore()
      .then((ok) => {
        if (active) setState(ok ? "ready" : "login");
      })
      .catch((e) => {
        if (active && !(e instanceof StaleAuthOperation))
          setState(e instanceof LogoutPendingError ? "logout" : "error");
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  // The parent owns the transient invitation while inline auth forms mount/unmount.
  if (state === "login")
    return (
      <AuthForm
        key={String(register)}
        register={register}
        onSwitchMode={() => setRegister((v) => !v)}
        onSuccess={() => setState("ready")}
      />
    );
  if (state !== "ready")
    return (
      <main className="management-main">
        <h1>{t.invitations}</h1>
        <p role="status">
          {state === "loading"
            ? t.loading
            : state === "logout"
              ? t.pendingLogout
              : t.sessionUnavailable}
        </p>
        {state !== "loading" && (
          <Button
            onClick={async () => {
              if (state === "logout") {
                try {
                  await logout();
                  setState("login");
                } catch {
                  setState("logout");
                }
              } else setAttempt((v) => v + 1);
            }}
          >
            {t.retry}
          </Button>
        )}
      </main>
    );
  return (
    <ManagementShell title="invitations">
      {({ t }) => (
        <form
          className="core-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const result = await api<{ workspaceId: string }>(
                "/invitations/accept",
                { token },
              );
              setToken("");
              await client.invalidateQueries({ queryKey: ["workspaces"] });
              router.push(`/workspaces/${result.workspaceId}/projects`);
            } catch (e) {
              const status = e instanceof ApiError ? e.status : 0;
              setError(
                status === 400
                  ? t.invitationInvalid
                  : status === 409
                    ? t.invitationMember
                    : message(t, e),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <p>{t.invitationHelp}</p>
          <Field label={t.token} name="token">
            <input
              name="token"
              required
              minLength={32}
              maxLength={2048}
              value={token}
              onChange={(e) => setToken(invitationToken(e.target.value))}
              autoComplete="off"
            />
          </Field>
          {error && <p role="alert">{error}</p>}
          <Button disabled={busy}>{busy ? t.loading : t.accept}</Button>
        </form>
      )}
    </ManagementShell>
  );
}
