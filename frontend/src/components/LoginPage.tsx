import { useState, useEffect, useRef, type FormEvent } from "react";
import { useAuth } from "../context/AuthContext";
import { Mail, Lock, Loader2, AlertCircle, KeyRound } from "lucide-react";
import logoSvg from "../assets/logo.svg";
import PasswordInput from "./PasswordInput";
import TransferCover from "./TransferCover";
import { auth, ApiError, type SignInOptions } from "../lib/api";
import "./transfer-page.css";

type Mode = "password" | "code-request" | "code-verify" | "reset";

const TITLES: Record<Mode, string> = {
  password: "Welcome back",
  "code-request": "Get a sign-in code",
  "code-verify": "Enter your code",
  reset: "Reset your password",
};
const INTROS: Record<Mode, string> = {
  password: "Sign in to your iTransfer account",
  "code-request": "Use your email address to sign in without a password.",
  "code-verify": "If that email address can sign in, a six-digit code is on its way. It expires in 10 minutes. Use the code from the latest email.",
  reset: "We will email a single-use link to choose a new password. Setting it signs you out everywhere.",
};
const NO_EMAIL_OPTIONS: SignInOptions = { password: true, email_code: false, password_reset: false };

function failure(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.status === 429) return "Too many attempts. Wait a few minutes and try again.";
  // A 503 explains itself: an option that is switched off, or account sign-in closed by configuration.
  if (err instanceof ApiError && err.status === 503) return err.message || "This option is not available right now.";
  return err instanceof ApiError ? err.message : fallback;
}

export default function LoginPage() {
  const { login, loginWithCode, error, notice } = useAuth();
  const [mode, setMode] = useState<Mode>("password");
  const [options, setOptions] = useState<SignInOptions>(NO_EMAIL_OPTIONS);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const logoutError = sessionStorage.getItem("logout-error");
      if (logoutError) {
        setLocalError(logoutError);
        sessionStorage.removeItem("logout-error");
      }
    } catch {
      /* sessionStorage unavailable - non-fatal */
    }
  }, []);

  useEffect(() => {
    // Older servers do not offer email options; the password form always works.
    const controller = new AbortController();
    auth.options(controller.signal)
      .then((value) => {
        if (value && typeof value === "object") {
          setOptions({ password: true, email_code: value.email_code === true, password_reset: value.password_reset === true });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (mode !== "password") firstField.current?.focus();
  }, [mode]);

  const show = (next: Mode) => {
    setMode(next);
    setLocalError(null);
    setStatus(null);
    setPassword("");
    setCode("");
  };

  const displayError = localError || (mode === "password" ? error : null);

  const handlePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setLocalError("Please enter email and password.");
      return;
    }
    setLocalError(null);
    setLoading(true);
    try {
      await login(email, password);
      // PublicOnlyRoute chooses Account or Dashboard from the returned identity.
    } catch {
      // error is set in auth context
    } finally {
      setLoading(false);
    }
  };

  const sendCode = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!email.trim()) {
      setLocalError("Please enter your email address.");
      return;
    }
    setLocalError(null);
    setStatus(null);
    setLoading(true);
    try {
      await auth.requestCode(email.trim());
      setCode("");
      if (mode === "code-verify") setStatus("If that email address can sign in, a new code is on its way.");
      else show("code-verify");
    } catch (err) {
      setLocalError(failure(err, "Could not request a code. Try again in a moment."));
    } finally {
      setLoading(false);
    }
  };

  const handleCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^[0-9]{6}$/.test(code)) {
      setLocalError("Enter the six-digit code from the email.");
      return;
    }
    setLocalError(null);
    setStatus(null);
    setLoading(true);
    try {
      await loginWithCode(code);
    } catch (err) {
      setLocalError(
        err instanceof ApiError && err.status === 400
          ? "That code is invalid or expired. Try again or request a new code."
          : failure(err, "Could not check your code. Try again in a moment."),
      );
      setCode("");
      firstField.current?.focus();
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setLocalError("Please enter your email address.");
      return;
    }
    setLocalError(null);
    setStatus(null);
    setLoading(true);
    try {
      await auth.requestPasswordReset(email.trim());
      setStatus("If that email address can sign in, a reset link is on its way. It expires in 30 minutes.");
    } catch (err) {
      setLocalError(failure(err, "Could not request a reset link. Try again in a moment."));
    } finally {
      setLoading(false);
    }
  };

  const busyLabel = (label: string) => (
    <>
      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
      {label}
    </>
  );
  const textAction = "text-sm font-semibold text-primary hover:underline disabled:opacity-50";

  const emailField = (id: string) => (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">
        Email
      </label>
      <div className="relative">
        <Mail className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
        <input
          ref={mode === "password" ? undefined : firstField}
          type="email"
          id={id}
          required
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="input-field pl-10"
          placeholder="you@example.com"
          autoComplete="email"
        />
      </div>
    </div>
  );

  return (
    <main className="transfer-page transfer-page--auth">
      <div className="transfer-page-column">
        <header className="transfer-page-header">
          <div className="transfer-page-brand">
            <img src={logoSvg} alt="iTransfer" />
            <span aria-hidden="true">iTransfer</span>
          </div>
        </header>

        <TransferCover title={TITLES[mode]} headingLevel={1}>
          <p className="text-sm leading-relaxed text-text-secondary">{INTROS[mode]}</p>
        </TransferCover>

        <div className="transfer-page-panel">
          {displayError && (
            <div role="alert" className="mb-5 flex items-start gap-2 rounded-xl border border-danger/20 bg-danger/10 px-4 py-3 text-sm text-danger">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {displayError}
            </div>
          )}

          {mode === "password" && notice && <p role="status" className="mb-5 text-sm text-success">{notice}</p>}
          {status && <p role="status" className="mb-5 text-sm text-success">{status}</p>}

          {mode === "password" && (
            <form onSubmit={handlePassword} className="space-y-5">
              {emailField("login-email")}
              <div>
                <label htmlFor="login-password" className="mb-1.5 block text-sm font-semibold">
                  Password
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 z-10 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
                  <PasswordInput
                    id="login-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="input-field pl-10"
                    placeholder="Enter your password"
                    autoComplete="current-password"
                  />
                </div>
              </div>

              <button type="submit" disabled={loading} className="btn-primary transfer-page-action">
                {loading ? busyLabel("Signing in...") : "Sign in"}
              </button>
              {(options.email_code || options.password_reset) && (
                <div className="flex flex-wrap justify-between gap-3">
                  {options.email_code && (
                    <button type="button" className={textAction} disabled={loading} onClick={() => show("code-request")}>
                      Email me a sign-in code
                    </button>
                  )}
                  {options.password_reset && (
                    <button type="button" className={textAction} disabled={loading} onClick={() => show("reset")}>
                      Forgot your password?
                    </button>
                  )}
                </div>
              )}
            </form>
          )}

          {mode === "code-request" && (
            <form onSubmit={sendCode} className="space-y-5">
              {emailField("code-email")}
              <button type="submit" disabled={loading} className="btn-primary transfer-page-action">
                {loading ? busyLabel("Requesting code...") : "Send sign-in code"}
              </button>
              <button type="button" className={textAction} disabled={loading} onClick={() => show("password")}>
                Use a password instead
              </button>
            </form>
          )}

          {mode === "code-verify" && (
            <form onSubmit={handleCode} className="space-y-5">
              <div>
                <label htmlFor="login-code" className="mb-1.5 block text-sm font-semibold">
                  Six-digit code
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
                  <input
                    ref={firstField}
                    id="login-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="input-field pl-10 font-mono tracking-[0.3em]"
                    placeholder="000000"
                    aria-describedby="login-code-hint"
                  />
                </div>
                <p id="login-code-hint" className="mt-1.5 text-xs text-text-muted">
                  Sent to {email.trim()}. The code works only in this browser, for up to five tries.
                </p>
              </div>
              <button type="submit" disabled={loading} className="btn-primary transfer-page-action">
                {loading ? busyLabel("Checking code...") : "Sign in with code"}
              </button>
              <div className="flex flex-wrap justify-between gap-3">
                <button type="button" className={textAction} disabled={loading} onClick={() => void sendCode()}>
                  Send a new code
                </button>
                <button type="button" className={textAction} disabled={loading} onClick={() => show("code-request")}>
                  Start over
                </button>
              </div>
            </form>
          )}

          {mode === "reset" && (
            <form onSubmit={handleReset} className="space-y-5">
              {emailField("reset-email")}
              <button type="submit" disabled={loading} className="btn-primary transfer-page-action">
                {loading ? busyLabel("Requesting link...") : "Email me a reset link"}
              </button>
              <button type="button" className={textAction} disabled={loading} onClick={() => show("password")}>
                Back to sign in
              </button>
            </form>
          )}

          <p className="mt-6 border-t border-border pt-4 text-sm leading-relaxed text-text-secondary">
            {options.email_code || options.password_reset
              ? "Need access? Accounts are by invitation only. Ask your administrator."
              : "Need access or forgot your password? Ask your administrator to send a new single-use setup or password reset link."}
          </p>
        </div>
      </div>
    </main>
  );
}
