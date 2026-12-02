"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Globe, Moon, Sun, Layers } from "lucide-react";
import { Button } from "./ui/button";
import { FlowArt } from "./flow-art";
import { usePreferences } from "@/lib/store";
import { coreDictionary } from "@/lib/core-dictionary";
import { dictionary } from "@/lib/dictionary";
import { ApiError, clearRecoveredAuth } from "@/lib/api";
import {
  recoveryRequest,
  recoveryFormSchema,
  RecoveryFields,
} from "@/lib/recovery";
export function RecoveryForm({ reset = false }: { reset?: boolean }) {
  const { locale, setLocale, dark, toggleTheme } = usePreferences();
  const t = coreDictionary[locale],
    a = dictionary[locale];
  const [token, setToken] = useState<string | null>(null);
  const captured = useRef(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<
    "accepted" | "unavailable" | "reset" | null
  >(null);
  const {
    register,
    handleSubmit,
    reset: clearFields,
    formState: { errors, isSubmitting },
  } = useForm<RecoveryFields>({
    resolver: zodResolver(recoveryFormSchema(reset)),
  });
  useEffect(() => {
    if (!reset) return;
    const capture = () => {
      if (!location.hash && captured.current) return;
      captured.current = true;
      const value =
        new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
      history.replaceState(null, "", location.pathname);
      void Promise.resolve().then(() => {
        clearFields();
        setError("");
        setResult(null);
        setToken(/^[A-Za-z0-9_-]{64}$/.test(value) ? value : "");
      });
    };
    capture();
    window.addEventListener("hashchange", capture);
    return () => window.removeEventListener("hashchange", capture);
  }, [reset, clearFields]);
  async function submit(values: RecoveryFields) {
    setError("");
    try {
      if (reset) {
        if (!token) {
          setError(t.invalidReset);
          return;
        }
        await recoveryRequest("/auth/reset-password", {
          token,
          password: values.password,
        });
        setToken("");
        clearFields();
        await clearRecoveredAuth();
        setResult("reset");
      } else {
        const response = await recoveryRequest("/auth/forgot-password", {
          email: values.email,
        });
        setResult(response?.emailAvailable ? "accepted" : "unavailable");
      }
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 429
          ? a.rateLimited
          : e instanceof ApiError && e.status === 400 && reset
            ? t.invalidReset
            : a.networkError,
      );
    }
  }
  return (
    <div className="auth-layout">
      <aside className="auth-story">
        <Link href="/" className="brand">
          <span className="brand-mark">
            <Layers size={23} />
          </span>
          TaskFlow<span className="brand-period">.</span>
        </Link>
        <div className="auth-poster">
          <h2>{t.recoveryTitle}</h2>
          <p>{t.recoveryHelp}</p>
          <FlowArt />
        </div>
      </aside>
      <main className="auth-main">
        <div className="auth-tools">
          <Button
            variant="ghost"
            aria-label={a.language}
            onClick={() => setLocale(locale === "vi" ? "en" : "vi")}
          >
            <Globe size={17} />
            {locale.toUpperCase()}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={a.theme}
            onClick={toggleTheme}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </Button>
        </div>
        <form className="auth-form" onSubmit={handleSubmit(submit)}>
          <div className="form-intro">
            <span className="auth-welcome">TASKFLOW</span>
            <h1>{reset ? t.resetTitle : t.recoveryTitle}</h1>
            <p>{reset ? t.resetHelp : t.recoveryHelp}</p>
          </div>
          {result ? (
            <p role="status">
              {result === "reset"
                ? t.resetSuccess
                : result === "accepted"
                  ? t.recoveryAccepted
                  : t.recoveryUnavailable}
            </p>
          ) : reset ? (
            token === null ? (
              <p role="status">{t.loading}</p>
            ) : !token ? (
              <p role="alert">{t.invalidReset}</p>
            ) : (
              <>
                <label htmlFor="password">{a.password}</label>
                <input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                  aria-invalid={!!errors.password}
                  aria-describedby="password-help"
                  {...register("password")}
                />
                <small id="password-help" className="form-hint">
                  {a.passwordHint}
                </small>
                {errors.password && <p role="alert">{a.invalidPassword}</p>}
                <label htmlFor="confirmation">{t.confirmPassword}</label>
                <input
                  id="confirmation"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                  aria-invalid={!!errors.confirmation}
                  aria-describedby={
                    errors.confirmation ? "confirmation-error" : undefined
                  }
                  {...register("confirmation")}
                />
                {errors.confirmation && (
                  <p id="confirmation-error" role="alert">
                    {t.passwordMismatch}
                  </p>
                )}
              </>
            )
          ) : (
            <>
              <label htmlFor="email">{a.email}</label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                aria-invalid={!!errors.email}
                aria-describedby={errors.email ? "email-error" : undefined}
                {...register("email")}
              />
              {errors.email && (
                <p id="email-error" role="alert">
                  {a.invalidEmail}
                </p>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="error-message">
              {error}
            </p>
          )}
          {!result && (!reset || !!token) && (
            <Button
              type="submit"
              className="auth-submit"
              disabled={isSubmitting}
            >
              {isSubmitting ? a.working : reset ? t.resetPassword : t.sendReset}
            </Button>
          )}
          {reset && result !== "reset" && (
            <Link className="auth-switch" href="/forgot-password">
              {t.sendReset}
            </Link>
          )}
          {result === "unavailable" && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setResult(null)}
            >
              {t.retry}
            </Button>
          )}
          <Link className="auth-switch" href="/login">
            {t.backToLogin}
          </Link>
        </form>
      </main>
    </div>
  );
}
