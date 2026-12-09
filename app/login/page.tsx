"use client";

import { AppLogo } from "@/components/AppLogo";
import { FaceLoginSection } from "@/components/auth/FaceLoginSection";
import { PasswordInput } from "@/components/auth/PasswordInput";
import { AuthShell } from "@/components/auth/AuthShell";
import { AppleConfirmDialog } from "@/components/ui/AppleConfirmDialog";
import {
  authBannerSuccess,
  authBannerWarning,
  authButtonPrimary,
  authCopyright,
  authError,
  authFieldGroup,
  authFooter,
  authFormLogin,
  authInput,
  authLabel,
  authLink,
  authSubtitleLogin,
} from "@/components/auth/authStyles";
import { LegalFooterLinks } from "@/components/legal/LegalFooterLinks";
import { useI18n } from "@/components/LanguageProvider";
import { isMobileOrTabletClient, staySignedInCredentialValue } from "@/lib/clientPlatform";
import { prefetchFaceRecognition } from "@/lib/faceRecognitionClient";
import { MIN_PASSWORD_LENGTH } from "@/lib/passwordPolicy";
import { signIn } from "next-auth/react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, Suspense, useEffect, useRef, useCallback, type KeyboardEvent } from "react";

type LoginMode = "password" | "face";

function LoginForm() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const callbackUrl = searchParams.get("callbackUrl") ?? "/";
  const registered = searchParams.get("registered") === "1";
  const sessionInvalid = searchParams.get("session") === "invalid";
  const seatLimitError = searchParams.get("error") === "SeatLimit";
  const [mode, setMode] = useState<LoginMode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [formLoading, setFormLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [dbHint, setDbHint] = useState<string | null>(null);
  const [enrollDialogOpen, setEnrollDialogOpen] = useState(false);
  const enrollDecisionRef = useRef<((ok: boolean) => void) | null>(null);
  const passkeyInFlightRef = useRef(false);
  const LOGIN_TIMEOUT_MS = 12_000;
  /** SSR·하이드레이션과 맞추기 위해 마운트 후에만 true — useMemo+window는 모바일에서 불일치 오류 유발 */
  const [isMobileOrTablet, setIsMobileOrTablet] = useState(false);
  const [passkeySupported, setPasskeySupported] = useState(false);
  /** 비밀번호 관리자 확장(shark-icon-container 등)이 input 옆에 노드를 넣어도 SSR 불일치가 나지 않게 */
  const [passwordFormReady, setPasswordFormReady] = useState(false);

  useEffect(() => {
    setIsMobileOrTablet(isMobileOrTabletClient());
    setPasskeySupported(typeof window.PublicKeyCredential !== "undefined");
    setPasswordFormReady(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/dev/health")
      .then(async (r) => {
        if (r.status === 404 || cancelled) return;
        const data = (await r.json()) as { ok?: boolean; users?: number };
        if (cancelled) return;
        if (data.ok === false) {
          setDbHint(t("login.dbUnreachable"));
          return;
        }
        if (typeof data.users === "number" && data.users === 0) {
          setDbHint(t("login.dbNoUsers"));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [t]);

  useEffect(() => {
    return () => {
      if (enrollDecisionRef.current) {
        enrollDecisionRef.current(false);
        enrollDecisionRef.current = null;
      }
    };
  }, []);

  async function askPasskeyEnroll(): Promise<boolean> {
    setEnrollDialogOpen(true);
    return new Promise<boolean>((resolve) => {
      enrollDecisionRef.current = resolve;
    });
  }

  function resolvePasskeyEnrollDecision(ok: boolean) {
    setEnrollDialogOpen(false);
    if (!enrollDecisionRef.current) return;
    const resolve = enrollDecisionRef.current;
    enrollDecisionRef.current = null;
    resolve(ok);
  }

  async function registerPasskeyAfterLogin(normalizedEmail: string) {
    if (!passkeySupported || !isMobileOrTablet) return;
    const shouldEnroll = await askPasskeyEnroll();
    if (!shouldEnroll) return;
    try {
      // 로그인 직후에는 세션 쿠키 반영이 늦을 수 있어, 등록 API 접근 가능 시점까지 잠시 대기한다.
      let sessionReady = false;
      for (let i = 0; i < 8; i += 1) {
        const probe = await fetch("/api/user/passkeys", { cache: "no-store" });
        if (probe.status !== 401 && probe.status !== 403) {
          sessionReady = true;
          break;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 180));
      }
      if (!sessionReady) return;

      const optionsRes = await fetch("/api/user/passkeys/register/options", { method: "POST" });
      const optionsJson = (await optionsRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (!optionsRes.ok) return;
      const registrationResponse = await startRegistration(
        optionsJson as unknown as Parameters<typeof startRegistration>[0]
      );
      const verifyRes = await fetch("/api/user/passkeys/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response: registrationResponse, nickname: normalizedEmail }),
      });
      if (!verifyRes.ok) return;
    } catch {
      /* 로그인 흐름 차단하지 않음 */
    }
  }

  function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("REQUEST_TIMEOUT")), timeoutMs);
      promise
        .then((value) => {
          window.clearTimeout(timer);
          resolve(value);
        })
        .catch((error: unknown) => {
          window.clearTimeout(timer);
          reject(error);
        });
    });
  }

  const onPasskeyLogin = useCallback(async (options?: { silent?: boolean; autofill?: boolean }) => {
    const silent = options?.silent === true;
    const autofill = options?.autofill === true;
    if (!silent) setError(null);
    if (formLoading || passkeyInFlightRef.current) return;
    if (!passkeySupported) {
      if (!silent) setError(t("login.passkeyNoSupport"));
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();

    passkeyInFlightRef.current = true;
    if (!silent) setPasskeyLoading(true);
    try {
      const body = normalizedEmail ? { email: normalizedEmail } : {};
      const optionsRes = await withTimeout(
        fetch("/api/public/passkey-login/options", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        LOGIN_TIMEOUT_MS
      );
      const optionsJson = (await optionsRes.json().catch(() => ({}))) as {
        error?: string;
      } & Record<string, unknown>;
      if (!optionsRes.ok) {
        if (!silent) {
          if (optionsJson.error === "NO_PASSKEY") {
            setError(t("login.passkeyNoPasskey"));
          } else {
            setError(t("login.passkeyFailed"));
          }
        }
        return;
      }

      const authenticationResponse = await startAuthentication(
        optionsJson as unknown as Parameters<typeof startAuthentication>[0],
        autofill
      );
      const verifyRes = await withTimeout(
        fetch("/api/public/passkey-login/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ response: authenticationResponse }),
        }),
        LOGIN_TIMEOUT_MS
      );
      const verifyJson = (await verifyRes.json().catch(() => ({}))) as {
        loginToken?: string;
      };
      if (!verifyRes.ok || !verifyJson.loginToken) {
        setError(t("login.passkeyFailed"));
        return;
      }

      const signInRes = await withTimeout(
        signIn("passkey-login", {
          loginToken: verifyJson.loginToken,
          staySignedIn: staySignedInCredentialValue(),
          redirect: false,
          callbackUrl,
        }),
        LOGIN_TIMEOUT_MS
      );
      if (signInRes?.error) {
        if (!silent) setError(t("login.errorCredentials"));
        return;
      }
      window.location.href = callbackUrl;
    } catch (err) {
      const errorName =
        err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name) : "";
      const cancelled = errorName === "NotAllowedError" || errorName === "AbortError";
      const timeouted = err instanceof Error && err.message === "REQUEST_TIMEOUT";
      if (!silent && !cancelled) {
        if (timeouted) {
          setError(t("login.errorCredentials"));
          return;
        }
        setError(t("login.passkeyFailed"));
      }
    } finally {
      passkeyInFlightRef.current = false;
      if (!silent) setPasskeyLoading(false);
    }
  }, [callbackUrl, email, formLoading, passkeySupported, t]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(t("login.errorPasswordMinLength"));
      return;
    }
    setFormLoading(true);
    const normalizedEmail = email.trim().toLowerCase();
    let res: Awaited<ReturnType<typeof signIn>> | undefined;
    try {
      res = await withTimeout(
        signIn("credentials", {
          email: normalizedEmail,
          password,
          staySignedIn: staySignedInCredentialValue(),
          redirect: false,
          callbackUrl,
        }),
        LOGIN_TIMEOUT_MS
      );
    } catch {
      setFormLoading(false);
      setError(t("login.errorCredentials"));
      return;
    }
    setFormLoading(false);
    if (res?.error) {
      setError(t("login.errorCredentials"));
      return;
    }
    await registerPasskeyAfterLogin(normalizedEmail);
    window.location.href = callbackUrl;
  }

  function switchMode(next: LoginMode) {
    if (next === mode) return;
    if (next === "face") {
      prefetchFaceRecognition(true);
    }
    setMode(next);
    setError(null);
  }

  function handleMethodKeys(event: KeyboardEvent<HTMLDivElement>) {
    let method: LoginMode;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowRight":
        method = mode === "password" ? "face" : "password";
        break;
      case "Home":
        method = "password";
        break;
      case "End":
        method = "face";
        break;
      default:
        return;
    }
    event.preventDefault();
    switchMode(method);
    event.currentTarget.querySelector<HTMLButtonElement>("#login-method-" + method)?.focus();
  }

  function warmFaceLogin() {
    prefetchFaceRecognition(true);
  }


  return (
    <AuthShell
      className="!max-w-[28rem] md:!max-w-[58rem]"
      footer={
        <>
          <LegalFooterLinks className="mx-auto mb-2 max-w-full" />
          <p className={authCopyright}>© 2026 Minsub Ventures Private Limited</p>
        </>
      }
    >
      <div className="grid w-full min-w-0 overflow-hidden rounded-xl border border-[var(--surface-outline)] bg-[var(--grouped-bg)] shadow-[var(--shadow-float)] md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex min-w-0 flex-col justify-between gap-5 border-b border-[var(--surface-outline)] bg-[var(--warm-highlight)] px-5 py-5 md:border-b-0 md:border-r md:px-8 md:py-9">
          <div className="flex justify-start">
            <AppLogo variant="auth" title={t("login.title")} />
          </div>
          <p className={authSubtitleLogin + " !mx-0 !mt-0 max-w-[22ch] !text-left !text-sm md:!text-lg md:!leading-snug"}>{t("login.subtitle")}</p>
        </div>
        <div className="min-w-0 px-5 pb-6 pt-2 md:px-9 md:py-8">
        {registered && <p className={`${authBannerSuccess} mt-4`}>{t("login.registered")}</p>}
        {sessionInvalid && <p className={authBannerWarning}>{t("login.sessionInvalid")}</p>}
        {seatLimitError && <p className={authBannerWarning}>{t("login.errorSeatLimit")}</p>}
        {dbHint && <p className={authBannerWarning}>{dbHint}</p>}

        <div
          className="mt-5 flex gap-1 rounded-xl bg-[var(--fill-secondary)] p-1"
          role="tablist"
          aria-label={t("login.methodLabel")}
          onKeyDown={handleMethodKeys}
        >
          {(["password", "face"] as const).map((method) => {
            const selected = mode === method;
            return (
              <button
                key={method}
                id={`login-method-${method}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="login-method-panel"
                tabIndex={selected ? 0 : -1}
                className={`min-h-11 flex-1 rounded-lg px-2 py-2 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--apple-blue)] active:bg-[var(--fill-secondary-hover)] sm:text-[0.9375rem] ${
                  selected
                    ? "bg-[var(--grouped-bg)] text-[var(--foreground)] shadow-sm ring-1 ring-black/5"
                    : "text-[var(--apple-label-secondary)] hover:text-[var(--foreground)]"
                }`}
                onMouseEnter={method === "face" ? warmFaceLogin : undefined}
                onFocus={method === "face" ? warmFaceLogin : undefined}
                onClick={() => switchMode(method)}
              >
                {t(method === "face" ? "login.modeFace" : "login.modePassword")}
              </button>
            );
          })}
        </div>

        <div id="login-method-panel" role="tabpanel" aria-labelledby={`login-method-${mode}`}>
          {mode === "password" ? (
            passwordFormReady ? (
              <form onSubmit={onSubmit} className={authFormLogin}>
                <div className={authFieldGroup} suppressHydrationWarning>
                  <label className={authLabel} htmlFor="login-email">{t("login.email")}</label>
                  <input
                    id="login-email"
                    type="text"
                    autoComplete="username webauthn"
                    className={authInput}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    suppressHydrationWarning
                  />
                </div>
                <div className={authFieldGroup} suppressHydrationWarning>
                  <label className={authLabel} htmlFor="login-password">{t("login.password")}</label>
                  <PasswordInput
                    id="login-password"
                    autoComplete="current-password"
                    inputClassName={authInput}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={MIN_PASSWORD_LENGTH}
                    required
                  />
                  <p className="mt-1 text-[0.75rem] text-[var(--apple-label-secondary)]">
                    {t("login.passwordHint")}
                  </p>
                </div>
                {error && <p className={authError}>{error}</p>}
                <button type="submit" disabled={formLoading} className={authButtonPrimary}>
                  {formLoading ? t("login.submitting") : t("login.submit")}
                </button>
                {isMobileOrTablet ? (
                  <>
                    <button
                      type="button"
                      disabled={formLoading || passkeyLoading || !passkeySupported}
                      className="w-full min-h-11 rounded-[0.625rem] border border-[var(--separator)] bg-[var(--fill-secondary)] py-2 text-[0.875rem] font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--fill-secondary-hover)] disabled:opacity-50 sm:text-[0.9375rem]"
                      onClick={() => void onPasskeyLogin()}
                    >
                      {passkeyLoading ? t("login.passkeyChecking") : t("login.passkeySubmit")}
                    </button>
                    {!passkeySupported ? (
                      <p className="text-center text-[0.75rem] text-[var(--apple-label-secondary)]">
                        {t("login.passkeyNoSupport")}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </form>
            ) : (
              <div className={`${authFormLogin} text-[0.8125rem] text-[var(--apple-label-secondary)]`}>
                {t("common.loading")}
              </div>
            )
          ) : (
            <div className={authFormLogin}>
              <FaceLoginSection
                callbackUrl={callbackUrl}
                disabled={formLoading}
                error={error}
                onLoadingChange={setFormLoading}
                onError={setError}
              />
            </div>
          )}
        </div>

        <p className={`${authFooter} mt-6`}>
          <Link href="/signup" className={authLink}>
            {t("login.signupLink")}
          </Link>
        </p>
        </div>
      </div>
      <AppleConfirmDialog
        open={enrollDialogOpen}
        title={t("login.passkeyEnrollTitle")}
        message={t("login.passkeyEnrollAsk")}
        confirmLabel={t("login.passkeyEnrollConfirm")}
        cancelLabel={t("login.passkeyEnrollSkip")}
        onConfirm={() => resolvePasskeyEnrollDecision(true)}
        onCancel={() => resolvePasskeyEnrollDecision(false)}
      />
    </AuthShell>
  );
}

function LoginLoading() {
  const { t } = useI18n();
  return (
    <div className="flex flex-1 items-center justify-center p-8 text-center text-[0.8125rem] text-[var(--apple-label-secondary)]">
      {t("common.loading")}
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginLoading />}>
      <LoginForm />
    </Suspense>
  );
}
