import {rememberCopy,pendingCopy,finishCopy} from "../lib/template-intent";
import "./Smart.css";
import {lazy,Suspense} from "react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { ArrowRight, ArrowUp, ShoppingBag, CalendarDays, MessagesSquare, X, Menu, FileText } from "lucide-react";
import { useAuth } from "../lib/auth";
import { COIN_TOP_UP_PATH } from "../lib/coin-top-up";
import { api, ApiError } from "../lib/api";
import { clearEntry, continueUrl, emptyEntry, readEntry, saveEntry, type EntryDraft } from "../lib/entry-draft";
import { ENTRY_TEMPLATES, type EntryTemplate } from "../lib/entry-templates";
import EntryRecent from "../components/EntryRecent";
import AttachmentPicker, { prepareBuilderAttachments, uploadBuilderAttachments, type AttachmentSelection } from "../components/AttachmentPicker";
import { BUILDER_PROMPT_LIMIT } from "../lib/attachment-limits";
import { readEntryFiles, saveEntryFiles } from "../lib/entry-files";
import "./Entry.css";

const templateArtwork = new Set(["zuri","soko","flowdesk","stockroom"]);
const systemDetails: Record<EntryTemplate["id"], [string,string]> = {
  zuri:["Maombi ya chumba yanahifadhiwa. Mapokezi yana akaunti ya kuthibitisha au kukataa maombi; chumba kilekile hakiwezi kuthibitishwa mara mbili kwa tarehe zinazogongana.","Room requests persist. Signed-in staff confirm or decline them; the same room cannot be confirmed for overlapping dates."],
  soko:["Orodha ya bidhaa, kikapu, maombi ya oda yanayohifadhiwa na usimamizi wa bidhaa. Hatua ya oda haitoi malipo.","Product catalogue, cart, persistent order requests and product management. An order request does not charge the customer."],
  flowdesk:["Hifadhi kampuni, mawasiliano, hatua za mauzo na tarehe za kufuatilia kwa timu yako.","Store companies, contacts, sales stages and follow-up dates for your team."],
  stockroom:["Hifadhi katalogi ya SKU na mabadiliko ya stoo. Mfumo haukubali kutoa zaidi ya kiasi kilichopo.","Store SKUs and inventory movements. Stock cannot fall below zero."],
  relay:["Hifadhi ratiba za kazi, mihimili ya hatua na kumbukumbu za utekelezaji. Ratiba otomatiki huhitaji usanidi wake.","Store task workflows and execution logs. Scheduled runs require separate setup."],
  payline:["Hifadhi ankara na miamala. Malipo halisi yanahitaji akaunti yako ya Snippe na usanidi wake.","Store invoices and transactions. Live payments require your own configured Snippe account."],
  baraza:["Akaunti za wanachama, machapisho na ujumbe binafsi unaohifadhiwa.","Member accounts, posts and persistent private messages."],
};
const WorkflowGallery=lazy(()=>import("../components/WorkflowGallery"));
const nextParam = encodeURIComponent(continueUrl);
export default function BuildEntry() {
  const auth = useAuth();
  return <BuildScreen key={auth.ready ? auth.me?.user.id ?? "guest" : "loading"} />;
}

function BuildScreen() {

  const [dark,setDark]=useState(()=>{
    try { return localStorage.getItem("kikoa.builder.theme")==="dark"; } catch { return false; }
  });
  const [sw,setSw] = useState(()=>{
    try { const lang=localStorage.getItem("kikoa.language");if(lang)return lang==="sw"; } catch {}
    return navigator.language.startsWith("sw");
  });
  const [search,setSearch] = useState("");
  const { ready, signedIn, me, logout } = useAuth();
  const location = useLocation();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [draft, setDraft] = useState(() => {
    const saved = readEntry();
    return saved && (!saved.ownerId || saved.ownerId === me?.user.id) ? saved : emptyEntry();
  });
  const [files, setFiles] = useState<File[]>([]);
  const [staging, setStaging] = useState(() => Boolean(draft.attachmentCount));
  const [fileError, setFileError] = useState("");
  const [missingFiles, setMissingFiles] = useState(false);
  const [storageOK, setStorageOK] = useState(true);
  const [funding, setFunding] = useState<"balance"|"plan"|null>(null);
  const [templateError, setTemplateError] = useState("");
  const copyId = useRef<{template: string; id: string} | null>(null);
  const fileKey = useRef(draft.attachmentDraftId);
  const selectionLock = useRef(false);
  const stagedUploads = useRef<{ id: string; references: { key: string }[] } | null>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!ready) return;
    if (!fileKey.current || !draft.attachmentCount) { setStaging(false); return; }
    let mounted = true;
    const key = fileKey.current;
    setStaging(true);
    readEntryFiles(key).then(saved => {
      if (!mounted) return;
      if (!saved?.length || saved.length !== draft.attachmentCount) setMissingFiles(true);
      else setFiles(saved);
    }).catch(() => { if (mounted) setMissingFiles(true); })
      .finally(() => { if (mounted) setStaging(false); });
    return () => { mounted = false; };
    // Read the original stored draft once on navigation and auth return.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  useEffect(() => {
    if (!["#recent", "#templates"].includes(location.hash) || (location.hash === "#recent" && !ready)) return;
    const frame = requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [location.hash, ready, signedIn]);
  const [filter, setFilter] = useState("All");
  const [preview, setPreview] = useState<EntryTemplate | null>(null);
  const [intro, setIntro] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [planPrice,setPlanPrice] = useState<number|null>(null);
  const [planOnly,setPlanOnly] = useState(false);
  const [price, setPrice] = useState<number | null>(null);
  const [pricingError,setPricingError] = useState(false);
  const [reloadPrice,setReloadPrice] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),12000);
    let active = true;
    setPricingError(false);
    api.get<{plan:number;build:number}>("/public/entry-pricing",controller.signal).then(p=>{
      if (![p.plan,p.build,p.plan+p.build].every(v=>Number.isSafeInteger(v)&&v>=0)) throw Error("Invalid price");
      if (active) { setPlanPrice(p.plan); setPrice(p.plan+p.build); }
    }).catch(()=>{if(active)setPricingError(true)}).finally(()=>clearTimeout(timeout));
    return ()=>{active=false;clearTimeout(timeout);controller.abort()};
  },[reloadPrice]);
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
  const close = () => { if (submitting.current) return; setTemplateError(""); setIntro(false); setPreview(null); requestAnimationFrame(() => opener.current?.focus()); };

  const store = (d: EntryDraft) => {
    const ownedDraft = { ...d, ownerId: me?.user.id ?? d.ownerId };
    setDraft(ownedDraft);
    return saveEntry(ownedDraft);
  };
  const update = (idea: string, template: string) => {
    const d = { ...draft, id: draft.pending ? emptyEntry().id : draft.id, idea, template, pending: false };
    store(d); setStatus(""); setFunding(null);
  };
  const saveFiles = async (next: File[], notes: string[] = []) => {
    if (selectionLock.current || submitting.current) return;
    selectionLock.current = true;
    setStaging(true);
    stagedUploads.current = null;
    setMissingFiles(false);
    const key = fileKey.current ??= crypto.randomUUID();
    setFiles(next);
    // Let concurrent edits remain visible while IndexedDB commits.
    updateAttachmentMetadata({ attachmentDraftId: next.length ? key : undefined, attachmentCount: next.length });
    let persistent = true;
    try { await saveEntryFiles(key, next); }
    catch { persistent = false; }
    setStorageOK(persistent || !next.length);
    setFileError([...notes, ...(!persistent && next.length && !signedIn ? ["This browser couldn’t save files for sign-in. Remove them before continuing, or enable browser storage."] : [])].join(" "));
    selectionLock.current = false;
    setStaging(false);
  };
  const updateAttachmentMetadata = (metadata: Pick<EntryDraft, "attachmentDraftId" | "attachmentCount">) => {
    const current = readEntry();
    const known = current && current.id === draft.id ? current : draft;
    store({ ...known, ...metadata, id: known.pending ? emptyEntry().id : known.id, pending: false });
  };
  const chooseAttachments = (selection: AttachmentSelection) => {
    const picked = prepareBuilderAttachments(selection, files);
    if (picked.files.length === files.length) setFileError(picked.notes.join(" "));
    else void saveFiles(picked.files, picked.notes);
  };
  const start = useCallback(async (d: EntryDraft, selectedFiles: File[]) => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setStatus(""); setFunding(null);
    const t = ENTRY_TEMPLATES.find(item => item.id === d.template);
    try {
      if (d.attachmentCount && d.attachmentCount !== selectedFiles.length) throw new Error("Your saved files could not be restored. Replace them, or remove missing attachments to send the prompt.");
      let upload = stagedUploads.current;
      if (!upload || upload.id !== d.id) {
        const parsed = await uploadBuilderAttachments({ files: selectedFiles, source: "files" }, []);
        if (parsed.attachments.length !== selectedFiles.length) throw new Error(parsed.notes.join(" ") || "Some attachments could not be uploaded. Review them or try again.");
        upload = { id: d.id, references: parsed.attachments.map(({ key }) => ({ key })) };
        stagedUploads.current = upload;
      }
      const name = t?.name ?? d.idea.trim().split(/\s+/).slice(0, 6).join(" ").slice(0, 70);
      const r = await api.post<{ project: { id: string } }>("/projects", {
        name, idea: d.idea.trim(), projectType: t?.type, entryTemplate: t?.id, entryId: d.id, entryMaxCoins: d.maxCoins, references: upload.references,
      }, { idempotent: d.id });
      clearEntry(d.id);
      if (d.attachmentDraftId) void saveEntryFiles(d.attachmentDraftId, []).catch(() => {});
      nav(`/app/projects/${r.project.id}`, { replace: true });
    } catch (e) {
      if (e instanceof ApiError && e.status===402) setFunding(e.details?.reason==="balance"?"balance":"plan");
      setStatus(e instanceof Error ? e.message : "Could not open the project. Your idea is saved, so you can try again.");
    } finally { submitting.current = false; setBusy(false); }
  }, [nav]);
  useEffect(() => {
    if (!ready || !signedIn || !me || params.has("copy") || params.get("resume") !== "1" || resumed.current || (draft.attachmentCount && files.length !== draft.attachmentCount)) return;
    resumed.current = true;
    if (draft.pending && draft.idea.trim().length >= 20) {
      const claimed = { ...draft, ownerId: me.user.id };
      saveEntry(claimed);
      void start(claimed, files);
    }
  }, [ready, signedIn, me, params, start, draft, files]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!ready || busy || staging || selectionLock.current) return;
    if (signedIn && !me) { setStatus("Your sign-in is still loading. Try again shortly."); return; }
    if (missingFiles || (!signedIn && files.length && !storageOK)) { setStatus("Resolve the attachment notice before sending."); return; }
    if (draft.idea.trim().length < 20) { setStatus(sw ? "Eleza wazo lako kwa angalau herufi 20." : "Describe your idea in at least 20 characters."); input.current?.focus(); return; }
    if (price === null) { setStatus("Couldn’t load the AI Coin price. Refresh before sending. Your draft is saved."); return; }
    const d = { ...draft, ownerId: me?.user.id, pending: true, idea: draft.idea.trim(), maxCoins: planOnly ? undefined : price,
      attachmentDraftId: files.length ? fileKey.current : undefined, attachmentCount: files.length };
    const persisted = store(d);
    if (signedIn) void start(d, files);
    else { if (!persisted) setStatus("This browser is blocking local storage. Allow it so your idea survives email confirmation."); opener.current = sendButton.current; setIntro(true); }
  };

  const copyLocked=signedIn && !!me && !me.features.includes("database");
  const databaseNotice=sw?"Template ya mfumo inahitaji kifurushi chenye database. Hakuna mradi ulioundwa.":"A system template requires a plan with database access. No project was created.";
  const copyLabel=!signedIn?(sw?"Ingia ili kutumia template":"Sign in to use template"):(sw?"Tumia template":"Use template");
  const [copyFailure,failCopy]=useState("");
  const autoCopy=useRef(false);
  const useTemplate = useCallback(async (template:string,existing?:string) => {
    if (!ready || submitting.current) return;
    if (!signedIn) {
      try { nav("/login?next="+encodeURIComponent(rememberCopy(template))); }
      catch { setTemplateError("Allow browser storage or sign in before copying.");failCopy("Allow browser storage or sign in before copying."); }
      return;
    }
    if(!me)return;
    if(!me.features.includes("database")){setTemplateError(databaseNotice);failCopy(databaseNotice);return;}
    submitting.current=true;
    setBusy(true);setTemplateError("");failCopy("");
    const id=existing??(copyId.current?.template===template?copyId.current.id:crypto.randomUUID());
    copyId.current={template,id};
    try {
      const result=await api.post<{project:{id:string}}>("/starters/"+template+"/copy",{copyId:id});
      finishCopy(id);
      nav("/app/projects/"+result.project.id,{replace:true});
    }catch(e){
      const legacy=e instanceof ApiError && e.code==="starter_legacy_copy";
      if(legacy){finishCopy(id);copyId.current=null;}
      const message=legacy?(sw?"Ombi hilo lilitengeneza muonekano pekee. Chagua template ya mfumo tena.":"That request created a visual-only copy. Choose the system template again.")
        :e instanceof ApiError && e.details?.reason==="database_required" ? databaseNotice : e instanceof Error?e.message:"Unable to copy template.";
      setTemplateError(message);failCopy(message);
    }finally{submitting.current=false;setBusy(false)}
  },[ready,signedIn,me,nav,databaseNotice]);
  useEffect(()=>{
    if(!ready||!signedIn||!me||!params.has("copy")||autoCopy.current)return;
    autoCopy.current=true;
    const choice=pendingCopy(params.get("copy"),me.user.id);
    if(choice)void useTemplate(choice.template,choice.id);
    else failCopy(sw?"Chagua template tena.":"Select the template again to continue.");
  },[ready,signedIn,me,params,useTemplate,sw]);

  return <main lang={sw?"sw":"en"} className="k-builder kv2" data-theme={dark?"dark":"light"}>
    <header className="k-entry-head"><div>
      <Link to="/" aria-label="Kikoa home"><img src="/kikoa/brand.webp" width="117" height="35" alt="Kikoa" /></Link>
      {signedIn ? <div className="k-entry-account">
        <Link to="/pricing" className="k-entry-pricing">Pricing</Link>
        <Link to="/app/billing" className="k-entry-coins" aria-label="View AI Coins">{me?.balance ?? "…"} AI Coins</Link>
        <details className="k-entry-menu" ref={menuRef}><summary aria-label="Open workspace menu"><Menu size={21} /></summary>
          <nav aria-label="Workspace menu" onClick={() => { if (menuRef.current) menuRef.current.open = false; }}>
            <Link to="#recent">Recent projects</Link><Link to="/app/databases">Databases</Link><Link to="/app/domains">Domains</Link>
            <Link to="/app/settings?tab=integrations">Connectors</Link><Link to="/app/deployments">Deployments</Link><Link to={COIN_TOP_UP_PATH}>Buy AI Coins</Link><Link to="/app/billing">Billing & usage</Link>
            <Link to="/app/settings">Settings</Link>{(me?.user.role === "admin" || me?.user.role === "super_admin") && <Link to="/app/admin">Admin</Link>}
            <button type="button" onClick={async () => { await logout(); nav("/", { replace: true }); }}>Sign out</button>
          </nav>
        </details>
      </div> : <div className="k-entry-account"><Link to="/pricing" className="k-entry-pricing">Pricing</Link><Link className="k-entry-signin" to={`/login?next=${encodeURIComponent("/build")}`}>Sign in</Link></div>}
    </div></header>
    {copyFailure&&!preview&&<div role="alert" className="k-copy-error">{copyFailure} {copyLocked&&<Link to="/pricing">{sw?"Angalia vifurushi":"View plans"}</Link>} {copyId.current&&!copyLocked&&<button disabled={busy} onClick={()=>void useTemplate(copyId.current!.template,copyId.current!.id)}>{sw?"Jaribu tena":"Retry copy"}</button>}</div>}
    {busy&&copyId.current&&!preview&&<div role="status" className="k-copy-error">{sw?"Inanakili mradi…":"Copying project…"}</div>}
    <section className="k-entry-hero">
      <div className="k-entry-stage">
        <div className="k-intro">
          <p>ONE PROMPT. ONE SYSTEM.</p>
          <button className="k-theme" type="button" aria-pressed={dark} onClick={()=>{
            setDark(!dark);
            try { localStorage.setItem("kikoa.builder.theme",dark?"light":"dark"); } catch {}
          }}>{sw?"Mandhari meusi":"Dark mode"}</button>
          <button className="k-lang" type="button" onClick={()=>{setSw(!sw);try{localStorage.setItem("kikoa.language",sw?"en":"sw")}catch{}}}>{sw ? "English" : "Kiswahili"}</button>
          <h1>{sw ? <>Unataka kujenga<span> nini leo?</span></> : <>What will you build<span> today?</span></>}</h1>
          <div>{sw ? "Eleza wazo lako, watumiaji na kazi kuu ya mfumo." : "Describe your idea, who it’s for and what it should do."}</div>
        </div>
        <form className="k-entry-composer" onSubmit={submit}>
          {draft.template && <button type="button" className="k-entry-chip" onClick={() => update(draft.idea, "")} aria-label="Remove selected template">{ENTRY_TEMPLATES.find(t => t.id === draft.template)?.name} <X size={13} /></button>}
          <textarea ref={input} value={draft.idea} onChange={e => update(e.target.value, draft.template)}
            placeholder={sw ? "Nijengee duka la mtandaoni lenye…" : "Build an online store with…"} aria-label="Describe your website or app" maxLength={BUILDER_PROMPT_LIMIT} rows={2} disabled={!ready || busy} />
          {files.length > 0 && <ul className="k-entry-attachments" aria-label="Attached references">{files.map((file, index) => <li key={`${file.name}-${index}`}>
            <FileText size={14} aria-hidden /><span title={file.name}>{file.name}</span><button type="button" disabled={staging || busy}
              aria-label={`Remove ${file.name}`} onClick={() => void saveFiles(files.filter((_, i) => i !== index))}><X size={14} aria-hidden /></button>
          </li>)}</ul>}
          <AttachmentPicker wrapperClassName="k-entry-add" className="k-entry-add-button" disabled={!ready || busy || staging} onSelect={chooseAttachments} />
          <button type="button" className="k-draft-info" aria-pressed={planOnly} disabled={busy || staging} onClick={()=>setPlanOnly(!planOnly)}>
            {planOnly ? (sw ? "Mpango pekee" : "Plan only") : (sw ? "Panga na ujenge" : "Plan and build")} ⇄
          </button>
          <button type="submit" className="k-entry-send" ref={sendButton} disabled={!ready || busy || staging} aria-label="Send first prompt"><ArrowUp aria-hidden /></button>
        </form>
        {pricingError && <p role="alert" className="k-entry-status">AI Coin pricing is unavailable. <button className="underline" onClick={()=>{setStatus("");setReloadPrice(n=>n+1)}}>Try again</button></p>}
        {!draft.idea.trim() && <div className="k-ideas" aria-label="Example prompts">
          {([
            [ShoppingBag,"Online store","Build a mobile store with a product catalogue, stock tracking and an order dashboard."],
            [CalendarDays,"Bookings","Nijengee mfumo wa kuweka miadi na kalenda ya nafasi zilizo wazi kwa saluni."],
            [MessagesSquare,"Chat app","Create a real-time chat app with private conversations, sign-in and searchable message history."]
          ] as const).map(([Icon,label,idea])=><button type="button" key={label} disabled={busy||!ready} onClick={()=>{update(sw ? ({"Online store":"Nijengee duka la mtandaoni lenye bidhaa, stoo na usimamizi wa oda.",Bookings:idea,"Chat app":"Nijengee app ya ujumbe binafsi yenye akaunti na historia ya mazungumzo."})[label] : idea,"");input.current?.focus()}}><Icon size={16} aria-hidden/>{sw ? ({"Online store":"Duka",Bookings:"Miadi","Chat app":"Ujumbe"})[label] : label}</button>)}
        </div>}
        {price !== null && <p className="k-entry-status" aria-live="polite">{planOnly ? (sw ? `Mpango pekee · AI Coins ${planPrice}. Utaamua lini ujenge.` : `Plan only · ${planPrice} AI Coins. Review before building.`) : sw ? `Kupanga na kujenga mara ya kwanza kutatumia hadi AI Coins ${price}.` : `Planning and the first build use up to ${price} AI Coins.`}</p>}
        {staging && <p className="k-entry-status" role="status">Preparing attachments…</p>}
        {fileError && <p className="k-entry-status" role="alert">{fileError}</p>}
        {missingFiles && <p className="k-entry-status" role="alert">The saved attachments aren’t available in this browser. Reattach them, or <button type="button" className="k-entry-inline" onClick={() => void saveFiles([])}>remove missing attachments</button>.</p>}
        {busy && <p className="k-entry-status" role="status">Opening your project…</p>}
        {status && <p className="k-entry-status" role="alert">{status}</p>}
        {funding && <p className="k-entry-status">
          {funding==="balance" && <><Link className="underline" to={COIN_TOP_UP_PATH}>Buy AI Coins</Link>{" · "}</>}
          <Link className="underline" to="/pricing">Compare plans</Link>
          {" · "}Return here to review your draft before sending.
        </p>}
      </div>
    </section>
    <EntryRecent enabled={ready && signedIn} sw={sw} />
    <section className="k-gallery" id="templates" aria-labelledby="k-gallery-title">
      <div className="k-library-head"><h2 id="k-gallery-title">{sw ? "Template za mifumo" : "System templates"}</h2>
      <input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder={sw ? "Tafuta template…" : "Search templates…"} aria-label="Search templates" /></div>
      <div className="k-filter" aria-label="Filter templates">
        {["All","Websites","Apps"].map(f => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}
      </div>
      <div className="k-entry-grid">
        {ENTRY_TEMPLATES.filter(t => (filter === "All" || t.category === filter) && [t.name,t.kind,t.idea].join(" ").toLowerCase().includes(search.trim().toLowerCase())).map(t => <div className="k-showcase" key={t.id}>
          <div className="k-thumb" aria-hidden="true" inert>
            {templateArtwork.has(t.id) ? <img src={"/kikoa/"+t.id+".webp"} alt="" loading="lazy"/> : <div className="k-system-cover"><strong>{t.name}</strong><span>{t.kind}</span></div>}
          </div>
          <button className="k-template" type="button" onClick={e => { opener.current = e.currentTarget; setTemplateError(""); setPreview(t); }}>
          <span className="k-template-line"><strong>{t.name}</strong><ArrowRight aria-hidden size={17} /></span>
          <span className="k-template-kind">{t.kind}</span>
        </button></div>)}
        <p className="k-empty" role="status">{sw ? "Hakuna template ya kundi hili." : "No matching project templates."}</p>
      </div>
      {filter!=="Websites" && <Suspense fallback={null}><WorkflowGallery search={search} sw={sw} choose={id=>void useTemplate(id)} copyLocked={copyLocked} copyLabel={copyLabel} copyReady={ready && (!signedIn || !!me) && !busy}/></Suspense>}
    </section>
    <footer className="k-entry-foot"><Link to="/pricing">Pricing</Link><Link to="/terms">Terms</Link><Link to="/privacy">Privacy</Link></footer>
    <dialog ref={dialog} className={`k-entry-dialog ${preview ? "k-entry-preview" : ""}`} onCancel={e => { e.preventDefault(); close(); }} aria-labelledby="k-dialog-title">
      <div className="k-entry-dialog-head"><div><h2 id="k-dialog-title">{preview?.name ?? "Create an account to build your project."}</h2>{preview && <p>{preview.kind}</p>}</div>
        <button type="button" className="k-close" onClick={close} aria-label="Close"><X size={22} /></button></div>
      {preview ? <>
        <div className="k-system-details">
          {templateArtwork.has(preview.id) && <img src={"/kikoa/"+preview.id+".webp"} alt={sw?"Picha ya muundo wa template":"Illustration of the template layout"}/>}
          <h3>{sw?"Unachopata ukinakili":"What the copy includes"}</h3>
          <p>{systemDetails[preview.id][sw?0:1]}</p>
        </div>
        {templateError && <p role="alert">{templateError}</p>}
        <footer><p className="k-preview-note">{copyLocked?databaseNotice:sw?"Inahitaji kifurushi chenye database. Baada ya kunakili, unganisha Supabase na tumia migrations kabla ya kuhifadhi data halisi.":"Requires a plan with database access. After copying, connect Supabase and apply migrations before storing live data."}</p>
        {copyLocked?<Link to="/pricing">{sw?"Angalia vifurushi":"View plans"}</Link>:<button className="k-primary" type="button" disabled={!ready || busy || (signedIn&&!me)} onClick={() => void useTemplate(preview.id)}>{busy ? (sw?"Inanakili…":"Copying…") : copyLabel} <ArrowRight size={16} /></button>}</footer>
      </> : intro ? <>
        <p className="k-auth-note">Your idea, template and any attachments stay in this browser until you sign in. Open the confirmation link here to continue. {price !== null && (planOnly ? `Plan only · ${planPrice} AI Coins.` : `Planning and the first build use up to ${price} AI Coins.`)}</p>
        <footer><Link className="k-primary" to={`/register?next=${nextParam}`}>Create an account</Link><Link to={`/login?next=${nextParam}`}>Sign in</Link></footer>
      </> : null}
    </dialog>
  </main>;
}
