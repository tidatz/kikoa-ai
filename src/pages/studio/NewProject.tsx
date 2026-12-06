import { useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { useNavigate, useSearchParams, Link } from "react-router";
import { ArrowLeft, ArrowRight, Coins, FileText, Image as ImageIcon, LayoutTemplate, Link2, ListChecks, Paperclip, Sparkles, X } from "lucide-react";
import { Button, Input, Label, Notice, Select, useApi, useToast } from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { COIN_TOP_UP_PATH } from "../../lib/coin-top-up";
import { TEMPLATES } from "../../lib/templates";
import { BUILDER_PROMPT_LIMIT, BUILDER_REFERENCE_LIMIT, BUILDER_UPLOAD_ACCEPT, BUILDER_IMAGE_LIMIT, BUILDER_PDF_LIMIT, BUILDER_MEDIA_BYTE_LIMIT, BUILDER_IMAGE_BYTE_LIMIT, BUILDER_DOCUMENT_BYTE_LIMIT } from "../../lib/attachment-limits";
const TEXT_SCAFFOLD = "Goal and audience:\n\nPages or screens:\n\nWhat visitors should be able to do:\n\nVisual direction and examples:\n\nAnything to leave out:\n";
const EXAMPLE = "Build a mobile-first site for an Arusha restaurant. Include a home page, a menu with Swahili names and TZS prices, opening hours, a map link, and a table reservation request. Use warm natural colors and make the booking button easy to reach.";
const TYPES = [
  ["", "Let KIKOA suggest a type"], ["business_website", "Business website"], ["landing_page", "Landing page"], ["portfolio_website", "Portfolio"],
  ["restaurant_website", "Restaurant / hotel"], ["educational_website", "School / education"], ["blog", "Blog / news"], ["ecommerce_website", "E-commerce catalogue"],
  ["real_estate_website", "Real estate"], ["institutional_website", "Church / institution"], ["documentation", "Documentation"], ["saas_app", "SaaS web application"],
  ["booking_system", "Booking / appointments"], ["crm_system", "CRM"], ["inventory_system", "Inventory / POS"], ["management_system", "Management system"],
  ["dashboard", "Financial / business dashboard"], ["pwa", "Installable web app (PWA)"],
];
type Template = (typeof TEMPLATES)[number];
type Reference = { key?: string; url?: string; label: string; kind: "link" | "image" | "pdf" | "file"; size?: number };

function defaultProjectName(idea: string) {
  const lead = idea.replace(/^\s*(?:goal and audience:|build|create|make|design|nataka|tengeneza)[\s:]+/i, "").split(/[.?!\n]/)[0].trim();
  const compact = lead.split(/\s+/).slice(0, 7).join(" ").slice(0, 70);
  return compact.length < 2 ? "New project" : compact;
}

export function StudioComposer({ template }: { template?: Template }) {
  const { me, refresh } = useAuth();
  const { data: estimate, loading: pricingLoading, error: pricingError, reload: reloadPricing } = useApi<{ plan: number }>("/estimate");
  const nav = useNavigate();
  const toast = useToast();
  const [name, setName] = useState(template ? `My ${template.name}` : "");
  const [idea, setIdea] = useState(template?.idea ?? "");
  const [type, setType] = useState(template?.type ?? "");
  const [references, setReferences] = useState<Reference[]>([]);
  const [url, setUrl] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const busyLock = useRef(false);
  const lastSubmission = useRef<{ fingerprint: string; entryId: string } | null>(null);
  const uploadLock = useRef(false);
  const cost = typeof estimate?.plan === "number" ? estimate.plan : null;
  const canAfford = me != null && cost != null && me.balance >= cost;

  async function upload(files: File[]) {
    if (!files.length || uploadLock.current || busyLock.current) return;
    const remaining = BUILDER_REFERENCE_LIMIT - references.length;
    if (remaining < 1) return;
    uploadLock.current = true;
    setUploading(true);
    let slots = remaining;
    let images = references.filter((r) => r.kind === "image").length;
    let pdfs = references.filter((r) => r.kind === "pdf").length;
    let mediaBytes = references.reduce((sum, r) => sum + ((r.kind === "image" || r.kind === "pdf") ? r.size ?? 0 : 0), 0);
    try {
      for (const file of files) {
        if (slots < 1) { toast("info", "All six reference slots are in use."); break; }
        try {
          const image = /^image\//i.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name);
          const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
          if (file.size > (image ? BUILDER_IMAGE_BYTE_LIMIT : BUILDER_DOCUMENT_BYTE_LIMIT)) throw new Error(image ? "Images must be 3 MB or less." : "Documents must be 1 MB or less.");
          if (image && images >= BUILDER_IMAGE_LIMIT) throw new Error("At most two images per brief.");
          if (pdf && pdfs >= BUILDER_PDF_LIMIT) throw new Error("At most one PDF per brief.");
          if ((image || pdf) && mediaBytes + file.size > BUILDER_MEDIA_BYTE_LIMIT) throw new Error("Images and PDFs together must be 4 MB or less.");
          const r = await api.upload(file);
          const kind = r.kind === "image" || r.kind === "pdf" ? r.kind : "file";
          setReferences((prev) => [...prev, { key: r.key, label: r.name, kind, size: r.size }]);
          slots--;
          if (kind === "image") images++;
          if (kind === "pdf") pdfs++;
          if (kind === "image" || kind === "pdf") mediaBytes += r.size;
        } catch (e) { toast("bad", `${file.name}: ${(e as Error).message}`); }
      }
    } finally {
      setUploading(false);
      uploadLock.current = false;
    }
  }

  function addLink() {
    setReferenceError(null);
    if (uploadLock.current || busyLock.current || references.length >= BUILDER_REFERENCE_LIMIT) return;
    try {
      const link = new URL(url.trim());
      if (!["https:", "http:"].includes(link.protocol) || link.username || link.password || link.href.length > 500) throw new Error();
      if (references.some((r) => r.url === link.href)) { setReferenceError("This link is already attached."); return; }
      setReferences((prev) => [...prev, { url: link.href, label: link.hostname + (link.pathname === "/" ? "" : link.pathname), kind: "link" }]);
      setUrl("");
      setLinkOpen(false);
      promptRef.current?.focus();
    } catch { setReferenceError("Enter a public HTTP or HTTPS link, up to 500 characters."); }
  }

  function insertExample(text: string) {
    if (idea.trim()) {
      const end = promptRef.current?.selectionEnd ?? idea.length;
      setIdea((s) => `${s.slice(0, end)}\n\n${text}\n${s.slice(end)}`.slice(0, BUILDER_PROMPT_LIMIT));
    } else setIdea(text);
    requestAnimationFrame(() => promptRef.current?.focus());
  }

  function paste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.files).filter((f) => /^(image\/|application\/pdf$)/.test(f.type));
    if (!files.length) return;
    if (!e.clipboardData.getData("text/plain")) e.preventDefault();
    void upload(files);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busyLock.current || uploadLock.current || !canAfford) return;
    if (idea.trim().length < 20) { setError("Add a little more detail, at least 20 characters."); promptRef.current?.focus(); return; }
    if (linkOpen && url.trim()) { setReferenceError("Add the link or close this field before continuing."); linkRef.current?.focus(); return; }
    busyLock.current = true;
    setError(null);
    setBusy(true);
    try {
      const submission = {
        name: name.trim() || defaultProjectName(idea),
        idea: idea.trim(),
        projectType: type || undefined,
        references: references.map(({ key, url }) => ({ key, url })),
      };
      const fingerprint = JSON.stringify(submission);
      if (lastSubmission.current?.fingerprint !== fingerprint) lastSubmission.current = { fingerprint, entryId: crypto.randomUUID() };
      const entryId = lastSubmission.current.entryId;
      const r = await api.post("/projects", { ...submission, entryId }, { idempotent: entryId });
      nav(`/app/projects/${r.project.id}`);
      void refresh().catch(() => {});
    } catch (e) { setError((e as Error).message); }
    finally { busyLock.current = false; setBusy(false); }
  }

  return (
    <form id="new-project-composer" className="studio-composer" onSubmit={submit} aria-label="New project">
      <header className="studio-composer-head">
        <div className="studio-composer-identity"><span className="studio-composer-icon"><Sparkles className="size-4" aria-hidden="true" /></span><div><label htmlFor="studio-idea">Project brief</label><p>Write in Kiswahili or English.</p></div></div>
        <button className="studio-quiet" type="button" onClick={() => insertExample(TEXT_SCAFFOLD)} disabled={busy}><ListChecks size={16} aria-hidden="true" /> Add brief structure</button>
      </header>
      {error && <div role="alert"><Notice tone="bad">{error}</Notice></div>}
      <textarea id="studio-idea" ref={promptRef} className="studio-brief" minLength={20} maxLength={BUILDER_PROMPT_LIMIT} rows={5} value={idea} onChange={(e) => setIdea(e.target.value)} onPaste={paste} placeholder="I want to build a website or app that…" aria-describedby="studio-idea-hint" disabled={busy} required />
      <div className="studio-idea-meta" id="studio-idea-hint"><button type="button" className="studio-text-link" onClick={() => insertExample(EXAMPLE)} disabled={busy}>Insert an example</button><span>{idea.length.toLocaleString()} / {BUILDER_PROMPT_LIMIT.toLocaleString()}</span></div>
      <details className="studio-metadata">
        <summary>Project name and type <span>Optional</span></summary>
        <div className="studio-metadata-grid">
          <label><Label>Project name</Label><Input minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="KIKOA can name it from the brief" disabled={busy} /></label>
          <label><Label>Project type</Label><Select value={type} onChange={(e) => setType(e.target.value)} disabled={busy}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
        </div>
      </details>
      {!!references.length && <ul className="studio-ref-list" aria-label="Attached references">
        {references.map((ref, i) => {
          const Icon = ref.kind === "image" ? ImageIcon : ref.kind === "link" ? Link2 : FileText;
          return <li key={ref.key ?? ref.url ?? i}><Icon size={14} aria-hidden="true" /><span title={ref.label}>{ref.label}</span><button type="button" aria-label={`Remove ${ref.label}`} onClick={() => setReferences((all) => all.filter((_, j) => i !== j))} disabled={busy}><X size={15} aria-hidden="true" /></button></li>;
        })}
      </ul>}
      {linkOpen && <div className="studio-add-link">
        <div className="studio-link-row">
          <input ref={linkRef} inputMode="url" type="text" aria-label="Public reference URL" placeholder="https://example.com" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={500} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } }} />
          <Button type="button" variant="outline" onClick={addLink} disabled={!url.trim() || uploading || busy || references.length >= BUILDER_REFERENCE_LIMIT}>Add</Button>
          <button type="button" className="studio-quiet" aria-label="Close link field" onClick={() => { setLinkOpen(false); setReferenceError(null); setUrl(""); }}><X size={17} aria-hidden="true" /></button>
        </div>
        {referenceError && <p role="alert" className="text-[13px] text-bad mt-1">{referenceError}</p>}
      </div>}
      <div className="studio-composer-footer">
        <div className="studio-attach">
          <input ref={fileRef} type="file" hidden multiple accept={BUILDER_UPLOAD_ACCEPT} onChange={(e) => { void upload(Array.from(e.currentTarget.files ?? [])); e.currentTarget.value = ""; }} />
          <button className="studio-quiet" type="button" aria-describedby="studio-upload-hint" onClick={() => fileRef.current?.click()} disabled={uploading || busy || references.length >= BUILDER_REFERENCE_LIMIT}><Paperclip size={16} aria-hidden="true" />{uploading ? "Uploading…" : "Attach files"}</button>
          <button className="studio-quiet" type="button" aria-expanded={linkOpen} disabled={uploading || busy || references.length >= BUILDER_REFERENCE_LIMIT} onClick={() => { setLinkOpen((open) => !open); requestAnimationFrame(() => linkRef.current?.focus()); }}><Link2 size={16} aria-hidden="true" /> Add link</button>
          <span title="Up to six references">{references.length}/{BUILDER_REFERENCE_LIMIT}</span>
        </div>
        <Button className="studio-primary" type="submit" loading={busy} disabled={uploading || !canAfford || idea.trim().length < 20}>Generate plan <ArrowRight size={16} aria-hidden="true" /></Button>
      </div>
      <p id="studio-upload-hint" className="studio-upload-hint">PNG, JPEG, WebP, GIF, PDF or UTF-8 text/code. Up to 2 images (3 MB each), 1 PDF (1 MB), and 4 MB of media total.</p>
      <div className="studio-quote">
        <span><Coins size={15} aria-hidden="true" />{cost != null ? <><strong>{cost} AI Coin{cost === 1 ? "" : "s"}</strong> for planning</> : pricingLoading ? "Checking planning cost…" : "Planning cost unavailable"}{me ? ` · ${me.balance} available` : ""}</span>
        <span>Review the plan before starting the build.</span>
      </div>
      {pricingError && <div className="mt-2"><button className="studio-text-link" type="button" onClick={() => reloadPricing()}>Retry price lookup</button></div>}
      {!me && <div className="mt-2"><button className="studio-text-link" type="button" onClick={() => { void refresh().catch(() => {}); }}>Refresh account balance</button></div>}
      {me && cost != null && me.balance < cost && <p className="mt-2 text-[13px] text-warn">Not enough Coins. <Link className="studio-text-link" to={COIN_TOP_UP_PATH}>Buy AI Coins</Link></p>}
    </form>
  );
}

export default function NewProject() {
  const [params] = useSearchParams();
  const template = TEMPLATES.find((t) => t.id === params.get("template"));
  return (
    <div className="studio-page fade-in">
      <Link to="/app" className="studio-text-link studio-back"><ArrowLeft size={16} aria-hidden="true" /> Studio Overview</Link>
      <section className="studio-stage" aria-labelledby="studio-new-title">
        <div className="studio-stage-art" aria-hidden="true" />
        <div className="studio-stage-copy">
          <p className="studio-kicker"><Sparkles size={14} aria-hidden="true" /> AI BUILDER / NEW PROJECT</p>
          <h1 id="studio-new-title">Give your idea <em>a shape.</em></h1>
          <p>Tell KIKOA what you want. It will draft a plan, then open your workspace with chat and preview.</p>
        </div>
        <StudioComposer key={template?.id ?? "blank"} template={template} />
      </section>
      <div className="studio-tip"><LayoutTemplate size={20} aria-hidden="true" /><div><strong>Prefer to start with something real?</strong><p>Explore editable starter projects instead of a blank brief.</p></div><Link to="/app/templates" className="studio-text-link">Browse templates <ArrowRight size={15} aria-hidden="true" /></Link></div>
    </div>
  );
}
