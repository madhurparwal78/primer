"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2, LogIn, UserPlus } from "lucide-react";
import { friendlyError } from "./format";

const MIN_PASSWORD = 10;

/** Only same-origin paths: "/goals/1" yes; "//evil.com", "https://…", "/\\evil" no. Never back to the auth pages. */
export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /^\/(login|signup)\b/.test(raw)) return "/";
  return raw;
}

function strength(pw: string): { label: string; level: 0 | 1 | 2 | 3 } {
  if (!pw) return { label: `At least ${MIN_PASSWORD} characters.`, level: 0 };
  if (pw.length < MIN_PASSWORD) return { label: `${MIN_PASSWORD - pw.length} more ${MIN_PASSWORD - pw.length === 1 ? "character" : "characters"} needed.`, level: 0 };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (pw.length >= 16 || (pw.length >= 12 && kinds >= 3)) return { label: "Strong password.", level: 3 };
  if (kinds >= 2) return { label: "Okay. A longer passphrase is stronger.", level: 2 };
  return { label: "Weak. Add more words, numbers or symbols.", level: 1 };
}

const MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "That email and password don't match. Check both and try again.",
  INVALID_EMAIL: "Enter a valid email address.",
  INVALID_PASSWORD: "That email and password don't match. Check both and try again.",
  USER_ALREADY_EXISTS: "An account with this email already exists. Sign in instead.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "An account with this email already exists. Sign in instead.",
  PASSWORD_TOO_SHORT: `Use at least ${MIN_PASSWORD} characters for your password.`,
  PASSWORD_TOO_LONG: "That password is too long. Use 128 characters or fewer.",
};

/**
 * `invite`: the server has INVITE_CODE set, so signup offers the (optional) code field (otherwise it is not shown).
 * `google`: the server has Google keys, so "Continue with Google" is offered.
 */
export function AuthForm({ mode, invite: inviteRequired = false, google = false }: { mode: "login" | "signup"; invite?: boolean; google?: boolean }) {
  const signup = mode === "signup";
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(params.get("google") === "failed" ? "Google sign-in didn't finish. Try again, or use your email." : "");
  const inviteRef = useRef<HTMLInputElement>(null);
  const hint = strength(password);
  const q = next !== "/" ? `?next=${encodeURIComponent(next)}` : "";

  async function withGoogle() {
    setError("");
    setBusy(true);
    try {
      const r = await fetch("/api/auth/sign-in/social", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "google", callbackURL: next, errorCallbackURL: `/${mode}?google=failed` }) });
      const d = (await r.json().catch(() => ({}))) as { url?: string };
      if (!r.ok || !d.url) throw new Error();
      location.assign(d.url);
    } catch {
      setBusy(false);
      setError("Couldn't reach Google. Try again, or use your email.");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (signup && password.length < MIN_PASSWORD) { setError(MESSAGES.PASSWORD_TOO_SHORT); return; }
    setBusy(true);
    const body = signup
      ? { name: name.trim(), email: email.trim(), password, ...(invite.trim() ? { inviteCode: invite.trim() } : {}) }
      : { email: email.trim(), password };
    try {
      const r = await fetch(`/api/auth/${signup ? "sign-up" : "sign-in"}/email`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin",
      });
      if (r.ok) { window.location.assign(next); return; }
      const d = (await r.json().catch(() => ({}))) as { error?: unknown; message?: unknown; code?: unknown };
      const code = typeof d.code === "string" ? d.code : "";
      if (code === "invite_required") {
        setError(friendlyError(d.error ?? d.message, "That invite code isn't right. Check it, or leave it empty to sign up and connect your own AI."));
        inviteRef.current?.focus();
      } else if (r.status === 429) {
        setError("Too many attempts. Wait a minute, then try again.");
      } else {
        setError(MESSAGES[code] ?? friendlyError(d.error ?? d.message, signup ? "Could not create your account. Try again." : "Could not sign you in. Try again."));
      }
    } catch {
      setError("Could not reach Primer. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <div className="auth">
      <title>{signup ? "Create account · Primer" : "Sign in · Primer"}</title>
      <h1 className="page-title">{signup ? "Create your account" : "Sign in"}</h1>
      <p className="muted">{signup ? "Your goals and progress are saved to your account." : "Pick up your goals where you left off."}</p>

      {google && (
        <>
          <button type="button" className="btn lg auth-google" onClick={withGoogle} disabled={busy} data-testid="auth-google">
            <GoogleMark /> Continue with Google
          </button>
          <p className="auth-or"><span>or with email</span></p>
        </>
      )}
      <form className="panel auth-form" onSubmit={submit} aria-describedby={error ? "auth-error" : undefined}>
        {signup && (
          <label className="field">
            <span>Name</span>
            <input data-testid="signup-name" name="name" autoComplete="name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input data-testid={`${mode}-email`} name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none"
            spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <div className="field">
          <label htmlFor="auth-password"><span>Password</span></label>
          <div className="pw-wrap">
            <input id="auth-password" data-testid={`${mode}-password`} name="password" type={show ? "text" : "password"}
              autoComplete={signup ? "new-password" : "current-password"} required minLength={signup ? MIN_PASSWORD : undefined} maxLength={128}
              aria-describedby={signup ? "pw-hint" : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="icon-btn pw-toggle" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}>
              {show ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          {signup && (
            <p id="pw-hint" className="pw-hint" data-level={hint.level} aria-live="polite">
              <span className="pw-meter" aria-hidden="true"><i /><i /><i /></span>{hint.label}
            </p>
          )}
        </div>
        {signup && inviteRequired && (
          <label className="field">
            <span>Invite code (optional)</span>
            <input ref={inviteRef} data-testid="signup-invite" name="invite" autoComplete="off" autoCapitalize="none" spellCheck={false}
              aria-describedby="invite-hint" aria-invalid={error && invite.trim() ? true : undefined} value={invite} onChange={(e) => setInvite(e.target.value)} />
            <small id="invite-hint">With a code, AI features use this Primer&apos;s AI. Without one you can still sign up and connect your own AI in Settings.</small>
          </label>
        )}

        {error && <p className="error auth-error" id="auth-error" role="alert" data-testid="auth-error">{error}</p>}

        <button type="submit" className="btn primary lg" data-testid={`${mode}-submit`} disabled={busy} aria-busy={busy}>
          {busy ? <Loader2 size={18} className="spin" aria-hidden="true" /> : signup ? <UserPlus size={18} aria-hidden="true" /> : <LogIn size={18} aria-hidden="true" />}
          {busy ? (signup ? "Creating account…" : "Signing in…") : signup ? "Create account" : "Sign in"}
        </button>
      </form>

      <p className="auth-switch">
        {signup ? "Already have an account? " : "New to Primer? "}
        <Link href={`${signup ? "/login" : "/signup"}${q}`}>{signup ? "Sign in" : "Create an account"}</Link>
      </p>
    </div>
  );
}

/** Google's "G" (brand colours, per Google's sign-in branding guidelines). */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
