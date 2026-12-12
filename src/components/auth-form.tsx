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

/** `invite`: the server has INVITE_CODE set, so signup offers the (optional) code field (otherwise it is not shown). */
export function AuthForm({ mode, invite: inviteRequired = false }: { mode: "login" | "signup"; invite?: boolean }) {
  const signup = mode === "signup";
  const next = safeNext(useSearchParams().get("next"));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inviteRef = useRef<HTMLInputElement>(null);
  const hint = strength(password);
  const q = next !== "/" ? `?next=${encodeURIComponent(next)}` : "";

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
