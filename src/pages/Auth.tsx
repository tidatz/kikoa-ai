import {confirmationCopy} from "../lib/template-intent";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams, Navigate } from "react-router";
import { Eye, EyeOff } from "lucide-react";
import { login, signup, requestPasswordRecovery, updateUser, oauthLogin, AuthError, MissingIdentityError } from "@netlify/identity";
import { Button, Input, Label, Notice, Modal } from "../components/ui";
import { useAuth } from "../lib/auth";
import { authNext, continueUrl, readEntry } from "../lib/entry-draft";
import { rememberCheckoutNext, takeCheckoutNext, trustedCheckoutNext } from "../lib/checkout-intent";
import { COIN_TOP_UP_PATH } from "../lib/coin-top-up";
import "./AuthEntry.css";

const OAUTH_NEXT = "kikoa.oauth.next";
const consent = <>I agree to the <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy Policy</Link>.</>;

function authMessage(e: unknown) {
  if (e instanceof MissingIdentityError) return "Sign-in is not available on this deployment yet.";
  if (e instanceof AuthError) {
    if (e.status === 401) return "Invalid email or password.";
    if (e.status === 403) return "This sign-in method is not available.";
    if (e.status === 422) return "Check your email and use a password of at least 8 characters.";
    if (e.status === 429) return "Too many attempts. Please wait a few minutes.";
    return e.message;
  }
  return e instanceof Error ? e.message : "Something went wrong.";
}
const errorText = (s: string | null) => s ? <p className="k-auth-notice" role="alert">{s}</p> : null;

function AuthFrame({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return <main className="k-auth-page"><section className="k-auth-card" aria-labelledby="k-auth-title">
    <header className="k-auth-hero">
      <Link className="k-auth-brand" to="/" aria-label="Kikoa home"><img src="/kikoa/brand.webp" width="117" height="35" alt="Kikoa" /></Link>
      <h1 id="k-auth-title">{title}</h1><p>{sub}</p>
    </header>
    <div className="k-auth-content">{children}</div>
  </section></main>;
}
function GoogleButton({ next, consentRequired = false, agree = true, onError }: { next: string; consentRequired?: boolean; agree?: boolean; onError: (s: string | null) => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/.netlify/identity/settings", { signal: controller.signal, credentials:"same-origin", headers:{accept:"application/json"} })
      .then(r => r.ok ? r.json() : null).then(x => setEnabled(x?.external?.google === true))
      .catch(() => { if(!controller.signal.aborted) setEnabled(false); });
    return () => controller.abort();
  }, []);
  const open = () => {
    onError(null);
    if (consentRequired && !agree) { onError("Please accept the Terms and Privacy Policy to create an account."); return; }
    try { localStorage.setItem(OAUTH_NEXT, JSON.stringify({ next, deadline: Date.now() + 20 * 60_000 })); }
    catch { onError("This browser cannot save the sign-in return address. Enable browser storage or use email."); return; }
    setBusy(true);
    try { oauthLogin("google"); }
    catch (e) { if (!(e instanceof Error) || !e.message.includes("Redirecting to OAuth provider")) { setBusy(false); onError(authMessage(e)); } }
  };
  return <>
    <button type="button" className="k-auth-google" disabled={enabled !== true || busy} onClick={open}>
      <svg aria-hidden width="22" height="22" viewBox="0 0 48 48"><path fill="#4285F4" d="M46 24.5c0-1.6-.14-3.1-.41-4.5H24v8.52h12.33a10.54 10.54 0 0 1-4.57 6.91v5.74h7.4C43.49 37.18 46 31.32 46 24.5z"/><path fill="#34A853" d="M24 47c6.21 0 11.42-2.06 15.23-5.6l-7.4-5.73c-2.06 1.38-4.7 2.18-7.83 2.18-6 0-11.08-4.04-12.9-9.48H3.44v5.92A23 23 0 0 0 24 47z"/><path fill="#FBBC05" d="M11.1 28.37a13.8 13.8 0 0 1 0-8.74v-5.92H3.44a23 23 0 0 0 0 20.58l7.66-5.92z"/><path fill="#EA4335" d="M24 10.15c3.38 0 6.42 1.16 8.8 3.44l6.59-6.59C35.41 3.3 30.21 1 24 1A23 23 0 0 0 3.44 13.71l7.66 5.92c1.82-5.44 6.9-9.48 12.9-9.48z"/></svg>
      {busy ? "Opening Google…" : "Continue with Google"}
    </button>
    {enabled === false && <p className="k-auth-help mt-2">Google sign-in is not available. You can continue with email.</p>}
    <div className="k-auth-or">or</div>
  </>;
}

function EmailField({ email, onChange }: { email: string; onChange: (v:string) => void }) {
  return <label className="k-auth-label">Email address<input className="k-auth-input" type="email" autoComplete="email" placeholder="you@example.com" required value={email} onChange={e=>onChange(e.target.value)} /></label>;
}

function PasswordField({ value, onChange, create = false }: { value: string; onChange: (v:string) => void; create?: boolean }) {
  const [show, setShow] = useState(false);
  const id = useId();
  return <div><label className="k-auth-label" htmlFor={id}>Password</label><div className="k-auth-password">
    <input className="k-auth-input" id={id} type={show ? "text" : "password"} autoComplete={create ? "new-password" : "current-password"} minLength={create ? 8 : undefined} value={value} onChange={e=>onChange(e.target.value)} required />
    <button type="button" className="k-auth-eye" aria-label={show ? "Hide password" : "Show password"} aria-controls={id} onClick={() => setShow(v=>!v)}>{show ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}</button>
  </div></div>;
}

export function Login() {
  const [params] = useSearchParams();
  const { refresh, signedIn, ready } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [forgot, setForgot] = useState(params.get("recover") === "1"); const [sent, setSent] = useState(false);
  const next = authNext(params.get("next"));
  if (ready && signedIn) return <Navigate to={next} replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      if (forgot) { await requestPasswordRecovery(email.trim()); setSent(true); }
      else { await login(email.trim(), password); await refresh(); nav(next, { replace:true }); }
    } catch (e) { setErr(authMessage(e)); } finally { setBusy(false); }
  };
  const changeMode = () => { setForgot(!forgot); setSent(false); setErr(null); };
  return <AuthFrame title={forgot ? "Reset your password" : "Welcome back"} sub={forgot ? "We'll email you a secure reset link." : trustedCheckoutNext(next) ? (next === COIN_TOP_UP_PATH ? "Sign in to continue to Coin checkout." : "Sign in to continue to your selected plan.") : "Continue building your project."}>
    {errorText(err)}
    {!forgot && <GoogleButton next={next} onError={setErr} />}
    {sent ? <p className="k-auth-notice" role="status">If an account exists for {email}, a reset link is on its way.</p> :
    <form onSubmit={submit} className="k-auth-form">
      <EmailField email={email} onChange={setEmail} />
      {!forgot && <><PasswordField value={password} onChange={setPassword} /><button type="button" className="k-auth-textbtn" onClick={changeMode}>Forgot password?</button></>}
      <button type="submit" className="k-auth-main" disabled={busy}>{busy ? "Please wait…" : forgot ? "Send reset link" : "Sign in"}</button>
    </form>}
    {forgot ? <p className="k-auth-alt"><button type="button" className="k-auth-textbtn" onClick={changeMode}>Back to sign in</button></p>
      : <p className="k-auth-alt">New to Kikoa? <Link to={`/register?next=${encodeURIComponent(next)}`}>Create account</Link></p>}
  </AuthFrame>;
}

export function Register() {
  const [params] = useSearchParams();
  const next = authNext(params.get("next"));
  const building = next === continueUrl;
  const checkout = trustedCheckoutNext(next);
  const { refresh, signedIn, ready } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [pending, setPending] = useState(false);
  if (ready && signedIn) return <Navigate to={next} replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      const u = await signup(email.trim(), password);
      if (u.confirmedAt) { await login(email.trim(), password); await refresh(); nav(next, { replace:true }); }
      else {
        if(next.startsWith("/build?copy=")) confirmationCopy(u.id,next);
        if (checkout) {
          try { rememberCheckoutNext(window.localStorage, checkout, u.id); } catch { /* Storage is restricted in this browser. */ }
        }
        setPending(true);
      }
    } catch (e) { setErr(authMessage(e)); } finally { setBusy(false); }
  };
  return <AuthFrame title="Create an account" sub={building ? "Your project draft is ready." : checkout ? (checkout === COIN_TOP_UP_PATH ? "Create an account to continue to Coin checkout." : "Create an account to continue to your selected plan.") : "Start building your project."}>
    {errorText(err)}
    {pending ? <p className="k-auth-notice" role="status">Check {email} for a confirmation link. {building ? "Open the link in this browser to continue your saved project." : checkout ? (checkout === COIN_TOP_UP_PATH ? "Open the link in this browser to continue to Coin checkout." : "Open the link in this browser to continue to your selected plan.") : "After confirming you’ll land in your Studio."}</p> : <>
      <GoogleButton next={next} consentRequired agree={agree} onError={setErr} />
      <form onSubmit={submit} className="k-auth-form">
        <EmailField email={email} onChange={setEmail} />
        <PasswordField value={password} onChange={setPassword} create />
        <label className="k-auth-terms"><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)} required /><span>{consent}</span></label>
        <button type="submit" className="k-auth-main" disabled={busy}>{busy ? "Please wait…" : "Create account"}</button>
      </form>
    </>}
    <p className="k-auth-alt">Already have an account? <Link to={`/login?next=${encodeURIComponent(next)}`}>Sign in</Link></p>
  </AuthFrame>;
}

function NewPasswordForm({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (pw.length < 8) return setErr("Use at least 8 characters.");
    setBusy(true); setErr(null);
    try { await updateUser({ password: pw }); onDone(); } catch (e) { setErr(authMessage(e)); } finally { setBusy(false); }
  };
  return <form onSubmit={submit} className="space-y-4">
    {err && <Notice tone="bad">{err}</Notice>}
    <label className="block"><Label>New password</Label><Input type="password" autoComplete="new-password" value={pw} onChange={e=>setPw(e.target.value)} required /></label>
    <Button type="submit" loading={busy} className="w-full">Save new password</Button>
  </form>;
}

export function ResetPassword() {
  const nav = useNavigate();
  const {ready, signedIn, recovery, clearRecovery} = useAuth();
  if (!ready) return <AuthFrame title="Checking your reset link" sub="Please wait…"><span role="status">Verifying session…</span></AuthFrame>;
  if (!signedIn || !recovery) return <AuthFrame title="Reset link unavailable" sub="Open the latest reset link from your email.">
    <Link className="k-auth-main" to={signedIn ? "/build" : "/login?recover=1"}>{signedIn ? "Return to builder" : "Request another link"}</Link>
  </AuthFrame>;
  return <AuthFrame title="Choose a new password" sub="Use at least 8 characters."><NewPasswordForm onDone={() => { clearRecovery(); nav("/build",{replace:true}); }} /></AuthFrame>;
}
export function RecoveryGate({ children }: { children: ReactNode }) {
  const { recovery, clearRecovery, ready, signedIn, callbackType, me } = useAuth();
  const nav = useNavigate();
  const location = useLocation();
  const continued = useRef(false);
  useEffect(() => {
    if (continued.current || !ready || !signedIn) return;
    let destination: string | null = null;
    if (callbackType === "confirmation") {
      let checkout: string | null = null;
      try { if (me?.user.id) checkout = takeCheckoutNext(window.localStorage, me.user.id); }
      catch { /* Use the usual confirmed-account destination. */ }
      destination = (me?.user.id && confirmationCopy(me.user.id)) || (checkout ?? (readEntry()?.pending ? continueUrl : "/build"));
    }
    if (callbackType === "oauth") {
      try {
        const intent = JSON.parse(localStorage.getItem(OAUTH_NEXT) ?? "null");
        localStorage.removeItem(OAUTH_NEXT);
        if (intent?.deadline > Date.now()) destination = authNext(intent.next);
      } catch { /* untrusted or unavailable storage */ }
      destination ??= "/build";
    }
    if (destination) {
      continued.current = true;
      if (window.location.pathname + window.location.search !== destination) nav(destination, { replace:true });
    }
  }, [ready, signedIn, callbackType, nav, me?.user.id]);
  return <>{children}
    <Modal open={ready && signedIn && recovery && !/^\/reset-password\/?$/i.test(location.pathname)} onClose={clearRecovery} title="Set a new password"><NewPasswordForm onDone={clearRecovery} /></Modal>
  </>;
}
