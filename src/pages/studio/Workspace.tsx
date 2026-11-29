import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowLeft, Eye, Rocket, Send, RefreshCw, ExternalLink, Monitor, Tablet, Smartphone, FileCode2, FileText, Database, Globe, Settings2,
  CheckCircle2, XCircle, Circle, Loader2, Terminal, FlaskConical, History, Play, RotateCcw, Save, Coins, AlertTriangle, MessageSquare, Code2, ListChecks, Copy,
} from "lucide-react";
import { api, ago } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { Button, Card, Input, Label, Logo, Modal, Notice, Select, Spinner, StatusBadge, Tabs, Textarea, cx, useApi, useToast } from "../../components/ui";

type Job = { id: string; kind: string; status: string; stage: string | null; progress: number; error: string | null; events: any[]; tasks: any[] };
type Panel = "publish" | "database" | "domain" | null;

function useJobStream(jobId: string | null, onDone: () => void) {
  const [job, setJob] = useState<Job | null>(null);
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => {
    if (!jobId) { setJob(null); return; }
    const es = new EventSource(`/api/jobs/${jobId}/stream`);
    es.addEventListener("job", (e) => setJob(JSON.parse((e as MessageEvent).data)));
    es.addEventListener("done", () => { es.close(); done.current(); });
    return () => es.close();
  }, [jobId]);
  return job;
}

/**
 * Infrastructure requests typed into the chat ("deploy to Netlify", "connect my domain
 * shop.co.tz", "connect Supabase") open the guided setup instead of spending AI Coins.
 */
export function detectIntent(text: string): { kind: Exclude<Panel, null>; provider?: string; host?: string } | null {
  const s = text.toLowerCase().trim();
  const verb = /\b(connect|link|add|set ?up|attach|use|unganisha|ongeza|weka|tumia)\b/;
  if (/^(please\s+|tafadhali\s+)?(deploy|publish|(ku)?chapisha|launch|go live)\b/.test(s) ||
    /\b(deploy|publish|(ku)?chapisha|host|peleka|(ku)?weka)\b.*\b(netlify|vercel|kikoa|production|live|hewani)\b/.test(s) ||
    (/\b(netlify|vercel)\b/.test(s) && verb.test(s))) {
    return { kind: "publish", provider: s.includes("netlify") ? "netlify" : s.includes("vercel") ? "vercel" : undefined };
  }
  if (/\b(domain|dns|kikoa la)\b/.test(s) && (verb.test(s) || s.split(/\s+/).length <= 6)) {
    return { kind: "domain", host: text.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i)?.[1] };
  }
  if (/\bsupabase\b/.test(s) || (/\b(database|hifadhidata|backend)\b/.test(s) && verb.test(s) && !/\b(table|column|field|jedwali|safu)\b/.test(s))) {
    return { kind: "database" };
  }
  return null;
}

const VIEWPORTS = { desktop: "100%", tablet: "820px", mobile: "390px" } as const;

export default function Workspace() {
  const { id } = useParams();
  const { me, refresh: refreshMe } = useAuth();
  const toast = useToast();
  const { data, loading, error, reload } = useApi<any>(`/projects/${id}`);
  const { data: messages, reload: reloadMsgs } = useApi<any[]>(`/projects/${id}/messages`);
  const { data: pricing } = useApi<any>("/estimate");
  const [view, setView] = useState<"chat" | "preview" | "code" | "logs">("chat");
  const [rightTab, setRightTab] = useState<"preview" | "code" | "logs">("preview");
  const [panel, setPanel] = useState<Panel>(null);
  const [panelHint, setPanelHint] = useState<{ provider?: string; host?: string }>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const activeJobId = data?.activeJob?.id ?? null;
  const onDone = useCallback(() => { reload(); reloadMsgs(); refreshMe(); setPreviewKey((k) => k + 1); }, [reload, reloadMsgs, refreshMe]);
  const job = useJobStream(activeJobId, onDone);

  if (loading && !data) return <Spinner label="Opening project…" />;
  if (error) return <div className="p-6"><Notice tone="bad">{error}</Notice><Link to="/app/projects" className="text-cyan text-sm mt-3 inline-block">← Back to projects</Link></div>;
  const { project, versions, access } = data;
  const canWrite = access !== "read";
  const busy = !!activeJobId;
  const hasFiles = data.files.length > 0;
  const open = (p: Panel, hint: { provider?: string; host?: string } = {}) => { setPanelHint(hint); setPanel(p); };

  const chat = <ChatPanel data={data} messages={messages ?? []} job={job} pricing={pricing} canWrite={canWrite} busy={busy} balance={me?.balance ?? 0}
    onChanged={() => { reload(); reloadMsgs(); refreshMe(); }} onIntent={(i: { kind: Exclude<Panel, null>; provider?: string; host?: string }) => open(i.kind, i)} toast={toast} />;
  const preview = <PreviewPanel projectId={project.id} hasFiles={hasFiles} busy={busy} reloadKey={previewKey} onRefresh={() => setPreviewKey((k) => k + 1)} />;
  const code = <CodePanel data={data} canWrite={canWrite && !busy} onSaved={() => { reload(); setPreviewKey((k) => k + 1); }} />;
  const logs = <LogsPanel data={data} canWrite={canWrite} toast={toast} onChanged={reload} />;

  return (
    <div className="h-screen flex flex-col bg-navy-900">
      <header className="h-14 shrink-0 flex items-center gap-2 sm:gap-3 px-3 sm:px-4 border-b border-line bg-navy-950/60">
        <Link to="/app/projects" aria-label="Back to projects" className="text-muted hover:text-white"><ArrowLeft className="size-5" /></Link>
        <Link to="/app" className="hidden sm:block" aria-label="Kikoa home"><Logo size={22} word={false} /></Link>
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <h1 className="font-semibold truncate text-[15px]">{project.name}</h1>
          <span className="hidden sm:inline-flex"><StatusBadge status={project.status} /></span>
          <span className="hidden xl:inline text-[12px] text-subtle">{busy ? "Working…" : versions[0] ? `Checkpoint #${versions[0].number}` : ""}</span>
        </div>
        <span className="hidden md:flex items-center gap-1 text-sm text-cyan mr-1"><Coins className="size-4" />{me?.balance}</span>
        <Button size="sm" variant="ghost" onClick={() => open("database")} title="Connect a database"><Database className="size-4" /><span className="hidden lg:inline">Database</span></Button>
        <Button size="sm" variant="ghost" onClick={() => open("domain")} title="Connect a domain"><Globe className="size-4" /><span className="hidden lg:inline">Domain</span></Button>
        <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)} aria-label="Project settings"><Settings2 className="size-4" /></Button>
        <Button size="sm" disabled={!hasFiles || !canWrite || busy} onClick={() => open("publish")}><Rocket className="size-4" /><span className="hidden sm:inline">Publish</span></Button>
      </header>

      <div className="flex-1 min-h-0 hidden lg:grid lg:grid-cols-[minmax(360px,440px)_1fr]">
        <div className="border-r border-line min-h-0 flex flex-col">{chat}</div>
        <div className="min-h-0 flex flex-col">
          <div className="shrink-0 flex items-center gap-1 px-3 h-11 border-b border-line">
            {([["preview", Eye, "Preview"], ["code", Code2, "Code"], ["logs", ListChecks, "Logs"]] as const).map(([k, Icon, l]) => (
              <button key={k} onClick={() => setRightTab(k)} className={cx("px-3 h-8 rounded-lg text-[13px] font-medium inline-flex items-center gap-1.5", rightTab === k ? "bg-navy-700 text-white" : "text-muted hover:text-white")}><Icon className="size-4" />{l}</button>
            ))}
          </div>
          <div className="flex-1 min-h-0">{rightTab === "preview" ? preview : rightTab === "code" ? code : logs}</div>
        </div>
      </div>

      <div className="flex-1 min-h-0 lg:hidden flex flex-col">
        <div className="flex-1 min-h-0 flex flex-col">{view === "chat" ? chat : view === "preview" ? preview : view === "code" ? code : logs}</div>
        <nav className="shrink-0 grid grid-cols-4 border-t border-line bg-navy-950" aria-label="Project views">
          {([["chat", MessageSquare, "Chat"], ["preview", Eye, "Preview"], ["code", Code2, "Code"], ["logs", ListChecks, "Logs"]] as const).map(([k, Icon, l]) => (
            <button key={k} onClick={() => setView(k)} className={cx("py-2.5 flex flex-col items-center gap-0.5 text-[11px]", view === k ? "text-cyan" : "text-muted")}><Icon className="size-5" />{l}</button>
          ))}
        </nav>
      </div>

      <PublishModal open={panel === "publish"} onClose={() => setPanel(null)} project={project} versions={versions} latestTest={data.latestTest} hasFiles={hasFiles}
        initialProvider={panelHint.provider} onDomain={() => open("domain")} onChanged={reload} />
      <DatabaseModal open={panel === "database"} onClose={() => { setPanel(null); reload(); }} project={project} databases={data.databases} canAdmin={access === "admin"} onChanged={reload} />
      <DomainModal open={panel === "domain"} onClose={() => setPanel(null)} project={project} initialHost={panelHint.host} onPublish={() => open("publish")} />
      <ProjectSettings open={settingsOpen} onClose={() => setSettingsOpen(false)} project={project} spec={data.spec} access={access} onChanged={reload} />
    </div>
  );
}

/* ---------------------------------------------------------------- chat */

function ChatPanel({ data, messages, job, pricing, canWrite, busy, balance, onChanged, onIntent, toast }: any) {
  const { project, spec } = data;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages.length, job?.events?.length]);
  const hasFiles = data.files.length > 0;
  const lastJob = data.jobs[0];
  const showPlan = !busy && project.status === "plan_ready" && spec?.architecture;
  const cost = pricing?.modify ?? 1;

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const t = text.trim(); if (t.length < 3) return;
    const intent = detectIntent(t);
    if (intent) { onIntent(intent); setText(""); return; }
    if (!hasFiles) { toast("info", "Wait for the first build to finish, then describe changes here."); return; }
    setSending(true);
    try { await api.post(`/projects/${project.id}/messages`, { content: t }, { idempotent: true }); setText(""); onChanged(); }
    catch (err) { toast("bad", (err as Error).message); } finally { setSending(false); }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto scroll-thin p-4 space-y-3">
        {messages.map((m: any) => (
          <div key={m.id} className={cx("fade-in max-w-[92%] rounded-2xl px-4 py-3 text-[14px] leading-relaxed whitespace-pre-wrap", m.role === "user" ? "ml-auto bg-blue/25 border border-blue/30" : "bg-navy-850 border border-line")}>
            {m.content.replace(/\*\*/g, "")}
            <p className="text-[11px] text-subtle mt-1.5">{ago(m.createdAt)}</p>
          </div>
        ))}
        {(job || busy) && <Progress job={job} />}
        {showPlan && <PlanCard data={data} pricing={pricing} canWrite={canWrite} balance={balance} onChanged={onChanged} toast={toast} />}
        {!busy && lastJob?.status === "failed" && lastJob.kind === "build" && canWrite && (
          <Card className="p-4">
            <p className="text-sm flex items-start gap-2"><AlertTriangle className="size-4 text-warn shrink-0 mt-0.5" />The build stopped: {lastJob.error}</p>
            <Button size="sm" className="mt-3" onClick={async () => { try { await api.post(`/jobs/${lastJob.id}/resume`); onChanged(); } catch (e) { toast("bad", (e as Error).message); } }}>
              <RotateCcw className="size-4" />Resume ({pricing?.build ?? 3} coins · finished steps are kept)</Button>
          </Card>
        )}
        {!busy && project.status === "failed" && !spec?.architecture && canWrite && <RePlan project={project} spec={spec} pricing={pricing} onChanged={onChanged} toast={toast} />}
        {!busy && hasFiles && project.status === "ready_for_review" && (
          <Card className="p-4">
            <p className="text-sm font-medium">Your app is ready. Next steps:</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => onIntent({ kind: "publish" })}><Rocket className="size-4" />Publish</Button>
              <Button size="sm" variant="outline" onClick={() => onIntent({ kind: "database" })}><Database className="size-4" />Connect database</Button>
              <Button size="sm" variant="outline" onClick={() => onIntent({ kind: "domain" })}><Globe className="size-4" />Connect domain</Button>
            </div>
          </Card>
        )}
        <div ref={endRef} />
      </div>
      {canWrite && (
        <form onSubmit={send} className="shrink-0 p-3 border-t border-line">
          <div className="rounded-2xl border border-line bg-navy-950/60 focus-within:border-blue">
            <textarea rows={2} value={text} disabled={busy} maxLength={4000} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
              placeholder={busy ? "Kikoa is working… you can type again when it finishes." : hasFiles ? "Ask for a change, or say “deploy to Netlify”, “connect my domain”…" : "The first version is being prepared…"}
              className="w-full resize-none bg-transparent px-3.5 pt-3 text-[14px] placeholder:text-subtle focus:outline-none" />
            <div className="flex items-center justify-between gap-2 px-2 pb-2">
              <span className="text-[11px] text-subtle pl-1.5">Changes cost {cost} coin · setup requests are free</span>
              <Button type="submit" size="sm" loading={sending} disabled={busy || text.trim().length < 3 || (hasFiles && !detectIntent(text) && balance < cost)} aria-label="Send"><Send className="size-4" /></Button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

function RePlan({ project, spec, pricing, onChanged, toast }: any) {
  const [idea, setIdea] = useState(spec?.brief?.idea ?? project.description);
  const [busy, setBusy] = useState(false);
  return (
    <Card className="p-4 space-y-3">
      <p className="text-sm font-medium">Planning did not complete. Adjust your description and try again.</p>
      <Textarea rows={4} value={idea} onChange={(e) => setIdea(e.target.value)} />
      <Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { await api.post(`/projects/${project.id}/plan`, { idea }, { idempotent: true }); onChanged(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(false); } }}>
        Try again ({pricing?.plan ?? 1} coin)</Button>
    </Card>
  );
}

/** Only shown when the automatic build could not start (e.g. not enough coins). */
function PlanCard({ data, pricing, canWrite, balance, onChanged, toast }: any) {
  const { spec, project } = data;
  const req = spec.requirements ?? {};
  const [working, setWorking] = useState(false);
  const cost = pricing?.build ?? 3;
  const build = async () => {
    setWorking(true);
    try {
      if (spec.status !== "approved") await api.post(`/projects/${project.id}/specs/${spec.id}/approve`);
      await api.post(`/projects/${project.id}/build`, {}, { idempotent: true });
      onChanged();
    } catch (e) { toast("bad", (e as Error).message); } finally { setWorking(false); }
  };
  return (
    <Card className="p-4 fade-in">
      <p className="text-[12px] uppercase tracking-wider text-subtle">Plan</p>
      <p className="text-sm mt-1">{(req.pages ?? []).map((p: any) => p.name).join(" · ") || "Single page"}</p>
      {canWrite && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button size="sm" loading={working} disabled={balance < cost} onClick={build}><Play className="size-4" />Build it ({cost} coins)</Button>
          {balance < cost && <Link to="/app/billing" className="text-[13px] text-cyan">Top up coins</Link>}
        </div>
      )}
    </Card>
  );
}

const STAGE: Record<string, string> = { requirements: "Understanding your request", architecture: "Planning the build", testing: "Checking everything works", fixing: "Fixing problems", editing: "Applying your change", retrieval: "Reading your project", validate: "Validating", deploy: "Deploying", verify: "Verifying" };

function Progress({ job }: { job: Job | null }) {
  if (!job) return <Card className="p-4 text-sm text-muted flex items-center gap-2"><Loader2 className="size-4 animate-spin" />Starting…</Card>;
  const stage = job.stage?.startsWith("task:") ? "Building" : STAGE[job.stage ?? ""] ?? "Working";
  const last = (job.events ?? []).filter((e) => e.type !== "queued").slice(-4);
  return (
    <Card className="p-4 fade-in">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="font-medium text-sm flex items-center gap-2"><Loader2 className="size-4 animate-spin text-cyan" />{stage}</p>
        <span className="text-[12px] text-subtle">{job.progress}%</span>
      </div>
      <div className="h-1.5 rounded bg-navy-700 overflow-hidden"><div className="h-full bg-gradient-to-r from-blue to-cyan transition-all" style={{ width: `${job.progress}%` }} /></div>
      {job.tasks?.length > 0 && (
        <ul className="mt-3 space-y-1 text-[13px]">
          {job.tasks.map((t: any) => (
            <li key={t.id} className="flex items-center gap-2">
              {t.status === "done" ? <CheckCircle2 className="size-4 text-ok" /> : t.status === "failed" ? <XCircle className="size-4 text-bad" /> : t.status === "running" ? <Loader2 className="size-4 animate-spin text-cyan" /> : <Circle className="size-4 text-subtle" />}
              <span className={t.status === "pending" ? "text-muted" : ""}>{t.title}</span>
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-3 space-y-0.5 font-mono text-[11.5px] text-muted">
        {last.map((e, i) => <li key={i} className={cx("truncate", (e.type === "file_error" || e.type === "task_failed" || e.type === "failed") && "text-bad")}>{e.message}</li>)}
      </ul>
      {job.error && <p className="mt-2 text-[13px] text-bad">{job.error}</p>}
    </Card>
  );
}

/* ---------------------------------------------------------------- preview */

function PreviewPanel({ projectId, hasFiles, busy, reloadKey, onRefresh }: { projectId: string; hasFiles: boolean; busy: boolean; reloadKey: number; onRefresh: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [vp, setVp] = useState<keyof typeof VIEWPORTS>("desktop");
  useEffect(() => {
    if (!hasFiles) return;
    api.post(`/projects/${projectId}/preview-url`).then((r) => setUrl(r.url)).catch(() => setUrl(null));
  }, [projectId, hasFiles, reloadKey]);
  return (
    <div className="h-full flex flex-col">
      <div className="h-10 shrink-0 flex items-center gap-1 px-3 border-b border-line">
        <span className="text-[12px] text-subtle mr-auto">{busy ? "Updating…" : url ? "Live preview" : ""}</span>
        {([["desktop", Monitor], ["tablet", Tablet], ["mobile", Smartphone]] as const).map(([k, Icon]) => (
          <button key={k} onClick={() => setVp(k)} aria-label={`${k} view`} className={cx("p-1.5 rounded", vp === k ? "bg-navy-700 text-white" : "text-muted hover:text-white")}><Icon className="size-4" /></button>
        ))}
        <button onClick={onRefresh} aria-label="Reload preview" className="p-1.5 text-muted hover:text-white"><RefreshCw className="size-4" /></button>
        {url && <a href={url} target="_blank" rel="noopener" aria-label="Open preview in a new tab" className="p-1.5 text-muted hover:text-white"><ExternalLink className="size-4" /></a>}
      </div>
      <div className="flex-1 min-h-0 bg-navy-950 flex justify-center overflow-auto p-2">
        {!hasFiles ? (
          <div className="self-center text-center text-sm text-muted px-6">{busy ? <span className="inline-flex items-center gap-2"><Loader2 className="size-4 animate-spin" />Your app appears here as soon as the first version is ready.</span> : "No files yet."}</div>
        ) : !url ? <Spinner /> : (
          <iframe key={`${url}-${reloadKey}`} src={url} title="Project preview" sandbox="allow-scripts allow-forms allow-popups allow-modals"
            className="h-full bg-white rounded-lg border border-line transition-all" style={{ width: VIEWPORTS[vp], maxWidth: "100%" }} />
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- code */

function CodePanel({ data, canWrite, onSaved }: { data: any; canWrite: boolean; onSaved: () => void }) {
  const files: any[] = data.files;
  const [path, setPath] = useState<string | null>(files.find((f) => f.path === "index.html")?.path ?? files[0]?.path ?? null);
  const [content, setContent] = useState<string | null>(null);
  const [orig, setOrig] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!path) return; setContent(null);
    api.get(`/projects/${data.project.id}/files/content?path=${encodeURIComponent(path)}`).then((f) => { setContent(f.content); setOrig(f.content); }).catch((e) => toast("bad", e.message));
  }, [path, data.project.id, toast]);
  if (!files.length) return <p className="p-6 text-sm text-muted">Files appear here once the first version is built.</p>;
  const readOnly = !canWrite || path === "kikoa.config.js";
  return (
    <div className="h-full grid grid-cols-[200px_1fr] min-h-0">
      <ul className="border-r border-line overflow-y-auto scroll-thin p-2 text-[12.5px] font-mono">
        {files.map((f) => (
          <li key={f.path}><button onClick={() => setPath(f.path)} className={cx("w-full flex items-center gap-2 rounded px-2 py-1.5 text-left", path === f.path ? "bg-navy-700 text-white" : "text-white/80 hover:bg-navy-800")}>
            {f.path.endsWith(".html") ? <FileText className="size-3.5 text-cyan shrink-0" /> : <FileCode2 className="size-3.5 text-blue shrink-0" />}<span className="truncate">{f.path}</span></button></li>
        ))}
      </ul>
      <div className="min-h-0 flex flex-col">
        {content === null ? <Spinner /> : (
          <>
            <textarea value={content} onChange={(e) => setContent(e.target.value)} readOnly={readOnly} spellCheck={false} aria-label={path ?? "File"}
              className="flex-1 min-h-0 w-full bg-navy-950 p-3 font-mono text-[12.5px] leading-relaxed text-white/90 focus:outline-none resize-none" />
            <div className="shrink-0 flex justify-between items-center px-3 py-2 border-t border-line">
              <span className="text-[12px] text-subtle">{readOnly ? "Read only" : content !== orig ? "Unsaved changes" : "Saved"} · manual edits are free</span>
              {!readOnly && <Button size="sm" loading={saving} disabled={content === orig} onClick={async () => { setSaving(true); try { await api.put(`/projects/${data.project.id}/files`, { path, content }); setOrig(content); onSaved(); toast("ok", "Saved"); } catch (e) { toast("bad", (e as Error).message); } finally { setSaving(false); } }}><Save className="size-3.5" />Save</Button>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- logs */

function LogsPanel({ data, canWrite, toast, onChanged }: any) {
  const [tab, setTab] = useState<"tests" | "builds" | "terminal" | "deploys" | "checkpoints">("tests");
  return (
    <div className="h-full flex flex-col">
      <Tabs className="px-2 shrink-0" value={tab} onChange={setTab} tabs={[
        { id: "tests", label: <span className="flex items-center gap-1.5"><FlaskConical className="size-3.5" />Checks</span> },
        { id: "builds", label: <span className="flex items-center gap-1.5"><ListChecks className="size-3.5" />Build logs</span> },
        { id: "deploys", label: <span className="flex items-center gap-1.5"><Rocket className="size-3.5" />Deployments</span> },
        { id: "checkpoints", label: <span className="flex items-center gap-1.5"><History className="size-3.5" />Checkpoints</span> },
        { id: "terminal", label: <span className="flex items-center gap-1.5"><Terminal className="size-3.5" />Terminal</span> },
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
        <p className="text-muted">{latest ? `${latest.summary} · ${ago(latest.createdAt)}` : "No checks yet."}</p>
        <Button size="sm" variant="outline" loading={running} onClick={async () => { setRunning(true); try { await api.post(`/projects/${projectId}/tests/run`); reload(); } catch (e) { toast("bad", (e as Error).message); } finally { setRunning(false); } }}>Run checks (free)</Button>
      </div>
      {latest && <ul className="space-y-1.5">{(latest.checks as any[]).map((c) => (
        <li key={c.id} className="flex gap-2"><span className="shrink-0 w-20"><StatusBadge status={c.status} /></span><div><p className="text-white">{c.name}</p><p className="text-muted whitespace-pre-wrap font-mono text-[12px]">{c.detail}</p></div></li>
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
      <span>{b.kind.replace(/_/g, " ")} <span className="text-subtle">· {ago(b.createdAt)}</span></span><StatusBadge status={b.status} /></button>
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
  if (status && !status.configured) return <p className="text-muted">The remote terminal is only needed for React projects and is not configured on this installation. Web projects are checked automatically.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">{["install", "typecheck", "lint", "test", "build", "preview"].map((a) => <Button key={a} size="sm" variant="outline" disabled={!canWrite || !!jobId} onClick={() => run(a)}>{a}</Button>)}</div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run("custom"); }}>
        <Input className="font-mono h-8" value={cmd} onChange={(e) => setCmd(e.target.value)} aria-label="Command" />
        <Button size="sm" type="submit" disabled={!canWrite || !!jobId}>Run</Button>
      </form>
      {job && <p className="text-muted">{job.status} · {job.events.at(-1)?.message}</p>}
      <pre className="bg-navy-950 border border-line rounded p-2 font-mono text-[12px] whitespace-pre-wrap min-h-24 max-h-72 overflow-auto">{last ? last.logs : "Output appears here."}</pre>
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
  if (!data?.length) return <p className="text-muted">No deployments yet. Press Publish.</p>;
  return <ul className="space-y-2">{data.map((d) => (
    <li key={d.id} className="border border-line rounded-lg p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{d.provider} · {d.environment} <span className="text-subtle">· {ago(d.createdAt)}</span></span>
        <div className="flex items-center gap-2"><StatusBadge status={d.status} />
          {d.url && d.status === "live" && <a href={d.url} target="_blank" rel="noopener" className="text-cyan">Open</a>}
          <button className="text-muted hover:text-white" onClick={() => setOpen(open === d.id ? null : d.id)}>Logs</button></div>
      </div>
      {d.status === "awaiting_approval" && <ApproveDeploy dep={d} toast={toast} onDone={() => { reload(); onChanged(); }} />}
      {d.status === "superseded" && d.verifiedAt && d.environment === "production" && d.provider !== "vercel" && (
        <Button size="sm" variant="ghost" className="mt-1" onClick={async () => { if (!confirm("Restore this deployment as the live version?")) return; try { await api.post(`/deployments/${d.id}/rollback`, { confirm: true }); reload(); } catch (e) { toast("bad", (e as Error).message); } }}><RotateCcw className="size-3.5" />Roll back to this</Button>
      )}
      {d.error && <p className="text-bad mt-1">{d.error}</p>}
      {open === d.id && <pre className="mt-2 bg-navy-950 rounded p-2 font-mono text-[12px] whitespace-pre-wrap">{(d.logs as string[]).join("\n")}</pre>}
    </li>
  ))}</ul>;
}

function ApproveDeploy({ dep, toast, onDone }: any) {
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "approve" | "reject") => {
    setBusy(true);
    try { await api.post(`/approvals/${dep.approvalId}/decide`, { decision }); onDone(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2"><span className="text-warn text-[13px]">Checks passed.</span>
      <Button size="sm" loading={busy} onClick={() => decide("approve")}>Approve & go live</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => decide("reject")}>Cancel</Button></div>
  );
}

function CheckpointsTab({ data, canWrite, toast, onChanged }: any) {
  const [label, setLabel] = useState("");
  return (
    <div>
      {canWrite && <form className="flex gap-2 mb-3" onSubmit={async (e) => { e.preventDefault(); try { await api.post(`/projects/${data.project.id}/checkpoints`, { label }); setLabel(""); onChanged(); } catch (err) { toast("bad", (err as Error).message); } }}>
        <Input className="h-8" placeholder="Checkpoint name" value={label} onChange={(e) => setLabel(e.target.value)} required /><Button size="sm" type="submit"><Save className="size-3.5" />Save</Button></form>}
      {data.versions.length === 0 ? <p className="text-muted">No checkpoints yet.</p> : <ul className="space-y-1">{data.versions.map((v: any, i: number) => (
        <li key={v.id} className="flex items-center justify-between gap-2 py-1">
          <span><span className="font-mono text-cyan">#{v.number}</span> {v.label} <span className="text-subtle">· {ago(v.createdAt)}</span></span>
          {canWrite && i > 0 && <Button size="sm" variant="ghost" onClick={async () => { if (!confirm(`Restore checkpoint #${v.number}? Current files are saved as a checkpoint first.`)) return; try { await api.post(`/projects/${data.project.id}/checkpoints`, { label: "Before restore" }); await api.post(`/projects/${data.project.id}/versions/${v.id}/restore`); onChanged(); toast("ok", `Restored #${v.number}`); } catch (e) { toast("bad", (e as Error).message); } }}>Restore</Button>}
        </li>))}</ul>}
    </div>
  );
}

/* ---------------------------------------------------------------- guided setup */

const TOKEN_HELP: Record<string, { name: string; label: string; help: string; pattern?: string }> = {
  supabase: { name: "Supabase", label: "Personal access token (starts with sbp_)", help: "supabase.com → Account → Access Tokens → Generate new token." },
  netlify: { name: "Netlify", label: "Personal access token", help: "app.netlify.com → User settings → Applications → New access token." },
  vercel: { name: "Vercel", label: "Access token", help: "vercel.com → Account Settings → Tokens → Create." },
};

/** Connects a provider account in place, so the user never leaves the project. */
function ConnectAccount({ provider, onConnected }: { provider: keyof typeof TOKEN_HELP; onConnected: () => void }) {
  const [token, setToken] = useState(""); const [busy, setBusy] = useState(false);
  const toast = useToast(); const h = TOKEN_HELP[provider];
  return (
    <form className="space-y-2" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true);
      try { await api.post(`/integrations/${provider}`, { token: token.trim() }); toast("ok", `${h.name} connected`); setToken(""); onConnected(); }
      catch (err) { toast("bad", (err as Error).message); } finally { setBusy(false); }
    }}>
      <Label>{h.label}</Label>
      <div className="flex gap-2"><Input type="password" autoComplete="off" required value={token} onChange={(e) => setToken(e.target.value)} /><Button type="submit" loading={busy}>Connect</Button></div>
      <p className="text-[12px] text-subtle">{h.help} The token is verified, encrypted on the server and never shown again.</p>
    </form>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children?: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className={cx("size-7 shrink-0 grid place-items-center rounded-full text-[13px] font-semibold", done ? "bg-ok/20 text-ok" : "bg-navy-700 text-white")}>{done ? <CheckCircle2 className="size-4" /> : n}</span>
      <div className="flex-1 min-w-0 pb-5"><p className="font-medium text-[14px] leading-7">{title}</p>{children && <div className="mt-2 text-[13px]">{children}</div>}</div>
    </li>
  );
}

function PublishModal({ open, onClose, project, versions, latestTest, hasFiles, initialProvider, onDomain, onChanged }: any) {
  const { data: caps, reload: reloadCaps } = useApi<any>(open ? "/capabilities" : null);
  const [provider, setProvider] = useState("kikoa");
  const [env, setEnv] = useState<"production" | "preview">("production");
  const [busy, setBusy] = useState(false);
  const [depId, setDepId] = useState<string | null>(null);
  const [dep, setDep] = useState<any>(null);
  const [poll, setPoll] = useState(0);
  const toast = useToast();
  useEffect(() => { if (open) { setProvider(initialProvider ?? "kikoa"); setDepId(null); setDep(null); } }, [open, initialProvider]);
  useEffect(() => {
    if (!depId) return;
    let stop = false;
    const tick = async () => {
      const list = await api.get<any[]>(`/projects/${project.id}/deployments`).catch(() => []);
      const d = list.find((x) => x.id === depId); if (!stop) setDep(d ?? null);
      if (!stop && (!d || !["live", "failed", "superseded"].includes(d.status))) setTimeout(tick, 2500);
      if (d?.status === "live") onChanged();
    };
    tick();
    return () => { stop = true; };
  }, [depId, poll, project.id, onChanged]);
  const providers = useMemo(() => (caps?.deployProviders ?? []).filter((p: any) => !p.planned), [caps]);
  const chosen = providers.find((p: any) => p.id === provider);

  const start = async () => {
    setBusy(true);
    try { const r = await api.post(`/projects/${project.id}/deployments`, { provider, environment: env }); setDepId(r.deployment.id); }
    catch (e) { toast("bad", (e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Publish">
      {!hasFiles ? <Notice>Build the project first.</Notice> : depId ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between"><p className="text-sm">{chosen?.name} · {env}</p>{dep && <StatusBadge status={dep.status} />}</div>
          {!dep || ["checking", "deploying", "verifying", "approved"].includes(dep.status) ? <p className="text-sm text-muted flex items-center gap-2"><Loader2 className="size-4 animate-spin" />{dep?.status === "deploying" ? "Uploading your site…" : dep?.status === "verifying" ? "Checking the live address…" : "Running checks…"}</p> : null}
          {dep?.status === "awaiting_approval" && <ApproveDeploy dep={dep} toast={toast} onDone={() => setPoll((p) => p + 1)} />}
          {dep?.status === "live" && (
            <div className="space-y-3">
              <Notice tone="ok">Your site is live.</Notice>
              <a href={dep.url} target="_blank" rel="noopener" className="flex items-center gap-2 break-all text-cyan text-sm"><ExternalLink className="size-4 shrink-0" />{dep.url}</a>
              {env === "production" && <Button variant="outline" onClick={() => { onClose(); onDomain(); }}><Globe className="size-4" />Connect your own domain</Button>}
            </div>
          )}
          {dep?.status === "failed" && <Notice tone="bad">{dep.error ?? "Publishing failed."} See Logs → Deployments.</Notice>}
          {dep?.logs?.length > 0 && <pre className="bg-navy-950 rounded-lg p-2 font-mono text-[11.5px] whitespace-pre-wrap max-h-40 overflow-auto text-muted">{(dep.logs as string[]).slice(-6).join("\n")}</pre>}
        </div>
      ) : (
        <ol>
          <Step n={1} title="Where should it go live?" done={!!chosen?.available}>
            <div className="grid grid-cols-3 gap-2">
              {providers.map((p: any) => (
                <button key={p.id} type="button" onClick={() => setProvider(p.id)}
                  className={cx("rounded-xl border px-3 py-2.5 text-left", provider === p.id ? "border-blue bg-blue/15" : "border-line hover:border-blue/50")}>
                  <span className="block font-medium text-[13px]">{p.id === "kikoa" ? "Kikoa" : p.name}</span>
                  <span className={cx("block text-[11px]", p.available ? "text-ok" : "text-subtle")}>{p.available ? "Ready" : "Connect"}</span>
                </button>
              ))}
            </div>
            {chosen && !chosen.available && TOKEN_HELP[provider] && <div className="mt-3"><ConnectAccount provider={provider as any} onConnected={reloadCaps} /></div>}
          </Step>
          <Step n={2} title="Publish">
            {latestTest?.status === "failed" && <div className="mb-2"><Notice tone="warn">The latest checks failed ({latestTest.summary}). Ask Kikoa to fix them first.</Notice></div>}
            <p className="text-muted mb-3">Checkpoint #{versions[0]?.number ?? "—"} is checked, published and verified. Production asks for one final confirmation.</p>
            <div className="flex items-center gap-2">
              <Button loading={busy} disabled={!chosen?.available} onClick={start}><Rocket className="size-4" />{env === "production" ? "Publish" : "Publish preview"}</Button>
              <Select className="w-auto h-10" value={env} onChange={(e) => setEnv(e.target.value as any)} aria-label="Environment"><option value="production">Production</option><option value="preview">Preview link</option></Select>
            </div>
          </Step>
        </ol>
      )}
    </Modal>
  );
}

const REGIONS = ["eu-central-1", "eu-west-1", "eu-west-2", "us-east-1", "ap-south-1", "ap-southeast-1"];

function DatabaseModal({ open, onClose, project, databases, canAdmin, onChanged }: any) {
  const { data: caps, reload: reloadCaps } = useApi<any>(open ? "/capabilities" : null);
  const connected = !!caps?.databaseProviders?.[0]?.available;
  const { data: orgs } = useApi<any[]>(open && connected ? "/supabase/organizations" : null, [connected]);
  const db = (databases ?? []).find((d: any) => d.environment === "development") ?? databases?.[0];
  const [mode, setMode] = useState<"create" | "existing">("create");
  const [org, setOrg] = useState(""); const [region, setRegion] = useState("eu-central-1"); const [ref, setRef] = useState("");
  const [approval, setApproval] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => {
    if (!open || !db || !["requested", "provisioning"].includes(db.status)) return;
    const t = setInterval(onChanged, 5000); return () => clearInterval(t);
  }, [open, db, onChanged]);
  const act = async (k: string, fn: () => Promise<any>, msg?: string) => { setBusy(k); try { const r = await fn(); if (msg) toast("ok", msg); onChanged(); return r; } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } };

  return (
    <Modal open={open} onClose={onClose} title="Connect a database (Supabase)">
      {!canAdmin ? <Notice>Only the project owner or an admin can connect a database.</Notice> : (
        <ol>
          <Step n={1} title="Connect your Supabase account" done={connected}>
            {caps && !connected && <ConnectAccount provider="supabase" onConnected={reloadCaps} />}
          </Step>
          <Step n={2} title="Create or link the database" done={db?.status === "active"}>
            {!connected ? null : db ? (
              <div className="flex flex-wrap items-center gap-2"><StatusBadge status={db.status} />
                {["requested", "provisioning"].includes(db.status) && <span className="text-muted">Supabase is creating the database (1–3 minutes)…</span>}
                {db.status === "failed" && <Button size="sm" variant="outline" loading={busy === "v"} onClick={() => act("v", () => api.post(`/databases/${db.id}/verify`), "Connection verified")}><RefreshCw className="size-3.5" />Retry</Button>}
              </div>
            ) : approval ? (
              <div className="space-y-2">
                <Notice tone="warn">Supabase may bill your Supabase account depending on your plan there.</Notice>
                <Button loading={busy === "ap"} onClick={async () => { await act("ap", () => api.post(`/approvals/${approval}/decide`, { decision: "approve" }), "Creating your database…"); setApproval(null); }}>Approve & create</Button>
              </div>
            ) : (
              <form className="space-y-2" onSubmit={async (e) => {
                e.preventDefault();
                const r = await act("c", () => api.post(`/projects/${project.id}/databases`, { environment: "development", mode, organizationId: mode === "create" ? org : undefined, region, projectRef: mode === "existing" ? ref.trim() : undefined }));
                if (r?.approvalId) setApproval(r.approvalId); else if (r) toast("ok", "Database connected");
              }}>
                <Select value={mode} onChange={(e) => setMode(e.target.value as any)} aria-label="Source"><option value="create">Create a new Supabase project</option><option value="existing">Use an existing Supabase project</option></Select>
                {mode === "create" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Select required value={org} onChange={(e) => setOrg(e.target.value)} aria-label="Organization"><option value="">Organization…</option>{(orgs ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
                    <Select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region">{REGIONS.map((r) => <option key={r}>{r}</option>)}</Select>
                  </div>
                ) : <Input required pattern="[a-z0-9]{20}" placeholder="Project reference (20 characters, from the project URL)" value={ref} onChange={(e) => setRef(e.target.value)} />}
                <Button type="submit" loading={busy === "c"}>Continue</Button>
              </form>
            )}
          </Step>
          <Step n={3} title="Create the tables" done={false}>
            {db?.status === "active" ? (
              <div className="space-y-2">
                <p className="text-muted">Your app is now connected. Ask in the chat what to store, e.g. “Save booking requests in the database”. Then apply the tables here:</p>
                <Button size="sm" loading={busy === "m"} onClick={() => act("m", () => api.post(`/databases/${db.id}/migrate`), "Applying tables with access rules")}><Play className="size-3.5" />Apply tables</Button>
                <Link to="/app/databases" className="block text-cyan text-[13px]">Open full database view →</Link>
              </div>
            ) : <p className="text-subtle">Available once the database is active.</p>}
          </Step>
        </ol>
      )}
    </Modal>
  );
}

function DomainModal({ open, onClose, project, initialHost, onPublish }: any) {
  const { data: all, reload } = useApi<any[]>(open ? "/domains" : null);
  const domains = (all ?? []).filter((d) => d.projectId === project.id);
  const [host, setHost] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => { if (open && initialHost) setHost(initialHost); }, [open, initialHost]);
  const act = async (k: string, fn: () => Promise<any>, msg?: string) => { setBusy(k); try { await fn(); if (msg) toast("ok", msg); reload(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } };
  const published = project.status === "published";

  return (
    <Modal open={open} onClose={onClose} title="Connect your domain" wide>
      <ol>
        <Step n={1} title="Publish the site" done={published}>
          {!published && <div className="flex items-center gap-2"><span className="text-muted">The domain points to your live site.</span><Button size="sm" variant="outline" onClick={() => { onClose(); onPublish(); }}><Rocket className="size-3.5" />Publish</Button></div>}
        </Step>
        <Step n={2} title="Enter the domain you own" done={domains.length > 0}>
          {domains.length === 0 && (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act("add", () => api.post("/domains", { hostname: host, projectId: project.id }), "Domain added. Add the DNS records below."); }}>
              <Input required placeholder="www.yourbusiness.co.tz" value={host} onChange={(e) => setHost(e.target.value)} />
              <Button type="submit" loading={busy === "add"}>Add</Button>
            </form>
          )}
          <p className="text-[12px] text-subtle mt-1.5">Kikoa does not sell domains. Buy one from any registrar (for .tz, a tzNIC-accredited registrar).</p>
        </Step>
        <Step n={3} title="Add these records at your domain provider, then verify" done={domains.some((d) => d.status === "connected")}>
          {domains.map((d) => (
            <div key={d.id} className="border border-line rounded-xl p-3 mb-2">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <p className="font-medium">{d.hostname}</p>
                <div className="flex items-center gap-2"><StatusBadge status={d.status} /><span className="text-[12px] text-muted">HTTPS: {d.sslStatus}</span>
                  <Button size="sm" variant="outline" loading={busy === d.id} onClick={() => act(d.id, () => api.post(`/domains/${d.id}/check`))}><RefreshCw className="size-3.5" />Verify</Button></div>
              </div>
              <div className="overflow-x-auto"><table className="w-full text-[12.5px]">
                <thead className="text-subtle text-left"><tr><th className="py-1 pr-3 font-normal">Type</th><th className="pr-3 font-normal">Name</th><th className="pr-3 font-normal">Value</th><th className="font-normal">Status</th></tr></thead>
                <tbody>{d.records.map((r: any) => (
                  <tr key={r.id} className="border-t border-line align-top">
                    <td className="py-1.5 pr-3 font-mono">{r.type}</td><td className="pr-3 font-mono break-all">{r.name}</td>
                    <td className="pr-3 font-mono break-all"><span className="inline-flex items-center gap-1">{r.value}<button aria-label="Copy value" onClick={() => { navigator.clipboard.writeText(r.value); toast("info", "Copied"); }}><Copy className="size-3 text-subtle" /></button></span></td>
                    <td><StatusBadge status={r.status} /></td>
                  </tr>))}</tbody>
              </table></div>
              {d.lastCheck?.hosting && <p className="text-[12px] mt-2 text-muted">{d.lastCheck.hosting.message}</p>}
              {d.status !== "connected" && <p className="text-[12px] text-subtle mt-1">DNS changes can take from a few minutes up to 48 hours. Press Verify again later.</p>}
            </div>
          ))}
          {domains.length > 0 && <Link to="/app/domains" className="text-cyan text-[13px]">Cloudflare and more options →</Link>}
        </Step>
      </ol>
    </Modal>
  );
}

function ProjectSettings({ open, onClose, project, spec, access, onChanged }: any) {
  const nav = useNavigate(); const toast = useToast();
  const [name, setName] = useState(project.name);
  const [repo, setRepo] = useState(project.settings?.github?.repo ?? `kikoa-${project.slug}`);
  const [confirmName, setConfirmName] = useState("");
  const [idea, setIdea] = useState(spec?.brief?.idea ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { setName(project.name); }, [project.name]);
  const act = async (k: string, fn: () => Promise<any>, msg: string) => { setBusy(k); try { await fn(); toast("ok", msg); onChanged(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } };
  return (
    <Modal open={open} onClose={onClose} title="Project settings" wide>
      <div className="space-y-6">
        <section className="space-y-2"><Label>Name</Label>
          <div className="flex gap-2"><Input value={name} onChange={(e) => setName(e.target.value)} disabled={access !== "admin"} /><Button variant="outline" disabled={access !== "admin"} loading={busy === "name"} onClick={() => act("name", () => api.patch(`/projects/${project.id}`, { name }), "Renamed")}>Save</Button></div></section>
        <section className="space-y-2"><Label hint="creates a new plan (1 coin)">Start over from a new description</Label>
          <Textarea rows={3} value={idea} onChange={(e) => setIdea(e.target.value)} />
          <Button variant="outline" disabled={access === "read" || idea.length < 20} loading={busy === "plan"} onClick={() => act("plan", () => api.post(`/projects/${project.id}/plan`, { idea }, { idempotent: true }), "Re-planning started")}>Re-plan</Button></section>
        <section className="space-y-2"><Label hint="Pro package">Push code to GitHub</Label>
          <div className="flex gap-2"><Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repo or repo" /><Button variant="outline" loading={busy === "gh"} onClick={() => act("gh", () => api.post(`/projects/${project.id}/github`, { repo, private: true }), "Pushed to GitHub")}>Push</Button></div>
          {project.settings?.github && <p className="text-[12px] text-subtle">Last push: {project.settings.github.repo} · {ago(project.settings.github.syncedAt)}</p>}</section>
        {access === "admin" && <section className="space-y-2 border-t border-line pt-5"><Label>Delete project</Label>
          <p className="text-[13px] text-muted">Type <strong className="text-white">{project.name}</strong> to confirm.</p>
          <div className="flex gap-2"><Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} /><Button variant="danger" disabled={confirmName !== project.name} loading={busy === "del"}
            onClick={async () => { setBusy("del"); try { await api.del(`/projects/${project.id}`, { confirmName }); nav("/app/projects"); } catch (e) { toast("bad", (e as Error).message); setBusy(null); } }}>Delete</Button></div></section>}
      </div>
    </Modal>
  );
}

