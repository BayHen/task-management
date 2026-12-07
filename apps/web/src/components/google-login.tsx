"use client";
import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  authenticate,
  LogoutPendingError,
  StaleAuthOperation,
} from "@/lib/api";
import { Button } from "./ui/button";

type GoogleId = {
  initialize(options: {
    client_id: string;
    nonce: string;
    auto_select: boolean;
    callback: (response: { credential: string }) => void;
  }): void;
  renderButton(
    element: HTMLElement,
    options: {
      theme: string;
      size: string;
      text: string;
      locale: string;
      width: number;
    },
  ): void;
  cancel(): void;
};

const copy = {
  vi: {
    label: "Tiếp tục với Google",
    disabled: "Đăng nhập Google chưa được cấu hình.",
    loading: "Đang chuẩn bị đăng nhập Google…",
    busy: "Đang đăng nhập…",
    error: "Không đăng nhập được bằng Google. Vui lòng thử lại.",
    existing:
      "Email này đã có tài khoản. Hãy đăng nhập bằng mật khẩu hiện tại.",
    retry: "Thử lại Google",
    pending: "Hãy hoàn tất đăng xuất trước khi đăng nhập.",
    superseded: "Phiên đăng nhập đã thay đổi. Vui lòng thử lại.",
  },
  en: {
    label: "Continue with Google",
    disabled: "Google sign-in is not configured.",
    loading: "Preparing Google sign-in…",
    busy: "Signing in…",
    error: "Google sign-in failed. Please try again.",
    existing:
      "An account already uses this email. Sign in with your existing password.",
    retry: "Retry Google",
    pending: "Complete sign-out before signing in.",
    superseded: "Your sign-in changed. Please try again.",
  },
};

export function GoogleLogin({
  locale,
  dark,
  onSuccess,
}: {
  locale: "vi" | "en";
  dark: boolean;
  onSuccess: () => void;
}) {
  const t = copy[locale];
  const host = useRef<HTMLDivElement>(null);
  const success = useRef(onSuccess);
  useEffect(() => {
    success.current = onSuccess;
  }, [onSuccess]);
  const [loaded, setLoaded] = useState(false),
    [readyFor, setReadyFor] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const [config, setConfig] = useState<{ clientId: string | null } | null>(
    null,
  );
  const [configError, setConfigError] = useState(false);
  // Public provider configuration must survive the query-cache reset during sign-in.
  useEffect(() => {
    let active = true;
    api<{ clientId: string | null }>("/auth/google/config")
      .then((value) => {
        if (active) {
          setConfig(value);
          setConfigError(false);
        }
      })
      .catch(() => {
        if (active) setConfigError(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  const clientId = config?.clientId;
  const renderKey = `${clientId}:${locale}:${dark}:${attempt}`;
  const ready = readyFor === renderKey;
  useEffect(() => {
    if (!loaded || !clientId) return;
    const google = (
      window as Window & { google?: { accounts: { id: GoogleId } } }
    ).google?.accounts.id;
    if (!google) return;
    let active = true;
    let observer: ResizeObserver | undefined;
    api<{ nonce: string }>("/auth/google/challenge", {})
      .then(({ nonce }) => {
        if (!active || !host.current) return;
        google.initialize({
          client_id: clientId,
          nonce,
          auto_select: false,
          callback: (response) => {
            if (!active) return;
            setBusy(true);
            setError("");
            void authenticate("/auth/google", {
              credential: response.credential,
            })
              .then(() => {
                if (active) success.current();
              })
              .catch((cause) => {
                if (active)
                  setError(
                    cause instanceof LogoutPendingError
                      ? t.pending
                      : cause instanceof StaleAuthOperation
                        ? t.superseded
                        : cause instanceof ApiError && cause.status === 409
                          ? t.existing
                          : t.error,
                  );
              })
              .finally(() => {
                if (active) {
                  setBusy(false);
                  setReadyFor("");
                }
              });
          },
        });
        const renderButton = () => {
          if (!host.current || !active) return;
          host.current.replaceChildren();
          google.renderButton(host.current, {
            theme: dark ? "filled_black" : "outline",
            size: "large",
            text: "continue_with",
            locale,
            width: Math.min(
              400,
              host.current.parentElement?.clientWidth || 280,
            ),
          });
        };
        renderButton();
        observer = new ResizeObserver(renderButton);
        observer.observe(host.current.parentElement!);
        setReadyFor(renderKey);
      })
      .catch(() => {
        if (active) setError(t.error);
      });
    return () => {
      active = false;
      observer?.disconnect();
      google.cancel();
    };
  }, [
    loaded,
    clientId,
    locale,
    dark,
    attempt,
    renderKey,
    t.error,
    t.existing,
    t.pending,
    t.superseded,
  ]);
  return (
    <div className="google-login" aria-label={t.label}>
      {clientId && (
        <Script
          src="https://accounts.google.com/gsi/client"
          strategy="afterInteractive"
          onReady={() => setLoaded(true)}
          onError={() => setError(t.error)}
        />
      )}
      {!config && !configError ? (
        <p role="status">{t.loading}</p>
      ) : config?.clientId === null ? (
        <>
          <Button type="button" variant="outline" disabled>
            {t.label}
          </Button>
          <small>{t.disabled}</small>
        </>
      ) : (
        <>
          <div ref={host} hidden={busy || !ready} />
          {busy ? (
            <p role="status">{t.busy}</p>
          ) : !ready && !error && !configError ? (
            <p role="status">{t.loading}</p>
          ) : null}
          {(error || configError) && (
            <>
              <p role="alert">{error || t.error}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setError("");
                  if (!loaded && !configError) window.location.reload();
                  else setAttempt(attempt + 1);
                }}
              >
                {t.retry}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  );
}
