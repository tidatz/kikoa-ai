import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Database, ShieldCheck, RefreshCw, Play, KeyRound } from "lucide-react";
import { Button, Card, Empty, ErrorNote, Input, Label, Modal, Notice, SectionTitle, Select, Spinner, StatusBadge, Tabs, useApi, useToast } from "../../components/ui";
import { api, fmtDate } from "../../lib/api";

const REGIONS = ["eu-central-1", "eu-west-1", "eu-west-2", "us-east-1", "us-west-1", "ap-south-1", "ap-southeast-1"];

export default function Databases() {
  const { data, loading, error, reload } = useApi<any[]>("/databases");
  const { data: caps } = useApi<any>("/capabilities");
  const [create, setCreate] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const connected = caps?.databaseProviders?.[0]?.available;
  const [params] = useSearchParams();
  const scope = params.get("setup") === "development" && /^[a-f0-9-]{36}$/i.test(params.get("project") ?? "")
    ? params.get("project")! : "";
  const scoped = scope ? (data ?? []).filter(db => db.projectId === scope && db.environment === "development") : data;
  return (
    <div className="fade-in">
      <SectionTitle title="Databases" desc="Managed PostgreSQL for your projects through Supabase, with SQL migrations and Row Level Security. A database is shown active only after KIKOA connects to it and runs a live query."
        action={<Button disabled={!connected || (!!scope && !!scoped?.length)} onClick={() => setCreate(true)}><Database className="size-4" />{scope ? "Connect existing database" : "Add database"}</Button>} />
      {caps && !connected && <Notice tone="warn">Connect your Supabase account first: create a personal access token at supabase.com → Account → Access Tokens, then add it in <Link to="/app/settings" className="text-cyan">Settings → Integrations</Link>. Databases are created in your own Supabase organization.</Notice>}
      {scope && <Notice>Development only. Connect a dedicated existing Supabase project, then open its Migrations tab. This guided path will not create a new Supabase project or target production. <Link to={`/app/projects/${scope}`} className="text-cyan underline">Back to workspace</Link></Notice>}
      <ErrorNote error={error} />
      <div className="mt-4 grid gap-3">
        {loading ? <Spinner /> : !scoped?.length ? <Card><Empty icon={<Database className="size-8" />} title="No databases" desc="Projects on the full-stack profile store data in Supabase. Add a development database to start, and a production one before publishing." /></Card> :
          scoped.map((d) => (
            <Card key={d.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div><p className="font-medium">{d.projectName} <span className="text-muted font-normal">· {d.environment}</span></p>
                <p className="text-[12px] text-subtle font-mono">{d.name}{d.region ? ` · ${d.region}` : ""}{d.verifiedAt ? ` · verified ${fmtDate(d.verifiedAt)}` : ""}</p>
                {d.lastError && <p className="text-[12px] text-bad">{d.lastError}</p>}</div>
              <div className="flex items-center gap-2"><StatusBadge status={d.status} /><Button size="sm" variant="outline" onClick={() => setOpen(d.id)}>Open</Button></div>
            </Card>
          ))}
      </div>
      {create && <CreateDb key={scope || "all"} scope={scope} open={create} onClose={() => setCreate(false)} onDone={() => { setCreate(false); reload(); }} />}
      <DbDetail key={open ?? "closed"} id={open} guided={Boolean(scope)} onClose={() => { setOpen(null); reload(); }} />
    </div>
  );
}

function CreateDb({ open, onClose, onDone, scope }: { open: boolean; onClose: () => void; onDone: () => void; scope: string }) {
  const { data: projects } = useApi<any[]>(open ? "/projects" : null);
  const { data: orgs, error: orgErr } = useApi<any[]>(open && !scope ? "/supabase/organizations" : null);
  const [f, setF] = useState({ projectId: scope, environment: "development", mode: scope ? "existing" : "create", organizationId: "", region: "eu-central-1", projectRef: "" });
  const [busy, setBusy] = useState(false); const [approval, setApproval] = useState<string | null>(null);
  const toast = useToast();
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  return (
    <Modal open={open} onClose={onClose} title="Add a database">
      {approval ? (
        <div className="space-y-3">
          <Notice tone="warn">Creating a Supabase project may be billed by Supabase depending on your Supabase plan. Approve to continue.</Notice>
          <div className="flex gap-2">
            <Button loading={busy} onClick={async () => { setBusy(true); try { await api.post(`/approvals/${approval}/decide`, { decision: "approve" }); toast("ok", "Provisioning started. This usually takes 1–3 minutes."); setApproval(null); onDone(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(false); } }}>Approve & create</Button>
            <Button variant="ghost" onClick={async () => { await api.post(`/approvals/${approval}/decide`, { decision: "reject" }).catch(() => {}); setApproval(null); onDone(); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try {
            const r = await api.post(`/projects/${f.projectId}/databases`, { environment: f.environment, mode: f.mode, organizationId: f.organizationId || undefined, region: f.region, projectRef: f.mode === "existing" ? f.projectRef : undefined });
            if (r.approvalId) setApproval(r.approvalId); else { toast("ok", "Database connected and verified."); onDone(); }
          } catch (err) { toast("bad", (err as Error).message); } finally { setBusy(false); }
        }}>
          <ErrorNote error={orgErr} />
          {scope ? <p className="text-muted">Project: {projects?.find(p => p.id === scope)?.name ?? "Selected workspace"} · Development only</p> : <><label className="block"><Label>Project</Label><Select required value={f.projectId} onChange={(e) => set("projectId", e.target.value)}><option value="">Select</option>{(projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></label>
          <label className="block"><Label>Environment</Label><Select value={f.environment} onChange={(e) => set("environment", e.target.value)}><option value="development">Development</option><option value="production">Production</option></Select></label>
          <label className="block"><Label>Source</Label><Select value={f.mode} onChange={(e) => set("mode", e.target.value)}><option value="create">Create a new Supabase project</option><option value="existing">Connect an existing Supabase project</option></Select></label></>}
          {f.mode === "create" ? (<>
            <label className="block"><Label>Supabase organization</Label><Select required value={f.organizationId} onChange={(e) => set("organizationId", e.target.value)}><option value="">Select</option>{(orgs ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></label>
            <label className="block"><Label>Region</Label><Select value={f.region} onChange={(e) => set("region", e.target.value)}>{REGIONS.map((r) => <option key={r}>{r}</option>)}</Select></label>
          </>) : <label className="block"><Label hint="20 characters, from the project URL">Project reference</Label><Input required pattern="[a-z0-9]{20}" value={f.projectRef} onChange={(e) => set("projectRef", e.target.value)} /></label>}
          <Button type="submit" loading={busy} className="w-full">Continue</Button>
        </form>
      )}
    </Modal>
  );
}

function DbDetail({ id, onClose, guided }: { id: string | null; onClose: () => void; guided?: boolean }) {
  const { data, loading, error, reload } = useApi<any>(id ? `/databases/${id}` : null);
  const [tab, setTab] = useState<"tables" | "migrations" | "connection" | "health">(guided ? "migrations" : "tables");
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const act = async (k: string, fn: () => Promise<any>, msg: string) => { setBusy(k); try { await fn(); toast("ok", msg); reload(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } };
  const db = data?.database;
  return (
    <Modal open={!!id} onClose={onClose} title={db ? `${db.name} · ${db.environment}` : "Database"} wide>
      {loading && !data ? <Spinner /> : error ? <Notice tone="bad">{error}</Notice> : db && (
        <div className="space-y-4 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={db.status} />
            <Button size="sm" variant="outline" loading={busy === "v"} onClick={() => act("v", () => api.post(`/databases/${db.id}/verify`), "Connection verified")}><RefreshCw className="size-3.5" />Verify connection</Button>
            <Button size="sm" disabled={db.status !== "active"} loading={busy === "m"} onClick={() => act("m", () => api.post(`/databases/${db.id}/migrate`), "Applying migrations from supabase/migrations/")}><Play className="size-3.5" />Apply migrations</Button>
            {data.migrations.some((m: any) => m.destructive && m.status === "pending") && <Button size="sm" variant="danger" loading={busy === "d"} onClick={async () => {
              setBusy("d"); try { const r = await api.post(`/databases/${db.id}/destructive-approval`); if (confirm("These migrations can permanently delete data. Approve?")) { await api.post(`/approvals/${r.approvalId}/decide`, { decision: "approve" }); toast("ok", "Approved — applying"); } reload(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } }}>Review destructive migration</Button>}
          </div>
          {db.lastError && <Notice tone="bad">{db.lastError}</Notice>}
          {data.error && <Notice tone="bad">{data.error}</Notice>}
          <PaymentBackend key={db.id} database={db} />
          <Tabs value={tab} onChange={setTab} tabs={[{ id: "tables", label: "Tables & policies" }, { id: "migrations", label: "Migrations" }, { id: "connection", label: "Connection" }, { id: "health", label: "Health & backups" }]} />
          {tab === "tables" && (!data.schema ? <p className="text-muted">{db.status === "active" ? "No schema information." : "Available once the database is active."}</p> : (
            <div className="space-y-3">
              {data.schema.tables.length === 0 && <p className="text-muted">No tables yet. Apply the project's migrations.</p>}
              {data.schema.tables.map((t: any) => (
                <div key={t.name} className="border border-line rounded-lg p-3">
                  <p className="font-mono font-medium flex items-center gap-2">{t.name} {t.rls ? <span className="text-ok text-[12px] flex items-center gap-1"><ShieldCheck className="size-3.5" />RLS on</span> : <span className="text-bad text-[12px]">RLS off</span>}</p>
                  <p className="text-muted font-mono mt-1">{t.columns.map((c: any) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(" · ")}</p>
                  <p className="text-subtle mt-1">Policies: {t.policies.length ? t.policies.join(", ") : "none"}</p>
                </div>
              ))}
              {data.schema.relationships.length > 0 && <div><p className="text-subtle uppercase text-[11px] tracking-wider mb-1">Relationships</p>{data.schema.relationships.map((r: any, i: number) => <p key={i} className="font-mono">{r.table} → {r.references} <span className="text-subtle">{r.definition}</span></p>)}</div>}
              {data.schema.indexes.length > 0 && <div><p className="text-subtle uppercase text-[11px] tracking-wider mb-1">Indexes</p>{data.schema.indexes.map((x: any) => <p key={x.name} className="font-mono text-muted break-all">{x.definition}</p>)}</div>}
            </div>
          ))}
          {tab === "migrations" && (data.migrations.length === 0 ? <p className="text-muted">No migrations applied yet. KIKOA applies the SQL files in the project's supabase/migrations/ folder in order; destructive statements need your approval.</p> :
            <ul className="space-y-1.5">{data.migrations.map((m: any) => <li key={m.id} className="flex justify-between gap-2"><span className="font-mono">{m.name}{m.destructive && <span className="text-warn"> · destructive</span>}{m.error && <span className="text-bad block">{m.error}</span>}</span><span className="flex items-center gap-2"><span className="text-subtle">{fmtDate(m.appliedAt ?? m.createdAt)}</span><StatusBadge status={m.status} /></span></li>)}</ul>)}
          {tab === "connection" && (!data.connection ? <p className="text-muted">Available once verified.</p> : (
            <div className="space-y-2 font-mono break-all">
              <p><span className="text-subtle">REST API </span>{data.connection.restUrl}</p>
              <p><span className="text-subtle">Auth API </span>{data.connection.authUrl}</p>
              <p><span className="text-subtle">Anon (public) key </span>{data.connection.anonKey}</p>
              <p className="font-sans text-muted flex gap-1.5"><KeyRound className="size-4 shrink-0" />{data.connection.note} The anon key is public by design; data access is enforced by Row Level Security.</p>
            </div>
          ))}
          {tab === "health" && (
            <div className="space-y-3">
              {Array.isArray(data.health) ? data.health.map((h: any) => <p key={h.name}>{h.name}: <StatusBadge status={h.healthy ? "active" : "failed"} /></p>) : <p className="text-muted">Health data unavailable.</p>}
              <div><p className="text-subtle uppercase text-[11px] tracking-wider mb-1">Backups</p>
                {data.backups?.error ? <p className="text-muted">{data.backups.error}</p> : data.backups?.backups?.length ? data.backups.backups.map((b: any, i: number) => <p key={i}>{fmtDate(b.inserted_at)} · {b.status}</p>) : <p className="text-muted">Supabase manages daily backups on paid Supabase plans. Free Supabase projects do not include downloadable backups.</p>}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function PaymentBackend({ database }: { database: any }) {
  const { data, error, reload } = useApi<any>(`/projects/${database.projectId}`);
  const [versionId, setVersionId] = useState("");
  const [busy, setBusy] = useState<"deploy" | "verify" | null>(null);
  const [result, setResult] = useState<{ ready: boolean; deployed?: boolean; error?: string | null; checkedAt?: string | null } | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<{ id: string; status: string; stage?: string; error?: string | null } | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [jobRestored, setJobRestored] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (jobId || jobRestored || !data) return;
    setJobRestored(true);
    const latest = data.jobs?.find((item: any) => item.kind === "template_runtime_deploy" && item.input?.databaseId === database.id);
    if (latest) { setJobId(latest.id); setJob(latest); setVersionId(latest.input.versionId); }
  }, [data, database.id, jobId, jobRestored]);
  useEffect(() => {
    if (!jobId) return;
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const current = await api.get<any>(`/jobs/${jobId}`);
        if (stopped) return;
        setJob(current); setJobError(null);
        if (current.status === "succeeded") { setResult(current.output); reload(); return; }
        if (["failed", "cancelled"].includes(current.status)) return;
      } catch (failure) { if (stopped) return; setJobError((failure as Error).message); }
      timer = setTimeout(poll, 2000);
    };
    poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [jobId, reload]);
  const isPayline = data?.project?.settings?.starter?.id === "payline"
    || data?.spec?.brief?.entryTemplate === "payline"
    || data?.files?.some((file: any) => file.path === "supabase/migrations/0001_payline.sql");
  if (!isPayline) return null;
  const version = data.versions?.find((item: any) => item.id === versionId);
  const confirmation = `Deploy payment backend to ${database.environment}`;
  const enabled = data.access === "admin" && database.status === "active" && database.verifiedAt && version;
  const jobActive = !!job && ["queued", "running"].includes(job.status);
  const run = async (action: "deploy" | "verify") => {
    if (!enabled || jobActive) return;
    if (action === "deploy" && !window.confirm(`${confirmation}\n\nSupabase project: ${database.externalRef}\nCheckpoint #${version.number}: ${version.label}\n\nThis replaces the Payline function in this existing Supabase project. Its exact migrations must already be applied. Continue?`)) return;
    setBusy(action); setResult(null);
    try {
      const response = await api.post(`/databases/${database.id}/template-runtime/${action}`, {
        versionId, environment: database.environment,
        ...(action === "deploy" ? { confirm: true, confirmation } : {}),
      });
      if (action === "deploy") {
        setJobError(null); setJob({ id: response.jobId, status: "queued" }); setJobId(response.jobId);
      } else setResult(response);
    } catch (failure) { toast("bad", (failure as Error).message); }
    finally { setBusy(null); }
  };
  return <section className="border border-line rounded-lg p-4 space-y-3" aria-label="Payline payment backend">
    <div><h3 className="font-medium">Payline payment backend</h3>
      <p className="text-muted mt-1">Target: {database.name} · <strong>{database.environment}</strong> · <span className="font-mono">{database.externalRef}</span></p></div>
    <p className="text-muted">Apply the selected checkpoint's migrations to this dedicated database first. In this Supabase project's Secrets, set your own <code>SNIPPE_API_KEY</code> and <code>SNIPPE_WEBHOOK_SECRET</code>. Configure Snippe's signed webhook to <code className="break-all">https://{database.externalRef}.supabase.co/functions/v1/payline/webhook</code>.</p>
    <p className="text-muted">Deploying uploads the selected checkpoint's function to this existing project. Verification checks its exact deployed version, database access and required secret configuration; it does not validate your Snippe account or make a payment. Website publishing requires its own approval.</p>
    <ErrorNote error={error} />
    <ErrorNote error={jobError} />
    <label className="block"><Label>Checkpoint to deploy or verify</Label>
      <Select value={versionId} disabled={!!busy || jobActive} onChange={event => { setVersionId(event.target.value); setResult(null); setJob(null); setJobId(null); }}>
        <option value="">Choose a checkpoint</option>
        {(data.versions ?? []).map((item: any) => <option key={item.id} value={item.id}>#{item.number} · {item.label}</option>)}
      </Select></label>
    {data.access !== "admin" && <p className="text-muted">A project administrator must deploy and verify the payment backend.</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant={database.environment === "production" ? "danger" : "outline"} disabled={!enabled || !!busy || jobActive} loading={busy === "deploy"} onClick={() => run("deploy")}>{confirmation}</Button>
      <Button size="sm" variant="outline" disabled={!enabled || !!busy || jobActive} loading={busy === "verify"} onClick={() => run("verify")}>Verify payment backend</Button>
    </div>
    {jobActive && <Notice>{job?.status === "queued" ? "Payment backend deployment is queued." : "Payment backend deployment is running."} Progress is saved in a background job; you can reopen this database to check it.</Notice>}
    {job && ["failed", "cancelled"].includes(job.status) && <Notice tone="bad">{job.error ?? "Payment backend deployment did not complete. Review the target and queue it again."}</Notice>}
    {result && <Notice tone={result.ready ? "ok" : "warn"}>{result.ready
      ? `Payment backend configuration verified${result.checkedAt ? ` at ${fmtDate(result.checkedAt)}` : ""}. No charge was made.`
      : `${result.deployed ? "Function uploaded. " : ""}${result.error ?? "Payment backend is not ready. Configure it and verify again before publishing."}`}</Notice>}
  </section>;
}
