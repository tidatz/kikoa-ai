import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams, Navigate } from "react-router";
import { login, signup, requestPasswordRecovery, updateUser, AuthError, MissingIdentityError } from "@netlify/identity";
import { Button, Input, Label, Logo, Notice, Card, Modal } from "../components/ui";
import { useAuth } from "../lib/auth";
import { authNext, continueUrl, readEntry } from "../lib/entry-draft";

function authMessage(e: unknown) {
  if (e instanceof MissingIdentityError) return "Sign-in is not available on this deployment yet.";
  if (e instanceof AuthError) {
    if (e.status === 401) return "Invalid email or password.";
    if (e.status === 403) return "Sign-ups are currently closed.";
    if (e.status === 422) return "Check your email and use a password of at least 8 characters.";
    if (e.status === 429) return "Too many attempts. Please wait a few minutes.";
    return e.message;
  }
  return (e as Error).message ?? "Something went wrong.";
}

function AuthFrame({ title, sub, children }: { title: string; sub: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-full grid place-items-center px-4 py-12 relative">
      <div className="absolute inset-0 grid-bg pointer-events-none" aria-hidden />
      <div className="relative w-full max-w-sm">
        <Link to="/" className="inline-block mb-8"><Logo /></Link>
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="text-muted text-sm mt-1 mb-6">{sub}</p>
        {children}
      </div>
    </div>
  );
}

export function Login() {
  const [params] = useSearchParams();
  const { refresh, signedIn, ready } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false); const [sent, setSent] = useState(false);
  const next = authNext(params.get("next"));
  if (ready && signedIn) return <Navigate to={next} replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await login(email.trim(), password); await refresh(); nav(next); } catch (e) { setErr(authMessage(e)); } finally { setBusy(false); }
  };
  const sendReset = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await requestPasswordRecovery(email.trim()); setSent(true); } catch (e) { setErr(authMessage(e)); } finally { setBusy(false); }
  };
  return (
    <AuthFrame title={forgot ? "Reset your password" : "Sign in"} sub={forgot ? "We'll email you a secure reset link." : <>New to KIKOA? <Link to={`/register?next=${encodeURIComponent(next)}`} className="text-cyan">Create an account</Link></>}>
      {sent ? <Notice tone="ok">If an account exists for {email}, a reset link is on its way. The link opens KIKOA where you can choose a new password.</Notice> : (
        <form onSubmit={forgot ? sendReset : submit} className="space-y-4">
          {err && <Notice tone="bad">{err}</Notice>}
          <label className="block"><Label>Email</Label><Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          {!forgot && <label className="block"><Label>Password</Label><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>}
          <Button type="submit" loading={busy} className="w-full">{forgot ? "Send reset link" : "Sign in"}</Button>
        </form>
      )}
      <button onClick={() => { setForgot(!forgot); setSent(false); setErr(null); }} className="mt-4 text-sm text-muted hover:text-white">{forgot ? "Back to sign in" : "Forgot password?"}</button>
    </AuthFrame>
  );
}

export function Register() {
  const [params] = useSearchParams();
  const next = authNext(params.get("next"));
  const building = next === continueUrl;
  const { refresh, signedIn, ready } = useAuth();
  const nav = useNavigate();
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [pending, setPending] = useState(false);
  if (ready && signedIn) return <Navigate to={next} replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (password.length < 8) return setErr("Use at least 8 characters for your password.");
    setBusy(true);
    try {
      const u = await signup(email.trim(), password, { full_name: name.trim() });
      if (u.confirmedAt) { await login(email.trim(), password); await refresh(); nav(next, { replace: true }); } else setPending(true);
    } catch (e) { setErr(authMessage(e)); } finally { setBusy(false); }
  };
  return (
    <AuthFrame title={building ? "Create an account to build your project." : "Create your KIKOA account"} sub={<>Already registered? <Link to={`/login?next=${encodeURIComponent(next)}`} className="text-cyan">Sign in</Link></>}>
      {pending ? <Notice tone="ok">Check {email} for a confirmation link. {building ? "Open the link in this browser to continue your saved project." : "After confirming you’ll land in your Studio."}</Notice> : (
        <form onSubmit={submit} className="space-y-4">
          {err && <Notice tone="bad">{err}</Notice>}
          <label className="block"><Label>Full name</Label><Input autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="block"><Label>Email</Label><Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="block"><Label hint="min. 8 characters">Password</Label><Input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <label className="flex gap-2 text-[13px] text-muted"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 accent-blue" required />
            <span>I agree to the <Link to="/terms" className="text-cyan">Terms</Link> and <Link to="/privacy" className="text-cyan">Privacy Policy</Link>.</span></label>
          <Button type="submit" loading={busy} className="w-full">Create account</Button>
        </form>
      )}
    </AuthFrame>
  );
}

function NewPasswordForm({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (pw.length < 8) return setErr("Use at least 8 characters.");
    setBusy(true); setErr(null);
    try { await updateUser({ password: pw }); onDone(); } catch (e) { setErr(authMessage(e)); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      {err && <Notice tone="bad">{err}</Notice>}
      <label className="block"><Label>New password</Label><Input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
      <Button type="submit" loading={busy} className="w-full">Save new password</Button>
    </form>
  );
}

export function ResetPassword() {
  const nav = useNavigate();
  return <AuthFrame title="Choose a new password" sub="You're signed in from your reset link."><Card className="p-5"><NewPasswordForm onDone={() => nav("/app")} /></Card></AuthFrame>;
}

/** Shows the set-new-password dialog wherever the recovery link lands. */
export function RecoveryGate({ children }: { children: ReactNode }) {
  const { recovery, clearRecovery, ready, signedIn, callbackMessage } = useAuth();
  const nav = useNavigate();
  const continued = useRef(false);
  useEffect(() => {
    if (!continued.current && ready && signedIn && callbackMessage === "Email confirmed. Welcome to KIKOA AI." && readEntry()?.pending) {
      continued.current = true;
      if (window.location.pathname + window.location.search !== continueUrl) nav(continueUrl, { replace: true });
    }
  }, [ready, signedIn, callbackMessage, nav]);
  return (
    <>
      {children}
      <Modal open={recovery} onClose={clearRecovery} title="Set a new password"><NewPasswordForm onDone={clearRecovery} /></Modal>
    </>
  );
}
