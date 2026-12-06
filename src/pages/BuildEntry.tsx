import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowRight, ArrowUp, CreditCard, Workflow, X } from "lucide-react";
import { useAuth } from "../lib/auth";
import { api } from "../lib/api";
import { clearEntry, continueUrl, emptyEntry, readEntry, saveEntry, type EntryDraft } from "../lib/entry-draft";
import { ENTRY_TEMPLATES, type EntryTemplate } from "../lib/entry-templates";
import TemplateView from "./EntryTemplate";
import "./Entry.css";

const nextParam = encodeURIComponent(continueUrl);
export default function BuildEntry() {
  const { ready, signedIn } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [draft, setDraft] = useState(() => readEntry() ?? emptyEntry());
  const [filter, setFilter] = useState("All");
  const [preview, setPreview] = useState<EntryTemplate | null>(null);
  const [intro, setIntro] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [price, setPrice] = useState<number | null>(null);
  useEffect(() => { let active = true; api.get<{ plan:number; build:number }>("/public/entry-pricing").then(p => { if (active && Number.isSafeInteger(p.plan + p.build)) setPrice(p.plan + p.build); }).catch(() => {}); return () => { active = false; }; }, []);
  const submitting = useRef(false);
  const resumed = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const show = intro || preview !== null;
  useEffect(() => {
    if (show && !dialog.current?.open) dialog.current?.showModal();
    if (!show && dialog.current?.open) dialog.current.close();
  }, [show]);
  const close = () => { setIntro(false); setPreview(null); requestAnimationFrame(() => opener.current?.focus()); };

  const update = (idea: string, template: string) => {
    const d = { ...draft, id: draft.pending ? emptyEntry().id : draft.id, idea, template, pending: false };
    setDraft(d); saveEntry(d); setStatus("");
  };
  const start = useCallback(async (d: EntryDraft) => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setStatus("");
    const t = ENTRY_TEMPLATES.find(item => item.id === d.template);
    try {
      const name = t?.name ?? d.idea.trim().split(/\s+/).slice(0, 6).join(" ").slice(0, 70);
      const r = await api.post<{ project: { id: string } }>("/projects", {
        name, idea: d.idea.trim(), projectType: t?.type, entryTemplate: t?.id, entryId: d.id, entryMaxCoins: d.maxCoins,
      }, { idempotent: d.id });
      clearEntry(d.id);
      nav(`/app/projects/${r.project.id}`, { replace: true });
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not open the project. Your idea is saved, so you can try again.");
    } finally { submitting.current = false; setBusy(false); }
  }, [nav]);
  useEffect(() => {
    if (!ready || !signedIn || params.get("resume") !== "1" || resumed.current) return;
    resumed.current = true;
    const saved = readEntry();
    if (saved?.pending && saved.idea.trim().length >= 20) void start(saved);
  }, [ready, signedIn, params, start]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!ready || busy) return;
    if (draft.idea.trim().length < 20) { setStatus("Describe your idea in at least 20 characters."); input.current?.focus(); return; }
    const d = { ...draft, pending: true, idea: draft.idea.trim(), maxCoins: price ?? undefined };
    const persisted = saveEntry(d);
    setDraft(d);
    if (signedIn) void start(d);
    else { if (!persisted) setStatus("This browser is blocking local storage. Allow it so your idea survives email confirmation."); opener.current = sendButton.current; setIntro(true); }
  };

  return <main className="k-builder">
    <header className="k-entry-head"><div>
      <Link to="/" aria-label="Kikoa home"><img src="/kikoa/brand.webp" width="117" height="35" alt="Kikoa" /></Link>
      <Link to={signedIn ? "/app" : `/login?next=${encodeURIComponent("/build")}`}>{signedIn ? "Studio" : "sign in"}</Link>
    </div></header>
    <section className="k-entry-hero">
      <div className="k-entry-stage">
        <h1 className="sr-only">What will you build?</h1>
        <img className="k-entry-heading" src="/kikoa/heading.webp" width="577" height="172" alt="" fetchPriority="high" />
        <form className="k-entry-composer" onSubmit={submit}>
          {draft.template && <button type="button" className="k-entry-chip" onClick={() => update(draft.idea, "")} aria-label="Remove selected template">{ENTRY_TEMPLATES.find(t => t.id === draft.template)?.name} <X size={13} /></button>}
          <textarea ref={input} value={draft.idea} onChange={e => update(e.target.value, draft.template)}
            placeholder="Describe your website or app..." aria-label="Describe your website or app" maxLength={8000} rows={2} disabled={busy} />
          <button type="submit" className="k-entry-send" ref={sendButton} disabled={!ready || busy} aria-label="Send first prompt"><ArrowUp aria-hidden /></button>
        </form>
        {signedIn && price !== null && <p className="k-entry-status">Planning and the first build use up to {price} AI Coins.</p>}
        {busy && <p className="k-entry-status" role="status">Opening your project…</p>}
        {status && <p className="k-entry-status" role="alert">{status}</p>}
      </div>
    </section>
    <section className="k-gallery" aria-labelledby="k-gallery-title">
      <h2 id="k-gallery-title">Start from a template</h2>
      <div className="k-filter" aria-label="Filter templates">
        {["All","Websites","Apps"].map(f => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}
      </div>
      <div className="k-entry-grid">
        {ENTRY_TEMPLATES.filter(t => filter === "All" || t.category === filter).map(t => <button className="k-template" key={t.id} type="button" onClick={e => { opener.current = e.currentTarget; setPreview(t); }}>
          {t.id === "relay" || t.id === "payline" ? <div className={`k-thumb k-thumb-${t.id}`}>{t.id === "relay" ? <Workflow /> : <CreditCard />}<span>{t.name}</span></div>
          : <img className={`k-thumb k-thumb-${t.id}`} src={`/kikoa/${t.id}.webp`} alt="" width="267" height="200" />}
          <span className="k-template-line"><strong>{t.name}</strong><ArrowRight aria-hidden size={17} /></span>
          <span className="k-template-kind">{t.kind}</span>
        </button>)}
      </div>
    </section>
    <dialog ref={dialog} className={`k-entry-dialog ${preview ? "k-entry-preview" : ""}`} onCancel={e => { e.preventDefault(); close(); }} aria-labelledby="k-dialog-title">
      <div className="k-entry-dialog-head"><div><h2 id="k-dialog-title">{preview?.name ?? "Create an account to build your project."}</h2>{preview && <p>{preview.kind}</p>}</div>
        <button type="button" className="k-close" onClick={close} aria-label="Close"><X size={22} /></button></div>
      {preview ? <>
        <TemplateView key={preview.id} template={preview} />
        <footer><button className="k-primary" type="button" onClick={() => { update(preview.idea, preview.id); close(); requestAnimationFrame(() => { input.current?.focus(); input.current?.scrollIntoView({ block: "center" }); }); }}>Use this template <ArrowRight size={16} /></button></footer>
      </> : intro ? <>
        <p className="k-auth-note">Your idea and template stay on this browser. Open the confirmation link here to continue. {price !== null && `Planning and the first build use up to ${price} AI Coins.`}</p>
        <footer><Link className="k-primary" to={`/register?next=${nextParam}`}>Create an account</Link><Link to={`/login?next=${nextParam}`}>Sign in</Link></footer>
      </> : null}
    </dialog>
  </main>;
}
