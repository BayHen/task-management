"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { authFormSchema, type AuthFields } from "@/lib/form-schema";
import {
  Layers,
  Globe,
  Moon,
  Sun,
  Eye,
  EyeOff,
  LoaderCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FlowArt } from "@/components/flow-art";
import {
  authenticate,
  logout,
  restore,
  ApiError,
  LogoutPendingError,
  StaleAuthOperation,
} from "@/lib/api";
import { coreDictionary } from "@/lib/core-dictionary";
import { dictionary } from "@/lib/dictionary";
import { usePreferences } from "@/lib/store";
import { GoogleLogin } from "./google-login";
// Guest-only pages: a session is proven by restoring it, never by token presence.
export function GuestAuthForm({ register = false }: { register?: boolean }) {
  const router = useRouter();
  const { locale } = usePreferences();
  const [guest, setGuest] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    // Forced: a token left in memory must be re-proven against the refresh cookie.
    restore(true)
      .then((ok) => {
        if (!active) return;
        if (ok) router.replace("/dashboard");
        else setGuest(true);
      })
      .catch((error) => {
        if (!active) return;
        if (error instanceof StaleAuthOperation) setAttempt((v) => v + 1);
        // Pending logout or an unreachable server: the form reports both on submit.
        else setGuest(true);
      });
    return () => {
      active = false;
    };
  }, [router, attempt]);
  if (guest) return <AuthForm register={register} />;
  return (
    <main className="management-main">
      <p role="status">{coreDictionary[locale].loading}</p>
    </main>
  );
}
export function AuthForm({
  register: isRegister = false,
  onSuccess,
  onSwitchMode,
}: {
  register?: boolean;
  onSuccess?: () => void;
  onSwitchMode?: () => void;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const { locale, setLocale, dark, toggleTheme } = usePreferences();
  const t = dictionary[locale];
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<AuthFields>({
    resolver: zodResolver(authFormSchema(isRegister)),
  });
  async function submit(values: AuthFields) {
    setError("");
    try {
      await authenticate(
        isRegister ? "/auth/register" : "/auth/login",
        isRegister
          ? {
              email: values.email,
              password: values.password,
              name: values.name,
              workspaceName: values.workspaceName,
            }
          : { email: values.email, password: values.password },
      );
      if (onSuccess) onSuccess();
      else router.replace("/dashboard");
    } catch (error) {
      if (error instanceof StaleAuthOperation) {
        setError(t.authSuperseded);
        return;
      }
      if (error instanceof LogoutPendingError) {
        setError(t.logoutPending);
        return;
      }
      if (error instanceof ApiError && error.status === 429) {
        setError(t.rateLimited);
        return;
      }
      if (!(error instanceof ApiError) || error.status >= 500) {
        setError(t.networkError);
        return;
      }
      setError(isRegister ? t.registerError : t.authError);
    }
  }
  return (
    <div className="auth-layout">
      <aside className="auth-story">
        <Link href="/" className="brand" aria-label="TaskFlow">
          <span className="brand-mark">
            <Layers size={23} />
          </span>
          TaskFlow<span className="brand-period">.</span>
        </Link>
        <div className="auth-poster">
          <h2>
            {t.authHeadline.split("\n").map((line, i) => (
              <span key={line} className={i === 1 ? "poster-second" : ""}>
                {line}
              </span>
            ))}
          </h2>
          <p>{t.authCaption}</p>
          <FlowArt />
        </div>
        <div className="auth-story-footer">
          <span>© {new Date().getFullYear()} TaskFlow</span>
          <span>{t.teamCaption}</span>
        </div>
      </aside>
      <main className="auth-main">
        <div className="auth-tools">
          <Button
            variant="ghost"
            aria-label={t.language}
            onClick={() => setLocale(locale === "vi" ? "en" : "vi")}
          >
            <Globe size={17} />
            <span>{locale.toUpperCase()}</span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t.theme}
            onClick={toggleTheme}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </Button>
        </div>
        <Link href="/" className="brand auth-mobile-brand">
          <span className="brand-mark">
            <Layers size={21} />
          </span>
          TaskFlow.
        </Link>
        <form className="auth-form" onSubmit={handleSubmit(submit)}>
          <div className="form-intro">
            <span className="auth-welcome">{t.authHint}</span>
            <h1>{isRegister ? t.register : t.login}</h1>
            <p>{t.authText}</p>
          </div>
          {isRegister && (
            <div className="registration-pair">
              <div>
                <label htmlFor="name">{t.name}</label>
                <input
                  id="name"
                  aria-describedby={errors.name ? "name-error" : undefined}
                  aria-invalid={!!errors.name}
                  autoComplete="name"
                  maxLength={80}
                  required
                  {...register("name")}
                />
                {errors.name && (
                  <span id="name-error" className="field-error" role="alert">
                    {t.invalidName}
                  </span>
                )}
              </div>
              <div>
                <label htmlFor="workspaceName">{t.workspaceName}</label>
                <input
                  id="workspaceName"
                  aria-describedby={
                    errors.workspaceName ? "workspaceName-error" : undefined
                  }
                  aria-invalid={!!errors.workspaceName}
                  maxLength={80}
                  required
                  {...register("workspaceName")}
                />
                {errors.workspaceName && (
                  <span
                    id="workspaceName-error"
                    className="field-error"
                    role="alert"
                  >
                    {t.invalidName}
                  </span>
                )}
              </div>
            </div>
          )}
          <label htmlFor="email">{t.email}</label>
          <input
            id="email"
            aria-describedby={errors.email ? "email-error" : undefined}
            aria-invalid={!!errors.email}
            type="email"
            autoComplete="email"
            placeholder="you@company.com"
            required
            {...register("email")}
          />
          {errors.email && (
            <span id="email-error" className="field-error" role="alert">
              {t.invalidEmail}
            </span>
          )}
          <label htmlFor="password">{t.password}</label>
          <div className="password-field">
            <input
              id="password"
              aria-describedby={errors.password ? "password-error" : undefined}
              aria-invalid={!!errors.password}
              type={showPassword ? "text" : "password"}
              autoComplete={isRegister ? "new-password" : "current-password"}
              required
              minLength={12}
              maxLength={128}
              {...register("password")}
            />
            {errors.password && (
              <span id="password-error" className="field-error" role="alert">
                {t.invalidPassword}
              </span>
            )}
            <button
              type="button"
              aria-label={showPassword ? t.hidePassword : t.peekPassword}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          <small className="form-hint">{t.passwordHint}</small>
          {isRegister && (
            <>
              <label htmlFor="confirmation">
                {coreDictionary[locale].confirmPassword}
              </label>
              <input
                id="confirmation"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                aria-invalid={!!errors.confirmation}
                aria-describedby={
                  errors.confirmation ? "confirmation-error" : undefined
                }
                {...register("confirmation")}
              />
              {errors.confirmation && (
                <span
                  id="confirmation-error"
                  className="field-error"
                  role="alert"
                >
                  {coreDictionary[locale].passwordMismatch}
                </span>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="error-message">
              {error}
            </p>
          )}
          {error === t.logoutPending && (
            <Button
              type="button"
              variant="outline"
              onClick={async () => {
                try {
                  await logout();
                  setError("");
                } catch {
                  setError(t.logoutPending);
                }
              }}
            >
              {t.retryLogout}
            </Button>
          )}
          <Button disabled={isSubmitting} type="submit" className="auth-submit">
            {isSubmitting ? (
              <LoaderCircle size={19} className="loading-spinner" />
            ) : null}
            {isSubmitting
              ? t.working
              : isRegister
                ? t.submitRegister
                : t.submitLogin}
          </Button>
          {!isRegister && (
            <Link className="auth-switch" href="/forgot-password">
              {coreDictionary[locale].forgotPassword}
            </Link>
          )}
          <GoogleLogin
            locale={locale}
            dark={dark}
            onSuccess={() => {
              if (onSuccess) onSuccess();
              else router.replace("/dashboard");
            }}
          />
          {onSwitchMode ? (
            <button
              type="button"
              className="auth-switch"
              onClick={onSwitchMode}
            >
              {isRegister ? t.switchLogin : t.switchRegister}
            </button>
          ) : (
            <Link
              className="auth-switch"
              href={isRegister ? "/login" : "/register"}
            >
              {isRegister ? t.switchLogin : t.switchRegister}
            </Link>
          )}
        </form>
        <p className="auth-bottom-note">{t.authFooter}</p>
      </main>
    </div>
  );
}
