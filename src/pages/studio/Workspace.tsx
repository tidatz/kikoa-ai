import "./Modes.css";
import { modes, workspaceAction, type Mode } from "../../lib/message-mode";
import { ConnectorsModal, type HostingProvider } from "./ProjectConnectors";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowUpRight, ChevronLeft, Eye, Rocket, Send, RefreshCw, ExternalLink, Monitor, Tablet, Smartphone, FileCode2, FileText, Database, Plug, Settings2,
  CheckCircle2, XCircle, Circle, Loader2, Terminal, FlaskConical, History, Play, RotateCcw, Save, Coins, AlertTriangle, PanelsTopLeft, ListChecks, X,
} from "lucide-react";
import { api, ago, fmtDate } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { COIN_TOP_UP_PATH } from "../../lib/coin-top-up";
import { BUILDER_PROMPT_LIMIT, BUILDER_REFERENCE_LIMIT } from "../../lib/attachment-limits";
import AttachmentPicker, { uploadBuilderAttachments, type BuilderAttachment, type AttachmentSelection } from "../../components/AttachmentPicker";

import { Badge, Button, Card, Input, Label, Modal, Notice, Select, Spinner, StatusBadge, Tabs, Textarea, cx, useApi, useToast } from "../../components/ui";

import "./Workspace.css";
import { RuntimeGuide } from "./RuntimeGuide";
import { BackendPermission } from "./BackendPermission";
import { backendReasons } from "../../lib/backend-permission";
import { changedPlanAnswers, completePlanAnswers, type PlanDecision } from "../../lib/plan-answers";
import { PlanDecisions } from "./PlanDecisions";
import { hasCheckedPreview, requiresReleaseReview, REVIEW_CASES, type CaseId } from "../../lib/release-review";



const VisualStudio=lazy(()=>import("./VisualStudio"));

type Job = { id: string; kind: string; status: string; stage: string | null; progress: number; error: string | null; events: any[]; tasks: any[] };

function useJobStream(jobId: string | null, onDone: () => void) {
  const [job, setJob] = useState<Job | null>(null);
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => {
    if (!jobId) { setJob(null); return; }
    let active = true;
    let completed = false;
    let fallback: ReturnType<typeof setInterval> | null = null;
    let polling = false;
    const es = new EventSource(`/api/jobs/${jobId}/stream`);
    const stopFallback = () => {
      if (fallback) clearInterval(fallback);
      fallback = null;
    };
    const complete = () => {
      if (!active || completed) return;
      completed = true;
      stopFallback();
      es.close();
      done.current();
    };
    const accept = (next: Job) => {
      if (!active || completed) return;
      setJob(next);
      if (!["queued", "running"].includes(next.status)) complete();
    };
    const poll = async () => {
      if (!active || completed || polling) return;
      polling = true;
      try {
        const latest = await api.get<Job>(`/jobs/${jobId}`);
        accept(latest);
      } catch {
        // The next retry may succeed. Keep the last visible status instead of hiding progress.
      } finally {
        polling = false;
      }
    };
    es.addEventListener("job", (e) => {
      try { accept(JSON.parse((e as MessageEvent).data) as Job); } catch { void poll(); }
    });
    es.addEventListener("done", complete);
    es.onopen = stopFallback;
    es.onerror = () => {
      // EventSource retries automatically. Poll the authenticated job endpoint as a fallback
      // for connections that remain closed (including proxy and mobile network failures).
      if (!active || completed || fallback) return;
      void poll();
      fallback = setInterval(() => { void poll(); }, 5000);
    };
    return () => {
      active = false;
      stopFallback();
      es.close();
    };
  }, [jobId]);
  return job;
}

const VIEWPORTS = { desktop: "100%", tablet: "820px", mobile: "390px" } as const;
const WORKSPACE_TABS = [
  ["chat", "Chat"], ["files", "Files"], ["preview", "Preview"], ["logs", "Logs"],
] as const;
type WorkspaceTab = (typeof WORKSPACE_TABS)[number][0];
type PreviewInfo = { url: string; expiresAt: string; sandboxPreview?: { url?: string; expiresAt: string } | null };
type PreviewState = { info: PreviewInfo | null; loading: boolean; error: string | null };

function WorkspaceMark() {
  return <span className="workspace-mark" aria-hidden="true"><img src="/kikoa/brand.webp" width={117} height={35} alt="" /></span>;
}

function useWorkspacePreview(projectId: string | undefined, hasFiles: boolean, revision: string) {
  const [preview, setPreview] = useState<PreviewState>({ info: null, loading: false, error: null });
  useEffect(() => {
    let current = true;
    if (!projectId || !hasFiles) {
      setPreview({ info: null, loading: false, error: null });
      return;
    }
    setPreview((p) => ({ ...p, loading: true, error: null }));
    api.post<PreviewInfo>(`/projects/${projectId}/preview-url`)
      .then((info) => { if (current) setPreview({ info, loading: false, error: null }); })
      .catch((e) => { if (current) setPreview({ info: null, loading: false, error: (e as Error).message }); });
    return () => { current = false; };
  }, [projectId, hasFiles, revision]);
  return preview;
}

export default function Workspace() {
  const { id } = useParams();
  return <WorkspaceView key={id} id={id} />;
}

function WorkspaceView({ id }: { id?: string }) {
  const { me, refresh: refreshMe } = useAuth();
  const toast = useToast();
  const { data, loading, error, reload } = useApi<any>(`/projects/${id}`);
  const { data: messages, reload: reloadMsgs } = useApi<any[]>(`/projects/${id}/messages`);
  const { data: pricing } = useApi<any>("/estimate");
  const [mobileTab, setMobileTab] = useState<WorkspaceTab>("chat");
  const [bottom, setBottom] = useState<"terminal" | "builds" | "tests" | "deploys" | "checkpoints">("tests");
  const [visual,setVisual]=useState(false);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectorsOpen, setConnectorsOpen] = useState(false);
  const [chosenRepo, setChosenRepo] = useState<string | undefined>();
  const [publishTarget, setPublishTarget] = useState<{provider: HostingProvider; targetId: string} | undefined>();
  const [connectorContext, setConnectorContext] = useState<{label: string; names: string[]} | null>(null);
  const [previewKey, setPreviewKey] = useState(0);
  const frameRef = useRef<HTMLDivElement>(null);
  const tabRef = useRef<Partial<Record<WorkspaceTab, HTMLButtonElement>>>({});
  const previewPanelRef = useRef<HTMLElement>(null);
  const activeJobId = data?.activeJob?.id ?? null;
  const hasFiles = Boolean(data?.files?.length);
  const revision = `${data?.versions?.[0]?.id ?? ""}-${previewKey}`;
  const preview = useWorkspacePreview(data?.project?.id, hasFiles, revision);
  const reloadPreview = () => setPreviewKey((k) => k + 1);
  const showPreview = () => {
    if (preview.error || (preview.info && new Date(preview.info.expiresAt).getTime() <= Date.now())) reloadPreview();
    setMobileTab("preview");
    requestAnimationFrame(() => {
      if (tabRef.current.preview?.offsetParent) tabRef.current.preview.focus();
      else previewPanelRef.current?.focus({ preventScroll: true });
    });
  };
  const onDone = useCallback(() => { reload(); reloadMsgs(); refreshMe(); setPreviewKey((k) => k + 1); }, [reload, reloadMsgs, refreshMe]);
  const job = useJobStream(activeJobId, onDone);
  const waitingForFirstBuild = data?.project.status === "plan_ready" && !activeJobId &&
    typeof data?.spec?.brief?.entryMaxCoins === "number" && !data?.spec?.requirements?.clarifications?.length && !backendReasons(data?.spec).length;
  useEffect(() => {
    if (!waitingForFirstBuild) return;
    const timer = setInterval(() => { reload(); reloadMsgs(); }, 2000);
    const deadline = setTimeout(() => clearInterval(timer), 20000);
    return () => { clearInterval(timer); clearTimeout(deadline); };
  }, [waitingForFirstBuild, reload, reloadMsgs]);
  useEffect(() => {
    const node = frameRef.current;
    const viewport = window.visualViewport;
    if (!node || !viewport) return;
    const sync = () => {
      if (viewport.scale === 1) node.style.setProperty("--workspace-visual-height", `${Math.round(viewport.height)}px`);
      else node.style.removeProperty("--workspace-visual-height");
    };
    sync();
    viewport.addEventListener("resize", sync);
    return () => viewport.removeEventListener("resize", sync);
  }, [data?.project?.id]);

  if (loading && !data) return <Spinner label="Opening workspace…" />;
  if (error || !data) return <div className="p-6"><Notice tone="bad">{error ?? "This workspace could not be opened."}</Notice><Link to="/build#recent" className="text-cyan text-sm mt-3 inline-block">← Back to projects</Link></div>;
  const { project, spec, files, versions, latestTest, access } = data;
  const canWrite = access !== "read";
  const busy = !!activeJobId;
  const checkpoint = versions[0]?.number;
  const statusLine = checkpoint != null ? `Checkpoint #${checkpoint}` : busy ? "Working…" : hasFiles ? "Files saved" : "No files yet";
  const homePath = files.some((f: {path: string}) => f.path === "index.html");
  const previewLabel = homePath ? "Homepage" : "Project preview";
  const zuri = project.settings?.starter?.id === "zuri" || spec?.brief?.entryTemplate === "zuri";
  const hasBackend = zuri || project.techProfile === "static-supabase" || spec?.architecture?.database?.required === true;
  const development = data.databases?.find((db: any) => db.environment === "development");
  const runtimeRevision = `${versions?.[0]?.id ?? ""}:${development?.id ?? ""}:${development?.status ?? ""}`;
  let sw = false;
  try { sw = localStorage.getItem("kikoa.language") === "sw"; } catch { /* use default */ }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (e.key === "ArrowRight") next = (index + 1) % WORKSPACE_TABS.length;
    else if (e.key === "ArrowLeft") next = (index + WORKSPACE_TABS.length - 1) % WORKSPACE_TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = WORKSPACE_TABS.length - 1;
    else return;
    e.preventDefault();
    const key = WORKSPACE_TABS[next][0];
    setMobileTab(key);
    tabRef.current[key]?.focus();
  }

  return (
    <div className="kikoa-workspace" ref={frameRef}>
      <header className="workspace-masthead">
        <Link to="/build#recent" aria-label="Back to recent projects" className="workspace-back"><ChevronLeft size={23} aria-hidden="true" /></Link>
        <Link to="/build" aria-label="KIKOA Studio" className="workspace-brand"><WorkspaceMark /></Link>
        <div className="workspace-context">
          <div><h1 title={project.name}>{project.name}</h1><p>{statusLine}</p></div>
          <span className="workspace-desktop"><StatusBadge status={project.status} /></span>
        </div>
        <div className="workspace-desktop workspace-actions">
          {me && <Link className="workspace-balance" to="/app/billing" title="View AI Coins"><Coins size={16} aria-hidden="true" />{me.balance}</Link>}
          <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)} aria-label="Project settings"><Settings2 className="size-4" /></Button>
          <Button size="sm" variant="outline" disabled={!hasFiles} onClick={showPreview}><Eye className="size-4" aria-hidden="true" />Preview</Button>
        </div>
        <div className="workspace-release-actions">
          {canWrite && <button className="workspace-connector-button" type="button" aria-label="Project connectors" title="Project connectors" onClick={() => setConnectorsOpen(true)}><Plug size={17} aria-hidden="true" /></button>}
          <button className="workspace-publish" type="button" disabled={!hasFiles || !canWrite || busy} onClick={() => { setPublishTarget(undefined); setPublishOpen(true); }}>Publish</button>
        </div>
      </header>

      <div className="workspace-tabs" role="tablist" aria-label="Workspace panels">
        {WORKSPACE_TABS.map(([key, label], index) => (
          <button key={key} ref={(el) => { if (el) tabRef.current[key] = el; }} id={`workspace-tab-${key}`} role="tab" type="button"
            tabIndex={mobileTab === key ? 0 : -1} aria-selected={mobileTab === key} aria-controls={`workspace-panel-${key}`}
            onClick={() => key === "preview" ? showPreview() : setMobileTab(key)} onKeyDown={(e) => onTabKey(e, index)}>{label}</button>
        ))}
      </div>

      <div className="workspace-grid" data-tab={mobileTab}>
        <section className="workspace-files" id="workspace-panel-files" role="region" aria-label="Project files">
          <div className="workspace-mobile-actions"><strong>Project files</strong><Button size="sm" variant="outline" aria-label="Project settings" onClick={() => setSettingsOpen(true)}><Settings2 className="size-4" aria-hidden="true" /> Settings</Button></div>
          <LeftPanel data={data} onOpen={setOpenFile} />
        </section>
        <section className="workspace-chat" id="workspace-panel-chat" role="region" aria-label="Project chat">
          <CenterPanel key={project.id} data={data} messages={messages ?? []} job={job} pricing={pricing} canWrite={canWrite} busy={busy} balance={me?.balance ?? 0}
            connectorContext={connectorContext} backendEligible={!!me?.features.includes("database")} swUI={sw} onBackendConnected={() => { reload(); reloadPreview(); }} preview={preview.info} previewLabel={previewLabel} onPreview={showPreview} visibleTab={mobileTab}
            onChanged={() => { reload(); reloadMsgs(); refreshMe(); }} toast={toast} />
        </section>
        <section className="workspace-preview" id="workspace-panel-preview" role="region" aria-label="Project preview" ref={previewPanelRef} tabIndex={-1}>
          {hasFiles && hasBackend && <RuntimeGuide key={"runtime:" + project.id} projectId={project.id} isZuri={zuri} canAdmin={access === "admin"}
            revision={runtimeRevision} backendStatus={development?.status} sw={sw} onVerified={reloadPreview} />}
          <PreviewPanel onEdit={canWrite && !busy && files.some((f:{path:string})=>/\.html?$/i.test(f.path)) ? ()=>setVisual(true):undefined} key={project.id} hasFiles={hasFiles} preview={preview} revision={revision} onRefresh={reloadPreview} />
        </section>
        <section className="workspace-logs" id="workspace-panel-logs" role="region" aria-label="Project logs">
          <BottomPanel tab={bottom} setTab={setBottom} data={data} onChanged={reload} canWrite={canWrite} toast={toast} />
        </section>
      </div>

      {visual && <Suspense fallback={<Spinner/>}><VisualStudio id={project.id} allFiles={files.map((f:{path:string})=>f.path)}
        paths={files.map((f:{path:string})=>f.path).filter((p:string)=>/\.html?$/i.test(p))}
        onClose={()=>setVisual(false)} onSaved={()=>{setVisual(false);reload();reloadPreview();toast("ok","Edit saved. Run checks before publishing.")}}/></Suspense>}
      <FileEditor key={openFile??""} projectId={project.id} path={openFile} canWrite={canWrite && !busy} onClose={() => setOpenFile(null)} onSaved={() => { reload(); reloadPreview(); }} />
      <PublishModal preset={publishTarget} open={publishOpen} onClose={() => setPublishOpen(false)} project={project} versions={versions} latestTest={latestTest} spec={spec} files={files} access={access} sw={sw} onDone={() => { setPublishOpen(false); reload(); setBottom("deploys"); setMobileTab("logs"); }} />
      <ConnectorsModal projectId={project.id} canAdmin={access === "admin"} open={connectorsOpen} onClose={() => setConnectorsOpen(false)}
        onUpdated={reload}
        onPublish={(provider, targetId) => { setConnectorsOpen(false); setPublishTarget({ provider, targetId }); setPublishOpen(true); }}
        onGitHub={(repo) => { setConnectorsOpen(false); setChosenRepo(repo); setSettingsOpen(true); }}
        onContext={(label, names) => { setConnectorsOpen(false); setConnectorContext({ label, names }); setMobileTab("chat"); }} />
      <ProjectSettings selectedRepo={chosenRepo} open={settingsOpen} onClose={() => setSettingsOpen(false)} project={project} spec={spec} access={access} onChanged={reload} />
    </div>
  );
}

/* ---------------------------------------------------------------- left */

function LeftPanel({ data, onOpen }: { data: any; onOpen: (p: string) => void }) {
  const [tab, setTab] = useState<"files" | "pages" | "components" | "data">("files");
  const files: any[] = data.files;
  const pages = files.filter((f) => f.path.endsWith(".html"));
  const comps = files.filter((f) => /\.(m?js|css|tsx?|jsx)$/.test(f.path));
  const list = tab === "files" ? files : tab === "pages" ? pages : comps;
  return (
    <div className="flex flex-col h-full">
      <Tabs className="px-2 pt-1" value={tab} onChange={setTab} tabs={[{ id: "files", label: "Files" }, { id: "pages", label: "Pages" }, { id: "components", label: "Code" }, { id: "data", label: "Data" }]} />
      {tab === "data" ? (
        <div className="p-3 space-y-4 text-sm">
          <div>
            <p className="text-[12px] uppercase tracking-wider text-subtle mb-2 flex items-center gap-1.5"><Database className="size-3.5" />Database</p>
            {data.databases.length === 0 ? <p className="text-muted text-[13px]">No database. {data.project.techProfile === "static-supabase" ? <Link to="/app/databases" className="text-cyan">Connect Supabase</Link> : "This stack does not need one."}</p> :
              data.databases.map((d: any) => <div key={d.id} className="flex justify-between py-1"><span>{d.environment}</span><StatusBadge status={d.status} /></div>)}
            {data.databases.length > 0 && <Link to="/app/databases" className="text-cyan text-[13px]">Open database workspace →</Link>}
          </div>
          <div>
            <p className="text-[12px] uppercase tracking-wider text-subtle mb-2 flex items-center gap-1.5"><Plug className="size-3.5" />Integrations</p>
            {((data.spec?.architecture?.integrations ?? []) as any[]).length === 0 ? <p className="text-muted text-[13px]">None planned.</p> :
              data.spec.architecture.integrations.map((i: any) => <p key={i.name} className="py-1 text-[13px]"><span className="font-medium">{i.name}</span><span className="text-muted"> — {i.approach}</span></p>)}
            <Link to="/app/settings" className="text-cyan text-[13px]">Manage connected accounts →</Link>
          </div>
          <div>
            <p className="text-[12px] uppercase tracking-wider text-subtle mb-1">Stack</p>
            <p className="text-[13px]">{data.profile?.name}</p>
          </div>
        </div>
      ) : (
        <ul className="p-2 text-[13px] font-mono flex-1">
          {list.length === 0 && <li className="text-muted font-sans p-2">No files yet. They appear as engineers write them.</li>}
          {list.map((f) => (
            <li key={f.path}><button onClick={() => onOpen(f.path)} className="w-full flex items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-navy-800 text-white/85" title={`${f.sizeBytes} bytes · ${fmtDate(f.updatedAt)}`}>
              {f.path.endsWith(".html") ? <FileText className="size-3.5 text-cyan shrink-0" /> : <FileCode2 className="size-3.5 text-blue shrink-0" />}<span className="truncate">{f.path}</span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- center */

function CenterPanel({ data, messages, job, pricing, canWrite, busy, balance, onChanged, toast, preview, previewLabel, onPreview, visibleTab, connectorContext, backendEligible, swUI, onBackendConnected }: any) {
  const { project, spec } = data;
  const [text, setText] = useState("");
  useEffect(() => {
    if (!connectorContext) return;
    const json = JSON.stringify(connectorContext.names.slice(0, 30).map((x: string) => x.slice(0, 100)));
    const context = `Connector reference (metadata only): ${connectorContext.label} = ${json}`;
    setText((previous) => previous.trim() && previous.length + context.length + 2 > BUILDER_PROMPT_LIMIT
      ? previous : (previous.trim() ? `${previous}\n\n${context}` : context));
  }, [connectorContext]);
  const [sending, setSending] = useState(false);
  const [attachments, setAttachments] = useState<BuilderAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const uploadLock = useRef(false);
  const submitLock = useRef(false);
  const requestKey = useRef<{body: string; key: string} | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);
  const [mode,setMode] = useState<Mode>("auto");
  const action = workspaceAction(text, mode, project.techProfile);
  const messageCost = action === "system-plan" ? (pricing?.plan ?? 1) : (pricing?.modify ?? 1);
  const sw = swUI || /\b(je|nini|hii|jinsi|naomba|nataka|kwa|unaweza|usibadilishe|badilisha|ongeza|rekebisha|nipe|eleza|nieleze|tengeneza|weka|panga|andaa)\b/i.test(text);
  const titleId = "workspace-chat-message";
  useEffect(() => {
    if (stickBottom.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [messages.length, job?.events?.length, visibleTab, preview?.url]);
  const hasFiles = data.files.length > 0;
  const lastJob = data.jobs[0];
  const lastCheckpoint = data.versions[0]?.number;
  const assistantPreview = [...messages].reverse().find((m: any) =>
    m.role === "assistant" && data.jobs.some((j: any) => j.id === m.jobId && j.status === "succeeded" && ["build", "modify"].includes(j.kind)) &&
    String(m.content ?? "").match(/\bCheckpoint\s+#(\d+)\s+saved\b/i)?.[1] === String(lastCheckpoint));
  const canPreview = hasFiles && !busy && ["ready_for_review", "published"].includes(project.status);
  const showPlan = spec?.architecture && ["plan_ready"].includes(project.status) || (spec?.architecture && !hasFiles && !busy);

  const upload = async (selection: AttachmentSelection) => {
    if (uploadLock.current || sending || busy) return;
    uploadLock.current = true;
    setUploading(true); setUploadError("");
    try {
      const result = await uploadBuilderAttachments(selection, attachments);
      setAttachments(result.attachments);
      setUploadError(result.notes.join(" "));
    } catch (error) { setUploadError(error instanceof Error ? error.message : "Could not upload attachments."); }
    finally { uploadLock.current = false; setUploading(false); }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (submitLock.current || uploadLock.current || busy || uploading || !canWrite || content.length < 3 || content.length > BUILDER_PROMPT_LIMIT || balance < messageCost) return;
    const payload = { content, mode, expectedAction:action, maxCoins:messageCost, references: attachments.map(({ key }) => ({ key })) };
    const body = JSON.stringify(payload);
    if (requestKey.current?.body !== body) requestKey.current = { body, key: crypto.randomUUID() };
    submitLock.current = true;
    setSending(true);
    stickBottom.current = true;
    try {
      await api.post(`/projects/${project.id}/messages`, payload, { idempotent: requestKey.current.key });
      requestKey.current = null;
      setMode("auto");
      setText("");
      setAttachments([]);
      setUploadError("");
      onChanged();
    }
    catch (err) { toast("bad", (err as Error).message); }
    finally { submitLock.current = false; setSending(false); }
  };

  const previewCard = () => <ProjectPreviewCard label={previewLabel} preview={preview} onOpen={onPreview} />;
  return (
    <div className="workspace-chat-layout">
      <div className="workspace-transcript scroll-thin" role="log" aria-label="Project messages" ref={transcript} onScroll={(e) => {
        const el = e.currentTarget;
        stickBottom.current = el.scrollHeight - el.clientHeight - el.scrollTop < 90;
      }}>
        {project.statusDetail && ["failed", "blocked"].includes(project.status) && <Notice tone="bad">{project.statusDetail}</Notice>}
        {messages.map((m: any) => (
          <div key={m.id} className={cx("workspace-turn", m.role === "user" ? "workspace-turn-user" : "workspace-turn-assistant")}>
            {m.role !== "user" && <p className="workspace-speaker"><WorkspaceMark />{m.role === "assistant" ? "Kikoa" : "Workspace update"}</p>}
            <div className="workspace-bubble">
              <p>{String(m.content ?? "").replace(/\*\*/g, "")}</p>
              {m.createdAt && <time className="workspace-message-time" dateTime={m.createdAt}>{ago(m.createdAt)}</time>}
            </div>
            {canPreview && m.id === assistantPreview?.id && previewCard()}
          </div>
        ))}
        {canPreview && !assistantPreview && previewCard()}
        {!messages.length && !hasFiles && !busy && !showPlan && <p className="workspace-chat-empty">Project messages and build updates will appear here.</p>}
        {spec?.id && backendReasons(spec).length > 0 && <BackendPermission key={"backend-permission:" + spec.id} projectId={project.id} spec={spec}
          development={data.databases?.find((d: any) => d.environment === "development")}
          eligible={backendEligible} canAdmin={data.access === "admin"} sw={swUI} onConnected={onBackendConnected} />}
        {showPlan && <PlanCard key={spec.id} sw={swUI} data={data} pricing={pricing} canWrite={canWrite} busy={busy} balance={balance} onChanged={onChanged} toast={toast} />}
        {(job || busy) && <Progress job={job} />}
        {!busy && lastJob?.status === "failed" && lastJob.kind === "build" && canWrite && (
          <Card className="p-4">
            <p className="text-sm flex items-center gap-2"><AlertTriangle className="size-4 text-warn" />The last build failed: {lastJob.error}</p>
            <Button size="sm" className="mt-3" onClick={async () => { try { await api.post(`/jobs/${lastJob.id}/resume`); onChanged(); } catch (e) { toast("bad", (e as Error).message); } }}>
              <RotateCcw className="size-4" />Resume build ({pricing?.build ?? 3} coins, completed tasks are kept)</Button>
          </Card>
        )}
        {!busy && project.status === "failed" && !spec?.architecture && canWrite && <RePlan project={project} spec={spec} pricing={pricing} onChanged={onChanged} toast={toast} />}
      </div>
      {!busy && lastJob?.status==="failed" && lastJob.kind==="modify" &&
        <p role="alert" className="k-job-error">{/token limit/i.test(lastJob.error??"") ? "AI reached its output limit. Send a smaller request for one feature at a time." : lastJob.error || "Request failed. Check the activity log."}</p>}
      {hasFiles && canWrite && (
        <form onSubmit={send} className="workspace-composer">
          <label className="sr-only" htmlFor={titleId}>Message Kikoa</label>
          <div className="kmodes" role="group" aria-label="Message mode">
            {modes.map(m=><button key={m} type="button" aria-pressed={mode===m} disabled={busy||sending} onClick={()=>setMode(m)}>{m}</button>)}
          </div>
          <p className="kmode-action" role="status">{!text.trim() && mode==="auto" ? "Auto chooses Ask, Plan or Edit as you type." :
            action==="system-plan" ? (sw ? "Full-stack · Andaa mpango wa mfumo; hakuna faili zitabadilika bado." : "Full-stack · Prepare an upgrade plan; no files change yet.") :
            action==="edit" ? (sw ? "Edit · Itabadilisha mafaili" : "Edit · Changes project files") :
            action==="plan" ? (sw ? "Plan · Mpango pekee" : "Plan · Proposal only") :
            (sw ? "Ask · Jibu bila kubadili mafaili" : "Ask · Read-only for this message")}</p>
          {attachments.length > 0 && <ul className="workspace-attachments" aria-label="Attached references">
            {attachments.map(ref=><li key={ref.key}><span className="truncate">{ref.name}</span><button type="button" title={`Remove ${ref.name}`} aria-label={`Remove ${ref.name}`} disabled={sending || uploading} onClick={()=>setAttachments(current=>current.filter(r=>r.key!==ref.key))}><X aria-hidden="true" size={15} /></button></li>)}
          </ul>}
          {uploadError && <div className="workspace-upload-error" role="alert"><Notice tone="bad">{uploadError}</Notice></div>}
          <div className="workspace-compose-box">
            <textarea id={titleId} rows={2} aria-describedby="workspace-compose-meta"
              placeholder={busy ? "Wait for the current task to finish…" : mode==="plan" ? "What should we plan?" : mode==="edit" ? "Describe what to change…" : "Ask a question or describe a change…"} value={text} disabled={busy || sending}
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey)) void send(e); }} maxLength={BUILDER_PROMPT_LIMIT} />
            <div className="workspace-compose-actions">
              <AttachmentPicker className="workspace-attach-button" onSelect={upload}
                disabled={busy || sending || uploading || attachments.length >= BUILDER_REFERENCE_LIMIT} />
              <p className="workspace-compose-meta" id="workspace-compose-meta">
                <span>{messageCost} AI {messageCost===1 ? "Coin" : "Coins"}{action==="system-plan" ? (sw ? " kwa mpango tu" : " for the plan only") : ""}</span><span aria-hidden="true"> · </span><span>{text.length.toLocaleString()}/{BUILDER_PROMPT_LIMIT.toLocaleString()} characters</span>
              </p>
              <button type="submit" className="workspace-send-button" disabled={busy || uploading || sending || text.trim().length < 3 || balance < messageCost} aria-label={`Send ${action} request`}>
                {sending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Send size={19} aria-hidden="true" />}
              </button>
            </div>
          </div>
          {balance < messageCost && <p className="workspace-compose-hint">Not enough AI Coins. <Link to={COIN_TOP_UP_PATH}>Buy AI Coins</Link></p>}
          {uploading && <p className="workspace-compose-hint" role="status">Uploading your references…</p>}
        </form>
      )}
      {hasFiles && !canWrite && <p className="workspace-readonly">You have view-only access to this project.</p>}
    </div>
  );
}

function ProjectPreviewCard({ label, preview, onOpen }: { label: string; preview: PreviewInfo | null; onOpen: () => void }) {
  return (
    <div className="workspace-preview-card">
      <span className="workspace-preview-thumb" aria-hidden="true">
        {preview?.url ? <iframe src={preview.url} title="" tabIndex={-1} sandbox="" loading="lazy" referrerPolicy="no-referrer" /> : <PanelsTopLeft size={25} aria-hidden="true" />}
      </span>
      <button type="button" onClick={onOpen} aria-label={`Open preview: ${label}`}>
        <strong>{label}</strong><span>Open preview <ArrowUpRight size={16} aria-hidden="true" /></span>
      </button>
    </div>
  );
}

function RePlan({ project, spec, pricing, onChanged, toast }: any) {
  const [idea, setIdea] = useState(spec?.brief?.idea ?? project.description);
  const [busy, setBusy] = useState(false);
  return (
    <Card className="p-4 space-y-3">
      <p className="text-sm font-medium">Planning did not complete. Adjust the description and try again.</p>
      <Textarea rows={5} maxLength={BUILDER_PROMPT_LIMIT} value={idea} onChange={(e) => setIdea(e.target.value)} />
      <Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { await api.post(`/projects/${project.id}/plan`, { idea }, { idempotent: true }); onChanged(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(false); } }}>
        Generate plan again ({pricing?.plan ?? 1} coin)</Button>
    </Card>
  );
}

function PlanCard({ data, pricing, canWrite, busy, balance, onChanged, toast, sw }: any) {
  const { spec, project } = data;
  const req = spec.requirements ?? {}; const arch = spec.architecture ?? {};
  const questions: PlanDecision[] = req.clarifications ?? [];
  const [answers,answer]=useState<string[]>(()=>questions.map(c=>spec.status === "approved" ? c.answer ?? "" : ""));
  const [working, setWorking] = useState(false);
  const allAnswered = spec.status === "approved" || completePlanAnswers(questions, answers);
  const revised = spec.status === "draft" && changedPlanAnswers(questions, answers).length > 0;
  const cost = revised ? (pricing?.plan ?? 1) : (pricing?.build ?? 3);
  const build = async () => {
    if (working || busy || !allAnswered) return;
    setWorking(true);
    try {
      if (revised) {
        await api.post(`/projects/${project.id}/specs/${spec.id}/replan`,{answers,maxCoins:cost},{idempotent:true});
        onChanged(); return;
      }
      if (spec.status !== "approved") await api.post(`/projects/${project.id}/specs/${spec.id}/approve`,{answers});
      await api.post(`/projects/${project.id}/build`, {}, { idempotent: true });
      onChanged();
    } catch (e) { toast("bad", (e as Error).message); } finally { setWorking(false); }
  };
  return (
    <Card className="p-4 sm:p-5 fade-in">
      <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">Project plan · v{spec.version}</h2><Badge tone={spec.status === "approved" ? "ok" : "cyan"}>{spec.status}</Badge></div>
      <p className="text-sm text-muted mt-2">{req.summary}</p>
      <div className="grid sm:grid-cols-2 gap-4 mt-4 text-[13px]">
        <div><p className="text-subtle uppercase tracking-wider text-[11px] mb-1">Pages</p><ul className="space-y-0.5">{(req.pages ?? []).map((p: any) => <li key={p.path}>{p.name} <span className="text-subtle font-mono">{p.path}</span></li>)}</ul></div>
        <div><p className="text-subtle uppercase tracking-wider text-[11px] mb-1">Key features</p><ul className="space-y-0.5">{(req.features ?? []).map((f: any) => <li key={f.name}>{f.name} <span className="text-subtle">· {f.priority}</span></li>)}</ul></div>
        <div><p className="text-subtle uppercase tracking-wider text-[11px] mb-1">Stack</p><p>{arch.techProfile === "static-supabase" ? (sw ? "Mfumo kamili + Supabase PostgreSQL" : "Full-stack web app + Supabase PostgreSQL") : data.profile?.name}</p><p className="text-muted mt-1">{arch.rationale}</p></div>
        <div><p className="text-subtle uppercase tracking-wider text-[11px] mb-1">Data & auth</p><p>{arch.database?.required ? `${arch.database.tables?.length ?? 0} tables with RLS` : "No database"}</p><p className="text-muted">{arch.authStrategy}</p></div>
      </div>
      {arch.workflow?.operation?.name && <div className="mt-4 text-[13px]" aria-label={sw ? "Mtiririko wa mfumo" : "System workflow"}>
        <p className="font-medium">{arch.workflow.action}</p>
        <p className="text-muted break-words">{arch.workflow.page} → {arch.workflow.operation.name} → {arch.workflow.table}</p>
        <p className="text-muted mt-1">{sw ? "Jaribio linalohitajika" : "Verification still required"}: {arch.workflow.verification}</p>
      </div>}
      <PlanDecisions questions={questions} answers={answers} sw={sw}
        disabled={!canWrite || working || busy || spec.status === "approved"}
        onAnswer={(i, value) => answer(previous => previous.map((v, j) => i === j ? value : v))} />
      <details className="mt-4 text-[13px]"><summary className="cursor-pointer text-cyan">Implementation tasks ({(arch.tasks ?? []).length}) and acceptance criteria</summary>
        <ol className="mt-2 space-y-1 list-decimal pl-5">{(arch.tasks ?? []).map((t: any) => <li key={t.seq}><span className="text-white">{t.title}</span> <span className="text-subtle">· {t.role}</span></li>)}</ol>
        <ul className="mt-3 space-y-1 list-disc pl-5 text-muted">{(req.acceptanceCriteria ?? []).map((a: string, i: number) => <li key={i}>{a}</li>)}</ul>
      </details>
      {canWrite && (
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button loading={working} disabled={busy || balance < cost || !allAnswered} onClick={build}><Play className="size-4" />
            {revised ? (sw ? "Panga upya kwa majibu haya" : "Re-plan with these answers") : (sw ? "Idhinisha na anza kujenga" : "Approve & start building")}</Button>
          <span className="text-[12px] text-muted">{cost} AI Coins · {revised ? (sw ? "Mpango pekee, build haitaanza" : "Plan only, no build starts") : (sw ? "Build ikifeli vipimo, Coins zitarudishwa" : "Refunded if the build fails its checks")}</span>
        </div>
      )}
    </Card>
  );
}

function Progress({ job }: { job: Job | null }) {
  if (!job) return <Card className="p-4 text-sm text-muted flex items-center gap-2"><Loader2 className="size-4 animate-spin" />Connecting to live progress…</Card>;
  const events = (job.events ?? []).filter((e) => e.type !== "queued").slice(-14);
  return (
    <Card className="p-4 fade-in">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="font-medium text-sm capitalize">{job.kind} · {job.stage?.replace(/^task:\d+$/, "implementing") ?? "queued"}</p>
        <StatusBadge status={job.status} />
      </div>
      <div className="h-1.5 rounded bg-navy-700 overflow-hidden"><div className="h-full bg-gradient-to-r from-blue to-cyan transition-all" style={{ width: `${job.progress}%` }} /></div>
      {job.tasks?.length > 0 && (
        <ul className="mt-3 space-y-1 text-[13px]">
          {job.tasks.map((t: any) => (
            <li key={t.id} className="flex items-center gap-2">
              {t.status === "done" ? <CheckCircle2 className="size-4 text-ok" /> : t.status === "failed" ? <XCircle className="size-4 text-bad" /> : t.status === "running" ? <Loader2 className="size-4 animate-spin text-cyan" /> : <Circle className="size-4 text-subtle" />}
              <span className={t.status === "pending" ? "text-muted" : ""}>{t.title}</span><span className="text-subtle text-[11px]">{t.agentRole}</span>
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-3 space-y-0.5 font-mono text-[12px] max-h-48 overflow-y-auto scroll-thin">
        {events.map((e, i) => <li key={i} className={cx(e.type === "file_error" || e.type === "failed" || e.type === "task_failed" ? "text-bad" : e.type === "file" ? "text-cyan/80" : e.type === "warning" ? "text-warn" : "text-muted")}>{e.message}</li>)}
      </ul>
      {job.error && <p className="mt-2 text-[13px] text-bad">{job.error}</p>}
    </Card>
  );
}

/* ---------------------------------------------------------------- preview */

function PreviewPanel({ hasFiles, preview, revision, onRefresh, onEdit }: { onEdit?:()=>void; hasFiles: boolean; preview: PreviewState; revision: string; onRefresh: () => void }) {
  const [vp, setVp] = useState<keyof typeof VIEWPORTS>("desktop");
  const url = preview.info?.url;
  const sandbox = preview.info?.sandboxPreview;
  const frame=useRef<HTMLIFrameElement>(null);
  const [flags,report]=useState<number|null>(null);
  useEffect(()=>{
    report(null);
    const observe=(event:MessageEvent)=>{
      if(!frame.current||event.source!==frame.current.contentWindow||event.origin!=="null")return;
      const msg=event.data;
      if(msg?.type==="kikoa.preview.v1"&&Number.isInteger(msg.flags)&&msg.flags>=0&&msg.flags<16)report(msg.flags);
    };
    window.addEventListener("message",observe);
    return ()=>window.removeEventListener("message",observe);
  },[url,revision]);
  return (
    <div className="h-full flex flex-col">
      <div className="h-11 shrink-0 flex items-center gap-1 px-3 border-b border-line">
        <span className="text-[13px] font-medium mr-auto flex items-center gap-2">{onEdit?<button className="kv-edit" onClick={onEdit}>Visual edit</button>:"Live preview"} {url && <span className="size-1.5 rounded-full bg-ok" />}</span>
        {([["desktop", Monitor], ["tablet", Tablet], ["mobile", Smartphone]] as const).map(([k, Icon]) => (
          <button key={k} onClick={() => setVp(k)} aria-label={`${k} viewport`} className={cx("p-1.5 rounded", vp === k ? "bg-navy-700 text-white" : "text-muted hover:text-white")}><Icon className="size-4" /></button>
        ))}
        <button onClick={onRefresh} aria-label="Refresh preview" className="p-1.5 text-muted hover:text-white"><RefreshCw className="size-4" /></button>
        {url && <a href={url} target="_blank" rel="noopener" aria-label="Open preview in new tab" className="p-1.5 text-muted hover:text-white"><ExternalLink className="size-4" /></a>}
      </div>
      <div className="flex-1 min-h-0 bg-navy-950 flex justify-center overflow-auto p-2">
        {!hasFiles ? <div className="self-center text-center text-sm text-muted px-6">The preview appears once the first build writes files.</div> :
          preview.error ? <div className="self-center p-3"><Notice tone="bad">{preview.error}</Notice><Button className="mt-2" variant="outline" onClick={onRefresh}>Retry preview</Button></div> :
          !url ? <Spinner label={preview.loading ? "Opening project preview…" : "Loading preview…"} /> : (
            <iframe ref={frame} key={`${url}-${revision}`} src={url} title="Project preview" sandbox="allow-scripts allow-forms allow-popups allow-modals"
              className="h-full bg-white rounded-md border border-line transition-all" style={{ width: VIEWPORTS[vp], maxWidth: "100%" }} />
          )}
      </div>
      {flags!==null&&<p role="status" className="px-3 py-1 text-xs text-muted">
        {flags===0?"Preview loaded · Test the main actions.":"Check preview · "+["script or asset error","horizontal overflow","empty page","unlabelled controls"].filter((_,i)=>flags&(1<<i)).join(" · ")}
      </p>}
      {sandbox?.url && new Date(sandbox.expiresAt) > new Date() && <p className="text-[12px] px-3 py-1.5 border-t border-line">Sandbox dev server: <a href={`https://${sandbox.url.replace(/^https?:\/\//, "")}`} target="_blank" rel="noopener" className="text-cyan">open</a> · expires {ago(sandbox.expiresAt)}</p>}
    </div>
  );
}

/* ---------------------------------------------------------------- bottom */

function BottomPanel({ tab, setTab, data, onChanged, canWrite, toast }: any) {
  return (
    <div className="h-full flex flex-col">
      <Tabs className="px-2 shrink-0" value={tab} onChange={setTab} tabs={[
        { id: "tests", label: <span className="flex items-center gap-1.5"><FlaskConical className="size-3.5" />Tests</span> },
        { id: "builds", label: <span className="flex items-center gap-1.5"><ListChecks className="size-3.5" />Build logs</span> },
        { id: "terminal", label: <span className="flex items-center gap-1.5"><Terminal className="size-3.5" />Terminal</span> },
        { id: "deploys", label: <span className="flex items-center gap-1.5"><Rocket className="size-3.5" />Deployments</span> },
        { id: "checkpoints", label: <span className="flex items-center gap-1.5"><History className="size-3.5" />Checkpoints</span> },
      ]} />
      <div className="flex-1 min-h-0 overflow-y-auto scroll-thin p-3 text-[13px]">
        {tab === "tests" && <TestsTab projectId={data.project.id} toast={toast} />}
        {tab === "builds" && <BuildsTab projectId={data.project.id} />}
        {tab === "terminal" && <TerminalTab project={data.project} canWrite={canWrite} toast={toast} />}
        {tab === "deploys" && <DeploysTab projectId={data.project.id} toast={toast} onChanged={onChanged} />}
        {tab === "checkpoints" && <CheckpointsTab data={data} canWrite={canWrite} toast={toast} onChanged={onChanged} />}
      </div>
    </div>
  );
}

function TestsTab({ projectId, toast }: any) {
  const { data, reload } = useApi<any[]>(`/projects/${projectId}/tests`);
  const [running, setRunning] = useState(false);
  const latest = data?.[0];
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-muted">{latest ? `${latest.summary} · ${ago(latest.createdAt)}` : "No test runs yet."}</p>
        <Button size="sm" variant="outline" loading={running} onClick={async () => { setRunning(true); try { await api.post(`/projects/${projectId}/tests/run`); reload(); } catch (e) { toast("bad", (e as Error).message); } finally { setRunning(false); } }}>Run checks (free)</Button>
      </div>
      {latest && <ul className="space-y-1.5">{(latest.checks as any[]).map((c) => (
        <li key={c.id} className="flex gap-2"><span className="shrink-0 w-20"><StatusBadge status={c.status} /></span><div><p className="text-white">{c.name}{c.critical && <span className="text-subtle"> · critical</span>}</p><p className="text-muted whitespace-pre-wrap font-mono text-[12px]">{c.detail}</p></div></li>
      ))}</ul>}
    </div>
  );
}

function BuildsTab({ projectId }: any) {
  const { data } = useApi<any[]>(`/projects/${projectId}/builds`);
  const [open, setOpen] = useState<string | null>(null);
  if (!data?.length) return <p className="text-muted">No build logs yet.</p>;
  return <ul className="space-y-1">{data.map((b) => (
    <li key={b.id}><button className="w-full flex justify-between gap-2 py-1 text-left hover:text-white" onClick={() => setOpen(open === b.id ? null : b.id)}>
      <span>{b.kind.replace(/_/g, " ")} {b.command && <span className="font-mono text-subtle">· {b.command.slice(0, 60)}</span>} <span className="text-subtle">· {ago(b.createdAt)}</span></span><StatusBadge status={b.status} /></button>
      {open === b.id && <pre className="bg-navy-950 border border-line rounded p-2 font-mono text-[12px] whitespace-pre-wrap max-h-72 overflow-auto">{b.logs || "(no output)"}</pre>}</li>
  ))}</ul>;
}

function TerminalTab({ project, canWrite, toast }: any) {
  const { data: status } = useApi<any>("/sandbox/status");
  const { data: builds, reload } = useApi<any[]>(`/projects/${project.id}/builds`);
  const [cmd, setCmd] = useState("npm test");
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJobStream(jobId, () => { reload(); setJobId(null); });
  const run = async (action: string) => {
    try {
      const parts = cmd.trim().split(/\s+/);
      const r = await api.post(`/projects/${project.id}/sandbox`, action === "custom" ? { action, cmd: parts[0], args: parts.slice(1) } : { action });
      setJobId(r.jobId);
    } catch (e) { toast("bad", (e as Error).message); }
  };
  const last = builds?.find((b) => b.kind === "sandbox_command");
  if (status && !status.configured) return <Notice tone="warn">Remote sandbox execution (npm install, type-check, tests, dev server) runs in isolated Vercel Sandbox microVMs and is not configured on this KIKOA installation yet. Static projects are still checked automatically and previewed safely in your browser.</Notice>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {["install", "typecheck", "lint", "test", "build", "preview"].map((a) => <Button key={a} size="sm" variant="outline" disabled={!canWrite || !!jobId} onClick={() => run(a)}>{a}</Button>)}
      </div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run("custom"); }}>
        <Input className="font-mono h-8" value={cmd} onChange={(e) => setCmd(e.target.value)} aria-label="Command" />
        <Button size="sm" type="submit" disabled={!canWrite || !!jobId}>Run</Button>
      </form>
      {job && <p className="text-muted">{job.status} · {job.events.at(-1)?.message}</p>}
      <pre className="bg-navy-950 border border-line rounded p-2 font-mono text-[12px] whitespace-pre-wrap min-h-24 max-h-72 overflow-auto">{last ? last.logs : "Output appears here. Commands run in an isolated sandbox, never on KIKOA servers."}</pre>
    </div>
  );
}

function DeploysTab({ projectId, toast, onChanged }: any) {
  const { data, reload } = useApi<any[]>(`/projects/${projectId}/deployments`);
  useEffect(() => {
    if (!data?.some((d) => ["checking", "deploying", "verifying"].includes(d.status))) return;
    const t = setTimeout(reload, 3000); return () => clearTimeout(t);
  }, [data, reload]);
  const [open, setOpen] = useState<string | null>(null);
  if (!data?.length) return <p className="text-muted">No deployments yet. Use Publish to create one.</p>;
  const decide = async (d: any, decision: "approve" | "reject") => {
    try { await api.post(`/approvals/${d.approvalId}/decide`, { decision }); reload(); onChanged(); } catch (e) { toast("bad", (e as Error).message); }
  };
  return <ul className="space-y-2">{data.map((d) => (
    <li key={d.id} className="border border-line rounded-lg p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{d.provider} · {d.environment} <span className="text-subtle">· {ago(d.createdAt)}</span></span>
        <div className="flex items-center gap-2"><StatusBadge status={d.status} />
          {d.url && d.status === "live" && <a href={d.url} target="_blank" rel="noopener" className="text-cyan">Open</a>}
          <button className="text-muted hover:text-white" onClick={() => setOpen(open === d.id ? null : d.id)}>Logs</button></div>
      </div>
      {d.status === "awaiting_approval" && (
        <div className="mt-2 flex flex-wrap items-center gap-2"><span className="text-warn">Ready for your approval. Verify your key workflows in Preview before publishing.</span>
          <Button size="sm" onClick={() => decide(d, "approve")}>Approve & publish</Button><Button size="sm" variant="ghost" onClick={() => decide(d, "reject")}>Reject</Button></div>
      )}
      {d.status === "superseded" && d.verifiedAt && d.environment === "production" && d.provider !== "vercel" && (
        <Button size="sm" variant="ghost" className="mt-1" onClick={async () => { if (!confirm("Restore this deployment as the live production version?")) return; try { await api.post(`/deployments/${d.id}/rollback`, { confirm: true }); reload(); } catch (e) { toast("bad", (e as Error).message); } }}><RotateCcw className="size-3.5" />Roll back to this</Button>
      )}
      {d.error && <p className="text-bad mt-1">{d.error}</p>}
      {open === d.id && <pre className="mt-2 bg-navy-950 rounded p-2 font-mono text-[12px] whitespace-pre-wrap">{(d.logs as string[]).join("\n")}</pre>}
    </li>
  ))}</ul>;
}

function CheckpointsTab({ data, canWrite, toast, onChanged }: any) {
  const [label, setLabel] = useState("");
  return (
    <div>
      {canWrite && <form className="flex gap-2 mb-3" onSubmit={async (e) => { e.preventDefault(); try { await api.post(`/projects/${data.project.id}/checkpoints`, { label }); setLabel(""); onChanged(); } catch (err) { toast("bad", (err as Error).message); } }}>
        <Input className="h-8" placeholder="Checkpoint name" value={label} onChange={(e) => setLabel(e.target.value)} required /><Button size="sm" type="submit"><Save className="size-3.5" />Save</Button></form>}
      {data.versions.length === 0 ? <p className="text-muted">No checkpoints yet.</p> : <ul className="space-y-1">{data.versions.map((v: any, i: number) => (
        <li key={v.id} className="flex items-center justify-between gap-2 py-1">
          <span><span className="font-mono text-cyan">#{v.number}</span> {v.label} <span className="text-subtle">· {v.fileCount} files · {ago(v.createdAt)}</span></span>
          {canWrite && i > 0 && <Button size="sm" variant="ghost" onClick={async () => { if (!confirm(`Restore checkpoint #${v.number}? Current files are kept as a checkpoint first.`)) return; try { await api.post(`/projects/${data.project.id}/checkpoints`, { label: "Before restore" }); await api.post(`/projects/${data.project.id}/versions/${v.id}/restore`); onChanged(); toast("ok", `Restored checkpoint #${v.number}`); } catch (e) { toast("bad", (e as Error).message); } }}>Restore</Button>}
        </li>))}</ul>}
    </div>
  );
}

/* ---------------------------------------------------------------- modals */

function FileEditor({ projectId, path, canWrite, onClose, onSaved }: any) {
  const [content, setContent] = useState<string | null>(null);
  const [sha,setSha]=useState("");
  const [orig, setOrig] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!path) return; setContent(null);
    api.get(`/projects/${projectId}/files/content?path=${encodeURIComponent(path)}`).then((f) => { setContent(f.content); setOrig(f.content);setSha(f.sha); }).catch((e) => toast("bad", e.message));
  }, [path, projectId, toast]);
  const readOnly = !canWrite || path === "kikoa.config.js";
  return (
    <Modal open={!!path} onClose={onClose} title={path ?? ""} wide>
      {content === null ? <Spinner /> : (
        <>
          <textarea value={content} onChange={(e) => setContent(e.target.value)} readOnly={readOnly||saving} spellCheck={false}
            className="w-full h-[60vh] rounded-lg border border-line bg-navy-950 p-3 font-mono text-[12.5px] leading-relaxed text-white/90 focus:outline-none focus:border-blue" />
          <div className="flex justify-between items-center mt-3">
            <span className="text-[12px] text-subtle">{readOnly ? "Read only" : content !== orig ? "Unsaved changes" : "Saved"} · manual edits are free</span>
            {!readOnly && <Button loading={saving} disabled={!sha || content === orig} onClick={async () => { setSaving(true); try { await api.put(`/projects/${projectId}/files`, { path, content,expectedSha:sha }); setOrig(content); onSaved();onClose(); toast("ok", "File saved"); } catch (e) { toast("bad", (e as Error).message); } finally { setSaving(false); } }}>Save file</Button>}
          </div>
        </>
      )}
    </Modal>
  );
}

function PublishModal({ open, onClose, project, versions, latestTest, onDone, preset, spec, files, access, sw }: { preset?: { provider: HostingProvider; targetId: string }; [key: string]: any }) {
  const { me } = useAuth();
  const route = open ? `/projects/${project.id}/deployments` : null;
  const { data: caps } = useApi<any>(open ? "/capabilities" : null);
  const { data: deploys } = useApi<any[]>(route);
  const { data: databases } = useApi<any[]>(open ? "/databases" : null);
  const [provider, setProvider] = useState("kikoa");
  const [env, setEnv] = useState("production");
  const [targetId, setTargetId] = useState("");
  const [reviewPreview, setReviewPreview] = useState("");
  const [reviewCases, setReviewCases] = useState<CaseId[]>([]);
  const needsReview = requiresReleaseReview(project.techProfile, spec, (files ?? []).map((f:{path:string})=>f.path));
  const eligiblePreviews = (deploys ?? []).filter(d => d.environment === "preview" && d.status === "live" && d.url && d.verifiedAt
    && d.versionId === versions[0]?.id && d.provider === provider && hasCheckedPreview(d.logs));
  const checkedPreview = eligiblePreviews.find(d=>d.id===reviewPreview);
  const external = provider === "netlify" || provider === "vercel";
  const { data: targetData, error: targetError, loading: loadingTargets } = useApi<{ resources: {id: string; name: string}[] }>(open && external
    ? `/projects/${project.id}/connectors/${provider}/resources` : null);
  const validTarget = !targetId || (!loadingTargets && !targetError && targetData?.resources.some(r => r.id === targetId));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const lock = useRef(false);
  const toast = useToast();
  const destinations = (caps?.deployProviders ?? []).filter((p: any) => !p.planned);
  const production = env === "production";
  const latestLive = deploys?.find(d => d.environment === "production" && d.status === "live" && d.url);
  const isVite = project.techProfile === "vite-react";
  const eligibleDomain = me?.features?.includes("custom_domains") ?? false;
  const selected = destinations.find((p: any) => p.id === provider);
  const unsupportedVercelProduction = production && provider === "vercel";
  const missingNetlifyProductionTarget = production && provider === "netlify" && !targetId;
  const missingProdDb = needsReview && production && !databases?.some(d => d.projectId === project.id && d.environment === "production" && d.status === "active");
  const blocked = !validTarget || !selected?.available || (isVite && provider === "kikoa") || missingProdDb
    || unsupportedVercelProduction || missingNetlifyProductionTarget
    || (needsReview && production && (!checkedPreview || reviewCases.length !== REVIEW_CASES.length || access !== "admin"));
  useEffect(() => {
    if (!open) return;
    setFailure("");
    setProvider(preset?.provider ?? (isVite ? "" : "kikoa"));
    setTargetId(preset?.targetId ?? "");
    setEnv(preset || needsReview ? "preview" : "production");
    setReviewPreview("");
    setReviewCases([]);
  }, [open, project.id, isVite, preset, needsReview]);
  return (
    <Modal open={open} onClose={onClose} title="Publish project">
      <div className="space-y-4">
        <div className="rounded-xl border border-line bg-navy-950 p-3">
          <p className="text-sm font-semibold">Your public address</p>
          {latestLive ? <a href={latestLive.url} target="_blank" rel="noopener noreferrer" className="text-cyan break-all text-sm inline-block mt-1">{latestLive.url} ↗</a>
            : <p className="text-[13px] text-muted mt-1">{caps?.kikoaHosting?.wildcardConfigured ? "KIKOA tries to verify your project’s subdomain before assigning it. If it cannot verify the subdomain, it issues a KIKOA link."
              : "KIKOA Hosting gives your published project a shareable KIKOA link. A project subdomain is not currently configured."}</p>}
        </div>
        <div className="rounded-xl border border-line p-3">
          <p className="text-sm font-semibold">Use a custom domain</p>
          {eligibleDomain
            ? <p className="text-[13px] text-muted mt-1">Buy a domain from a registrar, then <Link className="text-cyan" to={`/app/domains?project=${encodeURIComponent(project.id)}`}>connect it to this project</Link>. KIKOA does not charge for or register the domain.</p>
            : <p className="text-[13px] text-muted mt-1">Custom domains require an eligible plan. <Link className="text-cyan" to="/pricing">View Pricing</Link>.</p>}
        </div>
        {unsupportedVercelProduction && <Notice tone="warn">{sw ? `Vercel bado inaruhusu Preview pekee hapa. Tumia Netlify iliyothibitishwa${isVite ? "" : " au KIKOA Hosting"} kwa production.` : `Vercel Preview is available here, but production promotion is not verified. Use a verified Netlify target${isVite ? "" : " or KIKOA Hosting"} for production.` }</Notice>}
        {missingNetlifyProductionTarget && <Notice tone="warn">{sw ? "Chagua site halisi ya Netlify uliyoidhinisha kwa production." : "Choose the exact existing Netlify production site."}</Notice>}
        {missingProdDb && <Notice tone="warn">This app needs a verified production database. <Link to="/app/databases" className="text-cyan">Open Databases</Link>. Development credentials are never used for public releases.</Notice>}
        {latestTest?.status === "failed" && <Notice tone="warn">Latest checks failed ({latestTest.summary}). Resolve the issues before publishing.</Notice>}
        {failure && <Notice tone="bad">{failure}</Notice>}
        <label className="block"><Label>Hosting provider</Label>
          <Select value={provider} onChange={(e) => { setProvider(e.target.value); setTargetId(""); setReviewPreview(""); setReviewCases([]); }}>
            <option value="" disabled>Select hosting</option>
            {destinations.map((p: any) => <option key={p.id} value={p.id} disabled={!p.available || (isVite && p.id === "kikoa")}>{p.name}{isVite && p.id === "kikoa" ? " — static projects only" : p.available ? "" : " — connect in Settings"}</option>)}
          </Select>
          <span className="text-[12px] text-subtle">{selected?.note}</span>
        </label>
        {external && <label className="block"><Label>Destination in your account</Label>
          <Select value={targetId} disabled={loadingTargets} onChange={(e) => setTargetId(e.target.value)}>
            <option value="">{project.settings?.netlifySiteId && provider === "netlify" ? "Use previous KIKOA destination" : "Use the default KIKOA project name"}</option>
            {targetId && !targetData?.resources.some(r => r.id === targetId) && <option value={targetId} disabled>{loadingTargets ? "Checking selected target…" : "Selected target unavailable"}</option>}
            {(targetData?.resources ?? []).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
          {targetError && <span className="text-xs text-warn block">{targetError}</span>}
        </label>}
        <label className="block"><Label>Release type</Label>
          <Select value={env} onChange={(e) => setEnv(e.target.value)}><option value="production">Production</option><option value="preview">Preview</option></Select>
        </label>
        {needsReview && production && <div className="rounded-xl border border-line p-3 space-y-3">
          <h3 className="text-sm font-semibold">{sw ? "Uhakiki wa backend kabla ya publish" : "Backend workflow review before publish"}</h3>
          {access !== "admin" ? <p className="text-[13px] text-muted">{sw ? "Mmiliki au admin ndiye anayethibitisha ukaguzi huu." : "A project owner or admin must record these checks."}</p>
            : eligiblePreviews.length === 0 ? <p className="text-[13px] text-muted">{sw ? "Tengeneza Preview ya checkpoint hii na ujaribu workflow kwanza." : "Deploy a Preview of this checkpoint and test the workflow first."}</p>
            : <>
              <label className="block"><Label>{sw ? "Preview iliyopimwa" : "Preview tested"}</Label>
                <Select value={reviewPreview} onChange={e=>{setReviewPreview(e.target.value);setReviewCases([]);}}>
                  <option value="">{sw ? "Chagua preview" : "Choose preview"}</option>
                  {eligiblePreviews.map(d=><option key={d.id} value={d.id}>{d.provider} · {fmtDate(d.verifiedAt)}</option>)}
                </Select>
              </label>
              {checkedPreview && <>
                <a href={checkedPreview.url} target="_blank" rel="noopener noreferrer" className="text-cyan text-sm underline">{sw ? "Fungua preview kupima ↗" : "Open preview to test ↗"}</a>
                <p className="text-[13px] text-muted">{sw ? "Thibitisha vipimo ulivyofanya mwenyewe. Hivi si vipimo vya browser vilivyoendeshwa na AI." : "Confirm only the checks you actually ran. KIKOA has not run these browser checks for you."}</p>
                {REVIEW_CASES.map(item=><label key={item.id} className="flex items-start gap-2 text-[13px]">
                  <input type="checkbox" className="mt-0.5" checked={reviewCases.includes(item.id)}
                    onChange={e=>setReviewCases(prev=>e.target.checked ? [...new Set([...prev,item.id])] : prev.filter(id=>id!==item.id))}/>
                  <span>{sw ? item.sw : item.label}</span>
                </label>)}
              </>}
            </>}
        </div>}
        <p className="text-[13px] text-muted">Checkpoint #{versions[0]?.number ?? "—"}. {production ? "After checks, approve the public release from the Logs tab." : "A preview link won’t switch your public website."}</p>
        <Button className="w-full" loading={busy} disabled={blocked || !versions[0]?.id} onClick={async () => {
          if (lock.current || blocked || !versions[0]?.id) return;
          lock.current = true;
          setFailure("");
          setBusy(true);
          try {
            await api.post(`/projects/${project.id}/deployments`, { provider, environment: env, versionId: versions[0].id, ...(external && targetId ? { targetId } : {}),
              ...(needsReview && production ? { review:{ previewId:reviewPreview, cases:reviewCases } } : {}) });
            toast("ok", production ? "Checks running. Approve the release in Logs." : "Preview deployment started.");
            onDone();
          } catch (e) { setFailure(e instanceof Error ? e.message : "Could not publish this project."); }
          finally { setBusy(false); lock.current = false; }
        }}><Rocket className="size-4" />{production ? "Run checks" : "Create preview"}</Button>
      </div>
    </Modal>
  );
}

function ProjectSettings({ open, onClose, project, spec, access, onChanged, selectedRepo }: any) {
  const nav = useNavigate(); const toast = useToast();
  const [name, setName] = useState(project.name);
  const [rules,setRules]=useState<string>(project.settings?.instructions??"");
  const [previous,setPrevious]=useState<string>(rules);
  useEffect(()=>{if(open){const value=project.settings?.instructions??"";setPrevious(value);setRules(value)}},[open,project.id]);
  const [repo, setRepo] = useState(project.settings?.github?.repo ?? `kikoa-${project.slug}`);
  useEffect(() => { if (open && selectedRepo) setRepo(selectedRepo); }, [open, selectedRepo]);
  const [confirmName, setConfirmName] = useState("");
  const [idea, setIdea] = useState(spec?.brief?.idea ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const { data: orgs } = useApi<any[]>(open ? "/orgs" : null);
  const act = async (k: string, fn: () => Promise<any>, msg: string) => { setBusy(k); try { await fn(); toast("ok", msg); onChanged(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } };
  return (
    <Modal open={open} onClose={onClose} title="Project settings" wide>
      <div className="space-y-6">
        <section className="space-y-2"><Label>Name</Label>
          <div className="flex gap-2"><Input value={name} onChange={(e) => setName(e.target.value)} disabled={access !== "admin"} /><Button variant="outline" disabled={access !== "admin"} loading={busy === "name"} onClick={() => act("name", () => api.patch(`/projects/${project.id}`, { name }), "Renamed")}>Save</Button></div>
          <p className="text-[12px] text-subtle">Hosting address: /s/{project.slug}/ · your role: {access}</p></section>
        {(orgs ?? []).length > 0 && access === "admin" && <section className="space-y-2"><Label hint="Business">Workspace</Label>
          <Select value={project.orgId ?? ""} onChange={(e) => act("org", () => api.patch(`/projects/${project.id}`, { orgId: e.target.value || null }), "Workspace updated")}>
            <option value="">Personal (only you)</option>{orgs!.map((o) => <option key={o.id} value={o.id}>{o.name} (shared)</option>)}</Select></section>}
        <section className="space-y-2">
          <Label hint="Shared with this project">Standing instructions</Label>
          <Textarea aria-label="Standing instructions" rows={3} maxLength={2400} value={rules} readOnly={access!=="admin"} onChange={e=>setRules(e.target.value)} placeholder="Keep the brand colors, use TZS, preserve the checkout flow…"/>
          <p className="text-[12px] text-muted">Sent to AI on future requests. Keep passwords and private information out.</p>
          {access==="admin" && <Button variant="outline" disabled={!!busy || previous===rules.trim()} loading={busy==="rules"} onClick={()=>act("rules",async()=>{
            await api.patch(`/projects/${project.id}/instructions`,{text:rules,previous});setPrevious(rules.trim());
          },"Instructions saved")}>Save instructions</Button>}
        </section>
        <section className="space-y-2"><Label hint="creates a new plan version (1 coin)">Revise the specification</Label>
          <Textarea rows={4} value={idea} onChange={(e) => setIdea(e.target.value)} />
          <Button variant="outline" disabled={access === "read" || idea.length < 20} loading={busy === "plan"} onClick={() => act("plan", () => api.post(`/projects/${project.id}/plan`, { idea }, { idempotent: true }), "Re-planning started")}>Generate new plan</Button></section>
        <section className="space-y-2"><Label hint="Pro and above">Sync to GitHub</Label>
          <div className="flex gap-2"><Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repo or repo" /><Button variant="outline" loading={busy === "gh"} disabled={access === "read"} onClick={() => { if (confirm(`Push the current project files to "${repo}"? Matching files on the default branch will be updated. Connected CI may run.`)) void act("gh", () => api.post(`/projects/${project.id}/github`, { repo, private: true }), "Pushed to GitHub"); }}>Push</Button></div>
          {project.settings?.github && <p className="text-[12px] text-subtle">Last sync: {project.settings.github.repo} · {ago(project.settings.github.syncedAt)}</p>}</section>
        {access === "admin" && <section className="space-y-2 border-t border-line pt-5"><Label>Delete project</Label>
          <p className="text-[13px] text-muted">Permanently deletes files, checkpoints and history. Type <strong className="text-white">{project.name}</strong> to confirm.</p>
          <div className="flex gap-2"><Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} /><Button variant="danger" disabled={confirmName !== project.name} loading={busy === "del"}
            onClick={async () => { setBusy("del"); try { await api.del(`/projects/${project.id}`, { confirmName }); nav("/build#recent"); } catch (e) { toast("bad", (e as Error).message); setBusy(null); } }}>Delete</Button></div></section>}
      </div>
    </Modal>
  );
}
