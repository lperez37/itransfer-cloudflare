import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { auth, ApiError } from "../lib/api";
import { explainFailure } from "../lib/failure";
import { useAuth } from "../context/AuthContext";
import logoSvg from "../assets/logo.svg";
import EmailPreferences from "./EmailPreferences";
import PasswordInput from "./PasswordInput";
import TransferCover from "./TransferCover";
import TransferNotice from "./notice/TransferNotice";
import "./transfer-page.css";

export default function PasswordPage({ setup = false }: { setup?: boolean }) {
  const { user, clearSession } = useAuth();
  const navigate = useNavigate();
  // Keep the bearer token in this mounted page only, never in storage or a query.
  const [token, setToken] = useState(() =>
    setup
      ? new URLSearchParams(window.location.hash.slice(1)).get("token") || ""
      : "",
  );
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setErrorText] = useState("");
  // Counts problems, so the same one is announced again when it comes back.
  const [turn, setTurn] = useState(0);
  const [refused, setRefused] = useState(false);
  const setError = (text: string) => {
    setErrorText(text);
    if (text) setTurn((n) => n + 1);
  };
  const [success, setSuccess] = useState(false);
  useEffect(() => {
    if (!setup) return;
    const removeFragment = () => window.history.replaceState(
      window.history.state, "", window.location.pathname,
    );
    const replaceToken = () => {
      setToken(new URLSearchParams(window.location.hash.slice(1)).get("token") || "");
      setSuccess(false);
      setRefused(false);
      setErrorText("");
      setPassword("");
      setConfirm("");
      removeFragment();
    };
    removeFragment();
    window.addEventListener("hashchange", replaceToken);
    return () => window.removeEventListener("hashchange", replaceToken);
  }, [setup]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The passwords do not match. Please enter them again.");
      return;
    }
    if (password.length < 8 || password.length > 128) {
      setError("Use 8 to 128 characters for your new password.");
      return;
    }
    setBusy(true);
    try {
      if (setup) {
        await auth.setupPassword(token, password);
        setToken("");
        setSuccess(true);
        clearSession("Password saved. Sign in with your new password.", true);
      } else {
        await auth.password(current, password);
        clearSession(
          "Password changed. All sessions have been signed out. Sign in with your new password.",
          true,
        );
        navigate("/login", { replace: true });
      }
      setErrorText("");
      setPassword("");
      setConfirm("");
      setCurrent("");
    } catch (err) {
      if (setup && err instanceof ApiError && /setup link/i.test(err.message)) setRefused(true);
      else setError(explainFailure(err, "Your password wasn't saved."));
    } finally {
      setBusy(false);
    }
  }
  const passwordPanel = (
    <section className={setup ? "transfer-page-panel" : "surface rounded-lg p-6 sm:p-8 w-full max-w-xl text-text-primary"}>
      {!setup && (
        <>
          <h1 className="text-2xl font-bold">My Account</h1>
          <p className="text-text-secondary text-sm mt-2 break-words">
            {user?.name} / {user?.email} /{" "}
            {user?.role === "admin" ? "Administrator" : "User"}
          </p>
        </>
      )}
      {success ? (
        <div className="space-y-4">
          <p role="status" className="text-success">
            Your password is saved. Sign in to open your private workspace.
          </p>
          <Link className="btn-primary transfer-page-action" to="/login">
            Go to sign in
          </Link>
        </div>
      ) : (
        <>
          <p className={`mb-5 text-sm text-text-secondary ${setup ? "" : "mt-3"}`}>
            {setup
              ? "Choose a password to activate or recover your account. This link can be used once."
              : "Change your password. This signs you out on every device, including this one."}
          </p>
          <form onSubmit={submit} className="space-y-5">
            {!setup && (
              <div>
                <label htmlFor="account-current-password" className="block text-sm text-text-secondary">Current password</label>
                <PasswordInput
                  id="account-current-password"
                  showLabel="Show current password"
                  hideLabel="Hide current password"
                  required
                  autoComplete="current-password"
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                  wrapperClassName="mt-2"
                  disabled={busy}
                />
              </div>
            )}
            <div>
              <label htmlFor="account-new-password" className="block text-sm text-text-secondary">New password</label>
              <PasswordInput
                id="account-new-password"
                showLabel="Show new password"
                hideLabel="Hide new password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                aria-describedby="password-hint"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                wrapperClassName="mt-2"
                disabled={busy}
              />
              <p id="password-hint" className="mt-2 text-sm text-text-secondary">
                Use 8 to 128 characters. A long, unique passphrase works well.
              </p>
            </div>
            <div>
              <label htmlFor="account-confirm-password" className="block text-sm text-text-secondary">Confirm new password</label>
              <PasswordInput
                id="account-confirm-password"
                showLabel="Show confirmed password"
                hideLabel="Hide confirmed password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                wrapperClassName="mt-2"
                disabled={busy}
              />
            </div>
            {error && <TransferNotice key={turn}><p>{error}</p></TransferNotice>}
            <button type="submit" className={setup ? "btn-primary transfer-page-action" : "btn-primary"} disabled={busy}>
              {busy
                ? "Saving password..."
                : setup
                  ? "Save password"
                  : "Change password and sign out"}
            </button>
          </form>
        </>
      )}
    </section>
  );

  if (setup) {
    return (
      <main className="transfer-page transfer-page--auth">
        <div className="transfer-page-column">
          <header className="transfer-page-header">
            <div className="transfer-page-brand">
              <img src={logoSvg} alt="iTransfer" />
              <span aria-hidden="true">iTransfer</span>
            </div>
          </header>
          {!success && (refused || !token) ? (
            <TransferNotice
              size="page"
              scene={refused ? "postmarked" : "torn"}
              title={refused ? "This link has had its turn." : "Half of this link is missing."}
              actions={<Link className="notice__button" to="/login">Back to sign in</Link>}
            >
              <p>
                {refused
                  ? "Each link sets a password once and stops working after a while. This one was already used or has expired. Get a new one under \"Forgot your password?\" on the sign-in page, or ask your administrator."
                  : "The end of the address is what lets you set a password, and it got lost on the way. Open the link from your email again, or copy all of it. If that doesn't help, ask your administrator to send you a new one."}
              </p>
            </TransferNotice>
          ) : (
            <>
              <TransferCover title="Set your password" headingLevel={1} />
              {passwordPanel}
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <div className="max-w-xl mx-auto space-y-6">
      {!!user?.password_change_required && <aside role="alert" aria-label="Password update required" className="rounded-lg border border-primary/40 bg-primary/10 p-5 text-text-primary">
        <p className="font-semibold mb-2">Password update required</p>
        <p className="text-sm">Update your password to finish the upgrade. Your existing transfers are safe; choose a new password before using your workspace.</p>
      </aside>}
      {passwordPanel}
      <EmailPreferences key={user?.id} />
    </div>
  );
}
