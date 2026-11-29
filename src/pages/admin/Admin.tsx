import { useEffect, useState } from "react";
import { Button, Card, ErrorNote, Input, Label, Modal, Notice, SectionTitle, Select, Spinner, Stat, StatusBadge, Tabs, Textarea, useApi, useToast } from "../../components/ui";
import { api, fmtDate, tzs, ago } from "../../lib/api";
import { useAuth } from "../../lib/auth";

type T = "overview" | "users" | "plans" | "payments" | "ai" | "integrations" | "projects" | "health" | "audit";

export default function Admin() {
  const [tab, setTab] = useState<T>("overview");
  const { me } = useAuth();
  const sa = me?.user.role === "super_admin";
  return (
    <div className="fade-in">
      <SectionTitle title="Admin Control Center" desc={sa ? "Super Admin · every action here is authorised server-side and written to the audit log." : "Admin · some settings require Super Admin."} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: "overview", label: "Overview" }, { id: "users", label: "Users" }, { id: "plans", label: "Plans" }, { id: "payments", label: "Finance" },
        { id: "ai", label: "AI configuration" }, { id: "integrations", label: "Integrations" }, { id: "projects", label: "Projects & runs" }, { id: "health", label: "System health" }, { id: "audit", label: "Audit log" },
      ]} />
      <div className="mt-5">
        {tab === "overview" && <Overview />}{tab === "users" && <Users sa={sa} />}{tab === "plans" && <Plans sa={sa} />}{tab === "payments" && <Finance />}
        {tab === "ai" && <AiConfig sa={sa} />}{tab === "integrations" && <PlatformIntegrations sa={sa} />}{tab === "projects" && <ProjectsRuns />}
        {tab === "health" && <Health />}{tab === "audit" && <Audit />}
      </div>
    </div>
  );
}

function Overview() {
  const { data, error } = useApi<any>("/admin/overview");
  if (!data) return error ? <ErrorNote error={error} /> : <Spinner />;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Users" value={data.users.total} sub={`${data.users.new30} new in 30 days · ${data.users.suspended} suspended`} />
        <Stat label="Revenue (all time)" value={tzs(data.revenue.total)} sub={`${tzs(data.revenue.month)} this month`} />
        <Stat label="Payments needing attention" value={data.revenue.pending + data.revenue.unapplied} sub={`${data.revenue.pending} pending · ${data.revenue.failed} failed · ${data.revenue.unapplied} unapplied`} />
        <Stat label="AI calls · 7 days" value={data.ai.calls} sub={`${data.ai.failed} failed · est. cost this month $${(Number(data.costMicroUsd) / 1e6).toFixed(2)}`} />
      </div>
      <div className="grid lg:grid-cols-2 gap-3">
        <Card className="p-4"><p className="font-medium mb-2">Subscriptions</p>{data.subscriptions.map((s: any) => <p key={s.plan_id + s.status} className="text-sm flex justify-between"><span>{s.plan_id} · {s.status}</span><span>{s.n}</span></p>)}</Card>
        <Card className="p-4"><p className="font-medium mb-2">Jobs · 7 days</p>{data.jobs.length === 0 ? <p className="text-sm text-muted">None.</p> : data.jobs.map((j: any) => <p key={j.kind + j.status} className="text-sm flex justify-between"><span>{j.kind} · {j.status}</span><span>{j.n}</span></p>)}</Card>
      </div>
    </div>
  );
}

function Users({ sa }: { sa: boolean }) {
  const [q, setQ] = useState(""); const [query, setQuery] = useState("");
  const { data, reload } = useApi<any[]>(`/admin/users?q=${encodeURIComponent(query)}`, [query]);
  const [sel, setSel] = useState<string | null>(null);
  return (
    <div>
      <form className="flex gap-2 max-w-md mb-3" onSubmit={(e) => { e.preventDefault(); setQuery(q); }}><Input placeholder="Search email or name" value={q} onChange={(e) => setQ(e.target.value)} /><Button type="submit" variant="outline">Search</Button></form>
      <Card className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">User</th><th className="font-normal">Role</th><th className="font-normal">Package</th><th className="font-normal">Coins</th><th className="font-normal">Status</th><th className="font-normal pr-3">Joined</th></tr></thead>
        <tbody>{(data ?? []).map((u) => (
          <tr key={u.id} className="border-t border-line cursor-pointer hover:bg-navy-800/40" onClick={() => setSel(u.id)}>
            <td className="p-3">{u.fullName ?? "—"}<p className="text-[12px] text-subtle">{u.email}</p></td><td>{u.role}</td><td>{u.planId} <span className="text-subtle">{u.subStatus}</span></td><td>{u.balance}</td><td><StatusBadge status={u.status} /></td><td className="pr-3 text-muted">{ago(u.createdAt)}</td></tr>))}</tbody></table></Card>
      <UserDetail id={sel} sa={sa} onClose={() => { setSel(null); reload(); }} />
    </div>
  );
}

function UserDetail({ id, sa, onClose }: { id: string | null; sa: boolean; onClose: () => void }) {
  const { data, reload } = useApi<any>(id ? `/admin/users/${id}` : null);
  const [amount, setAmount] = useState(""); const [reason, setReason] = useState("");
  const toast = useToast();
  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); toast("ok", msg); reload(); } catch (e) { toast("bad", (e as Error).message); } };
  const p = data?.profile;
  return (
    <Modal open={!!id} onClose={onClose} title={p?.email ?? "User"} wide>
      {!data ? <Spinner /> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap gap-2 items-center">
            <StatusBadge status={p.status} /><span>{p.role}</span><span className="text-muted">· {data.subscription?.planId} {data.subscription?.status} · ends {fmtDate(data.subscription?.currentPeriodEnd)}</span><span className="text-muted">· balance {data.account?.balance}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {p.status === "active" ? <Button size="sm" variant="danger" onClick={() => { const r = prompt("Reason for suspension"); if (r) act(() => api.post(`/admin/users/${p.id}/status`, { status: "suspended", reason: r }), "Suspended"); }}>Suspend</Button>
              : <Button size="sm" onClick={() => act(() => api.post(`/admin/users/${p.id}/status`, { status: "active" }), "Restored")}>Restore</Button>}
            {sa && <Select className="w-44 h-8" value={p.role} onChange={(e) => confirm(`Change role to ${e.target.value}?`) && act(() => api.post(`/admin/users/${p.id}/role`, { role: e.target.value }), "Role changed")}><option value="user">User</option><option value="admin">Admin</option><option value="super_admin">Super Admin</option></Select>}
          </div>
          {sa && <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); act(() => api.post(`/admin/users/${p.id}/coins`, { amount: Number(amount), reason, idempotencyKey: crypto.randomUUID() }), "Ledger adjusted"); setAmount(""); setReason(""); }}>
            <Input className="w-28 h-8" type="number" placeholder="± coins" value={amount} onChange={(e) => setAmount(e.target.value)} required /><Input className="flex-1 h-8" placeholder="Reason (logged)" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} /><Button size="sm" type="submit">Adjust coins</Button></form>}
          <div><p className="font-medium mb-1">Coin ledger</p><div className="max-h-48 overflow-y-auto text-[13px]">{data.ledger.map((x: any) => <p key={x.id} className="flex justify-between gap-2 py-0.5"><span className="text-muted">{fmtDate(x.createdAt)} · {x.type} · {x.reason}</span><span className="font-mono">{x.amount > 0 ? "+" : ""}{x.amount} → {x.balanceAfter}</span></p>)}</div></div>
          <div><p className="font-medium mb-1">AI usage</p><div className="max-h-40 overflow-y-auto text-[13px]">{data.usage.length === 0 ? <p className="text-muted">None</p> : data.usage.map((x: any) => <p key={x.id} className="py-0.5 text-muted">{fmtDate(x.createdAt)} · {x.routeKey} · {x.model} · {x.inputTokens}/{x.outputTokens} tokens</p>)}</div></div>
          <div><p className="font-medium mb-1">Payments</p>{data.payments.map((x: any) => <p key={x.id} className="text-[13px] py-0.5">{fmtDate(x.createdAt)} · {x.planId} · {tzs(x.amount)} · <StatusBadge status={x.status} /></p>)}</div>
          <div><p className="font-medium mb-1">Projects</p>{data.projects.map((x: any) => <p key={x.id} className="text-[13px]">{x.name} · <StatusBadge status={x.status} /></p>)}</div>
        </div>
      )}
    </Modal>
  );
}

const FEATURES = ["ai_builder", "preview", "kikoa_hosting", "database", "testing", "deployments", "custom_domains", "advanced_integrations", "github_sync", "sandbox", "teams", "priority"];
function Plans({ sa }: { sa: boolean }) {
  const { data, reload } = useApi<any[]>("/admin/plans");
  const [edit, setEdit] = useState<any>(null);
  const toast = useToast();
  const numOrNull = (v: any) => (v === "" || v == null ? null : Number(v));
  return (
    <div>
      <Notice tone="warn">Paid packages cannot be purchased until their monthly AI Coin allowance and daily ceiling are set. Unlimited's daily ceiling is capped at Starter's (enforced on save and at runtime).</Notice>
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3 mt-3">
        {(data ?? []).map((p) => (
          <Card key={p.id} className="p-4 text-sm">
            <div className="flex justify-between"><p className="font-semibold">{p.name} <span className="text-subtle font-mono text-[12px]">{p.id}</span></p>{!p.isActive && <StatusBadge status="disconnected" />}</div>
            <p className="mt-1">{tzs(p.priceTzs)} / month</p>
            <p className="text-muted mt-2">Monthly coins: {p.monthlyCredits ?? "not set"} · Daily ceiling: {p.dailyCap ?? "not set"} · Initial: {p.initialCredits}</p>
            <p className="text-muted">Projects {p.maxProjects ?? "∞"} · Runs {p.maxConcurrentRuns} · Sandbox {p.maxSandboxMinutes} min · Storage {p.maxStorageMb} MB · Team {p.maxTeamMembers} · {p.renewalBehavior} · grace {p.graceDays}d</p>
            {sa && <Button size="sm" variant="outline" className="mt-3" onClick={() => setEdit({ ...p })}>Edit</Button>}
          </Card>
        ))}
        {sa && <Card className="p-4 grid place-items-center"><Button variant="ghost" onClick={() => setEdit({ id: "", name: "", priceTzs: 0, initialCredits: 0, monthlyCredits: null, dailyCap: null, maxProjects: 10, maxConcurrentRuns: 1, maxSandboxMinutes: 0, maxStorageMb: 100, maxTeamMembers: 1, features: ["ai_builder", "preview", "kikoa_hosting"], renewalBehavior: "rollover", graceDays: 3, isActive: false, sort: 9, isNew: true })}>+ Create plan</Button></Card>}
      </div>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.isNew ? "Create plan" : `Edit ${edit?.name}`} wide>
        {edit && (
          <form className="grid sm:grid-cols-2 gap-3 text-sm" onSubmit={async (e) => {
            e.preventDefault();
            const { id, isNew, updatedAt, ...rest } = edit;
            try {
              await api.put(`/admin/plans/${id}`, { ...rest, priceTzs: Number(rest.priceTzs), initialCredits: Number(rest.initialCredits), monthlyCredits: numOrNull(rest.monthlyCredits), dailyCap: numOrNull(rest.dailyCap), maxProjects: numOrNull(rest.maxProjects),
                maxConcurrentRuns: Number(rest.maxConcurrentRuns), maxSandboxMinutes: Number(rest.maxSandboxMinutes), maxStorageMb: Number(rest.maxStorageMb), maxTeamMembers: Number(rest.maxTeamMembers), graceDays: Number(rest.graceDays), sort: Number(rest.sort) });
              toast("ok", "Plan saved"); setEdit(null); reload();
            } catch (err) { toast("bad", (err as Error).message); }
          }}>
            {edit.isNew && <label><Label>Plan id</Label><Input required pattern="[a-z0-9_-]{2,30}" value={edit.id} onChange={(e) => setEdit({ ...edit, id: e.target.value })} /></label>}
            {([["name", "Name", "text"], ["priceTzs", "Price (TZS / month)", "number"], ["initialCredits", "One-time initial coins", "number"], ["monthlyCredits", "Monthly AI Coins", "number"], ["dailyCap", "Daily ceiling (coins)", "number"], ["maxProjects", "Max projects (blank = unlimited)", "number"],
              ["maxConcurrentRuns", "Max concurrent runs", "number"], ["maxSandboxMinutes", "Sandbox minutes per run", "number"], ["maxStorageMb", "Storage (MB)", "number"], ["maxTeamMembers", "Team members", "number"], ["graceDays", "Grace period (days)", "number"], ["sort", "Sort order", "number"]] as const).map(([k, l, t]) => (
              <label key={k}><Label>{l}</Label><Input type={t} value={edit[k] ?? ""} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></label>
            ))}
            <label><Label>Renewal behaviour</Label><Select value={edit.renewalBehavior} onChange={(e) => setEdit({ ...edit, renewalBehavior: e.target.value })}><option value="rollover">Unused coins roll over</option><option value="reset">Unused coins expire at renewal</option></Select></label>
            <label className="flex items-center gap-2 mt-6"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} className="accent-blue" />Enabled (visible & purchasable)</label>
            <div className="sm:col-span-2"><Label>Features</Label><div className="flex flex-wrap gap-2">{FEATURES.map((f) => (
              <label key={f} className="flex items-center gap-1.5 rounded border border-line px-2 py-1"><input type="checkbox" className="accent-blue" checked={edit.features.includes(f)} onChange={(e) => setEdit({ ...edit, features: e.target.checked ? [...edit.features, f] : edit.features.filter((x: string) => x !== f) })} />{f}</label>))}</div></div>
            <p className="sm:col-span-2 text-[12px] text-subtle">Upgrades start a new monthly period immediately after a verified payment; downgrades and cancellations apply at period end. Expired subscriptions fall back to Free limits without deleting data.</p>
            <Button type="submit" className="sm:col-span-2">Save plan</Button>
          </form>
        )}
      </Modal>
    </div>
  );
}

function Finance() {
  const [status, setStatus] = useState("");
  const { data, reload } = useApi<any>(`/admin/payments${status ? `?status=${status}` : ""}`, [status]);
  const toast = useToast();
  return (
    <div className="space-y-4">
      <Select className="w-48" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All payments</option>{["completed", "pending", "failed", "expired", "voided", "created"].map((s) => <option key={s}>{s}</option>)}</Select>
      <Card className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">When</th><th className="font-normal">User</th><th className="font-normal">Plan</th><th className="font-normal">Amount</th><th className="font-normal">Status</th><th className="font-normal">Applied</th><th className="font-normal">Reconciled</th><th className="pr-3"></th></tr></thead>
        <tbody>{(data?.payments ?? []).map((p: any) => (
          <tr key={p.id} className="border-t border-line"><td className="p-3 text-muted whitespace-nowrap">{fmtDate(p.createdAt)}</td><td>{p.email}</td><td>{p.planId} · {p.method}</td><td>{tzs(p.amount)}</td><td><StatusBadge status={p.status} />{p.failureReason && <p className="text-[12px] text-bad">{p.failureReason}</p>}</td>
            <td className="text-muted">{p.appliedAt ? fmtDate(p.appliedAt) : "—"}</td><td className="text-muted">{p.reconciledAt ? ago(p.reconciledAt) : "—"}</td>
            <td className="pr-3">{p.providerReference && <Button size="sm" variant="ghost" onClick={async () => { try { await api.post(`/admin/payments/${p.id}/reconcile`); reload(); toast("ok", "Reconciled with Snippe"); } catch (e) { toast("bad", (e as Error).message); } }}>Reconcile</Button>}</td></tr>))}</tbody></table></Card>
      <Card className="p-4"><p className="font-medium mb-2">AI Coin refunds</p>{(data?.coinRefunds ?? []).length === 0 ? <p className="text-sm text-muted">None.</p> : data.coinRefunds.map((r: any) => <p key={r.id} className="text-[13px] text-muted">{fmtDate(r.createdAt)} · +{r.amount} · {r.reason}</p>)}</Card>
    </div>
  );
}

function AiConfig({ sa }: { sa: boolean }) {
  const { data, reload } = useApi<any>("/admin/ai");
  const [json, setJson] = useState("");
  const [test, setTest] = useState<Record<string, any>>({});
  const toast = useToast();
  useEffect(() => { if (data) setJson(JSON.stringify({ routing: data.routing, limits: data.limits, pricing: data.pricing, costs: data.costs }, null, 2)); }, [data]);
  if (!data) return <Spinner />;
  return (
    <div className="space-y-4">
      <Card className="p-4 overflow-x-auto"><p className="font-medium mb-2">Model routing</p>
        <table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="py-1 font-normal">Route</th><th className="font-normal">Provider</th><th className="font-normal">Model</th><th className="font-normal">Max output</th><th></th></tr></thead>
          <tbody>{Object.entries(data.routing).map(([k, r]: any) => (
            <tr key={k} className="border-t border-line"><td className="py-2">{k}</td><td>{r.provider}</td><td className="font-mono">{r.model}</td><td>{r.maxOutputTokens}</td>
              <td className="text-right">{sa && <Button size="sm" variant="ghost" onClick={async () => { setTest({ ...test, [k]: "…" }); const r2 = await api.post("/admin/ai/test", { route: k }).catch((e) => ({ ok: false, error: e.message })); setTest((t) => ({ ...t, [k]: r2 })); }}>Test</Button>}
                {test[k] && test[k] !== "…" && <span className={test[k].ok ? "text-ok text-[12px]" : "text-bad text-[12px]"}>{test[k].ok ? `OK ${test[k].ms}ms` : test[k].error}</span>}</td></tr>))}</tbody></table></Card>
      {sa && <Card className="p-4"><p className="font-medium mb-1">Edit routing, token budgets, execution limits, retries and task pricing</p>
        <p className="text-[12px] text-muted mb-2">Providers: anthropic, openai, gemini (via Netlify AI Gateway — no keys needed) or openrouter (requires an OpenRouter key under Integrations). Validated on save.</p>
        <Textarea rows={22} className="font-mono text-[12px]" value={json} onChange={(e) => setJson(e.target.value)} />
        <Button className="mt-2" onClick={async () => { try { await api.put("/admin/ai", JSON.parse(json)); toast("ok", "AI configuration saved"); reload(); } catch (e) { toast("bad", (e as Error).message); } }}>Save configuration</Button></Card>}
      <Card className="p-4 overflow-x-auto"><p className="font-medium mb-2">Usage by model · 7 days</p>{data.stats.length === 0 ? <p className="text-sm text-muted">No calls.</p> :
        <table className="w-full text-[13px]"><tbody>{data.stats.map((s: any, i: number) => <tr key={i} className="border-t border-line"><td className="py-1.5">{s.route_key}</td><td className="font-mono">{s.model}</td><td>{s.calls} calls</td><td className="text-bad">{s.failed} failed</td><td>{s.cache_hits} cached</td><td>{s.avg_ms} ms avg</td><td>{Number(s.input).toLocaleString()} in / {Number(s.output).toLocaleString()} out</td></tr>)}</tbody></table>}</Card>
      <Card className="p-4"><p className="font-medium mb-2">Recent AI failures</p>{data.failures.length === 0 ? <p className="text-sm text-muted">None.</p> : data.failures.map((f: any) => <p key={f.id} className="text-[13px] py-0.5"><span className="text-muted">{fmtDate(f.createdAt)} · {f.routeKey} · {f.model}</span> <span className="text-bad">{f.error}</span></p>)}</Card>
    </div>
  );
}

const PLATFORM = [
  { id: "snippe", name: "Snippe payments", fields: [["apiKey", "API key (snp_…) with collection scopes"], ["webhookSecret", "Webhook signing key (whsec_…)"]], help: "Snippe Dashboard → Settings → API Keys / Webhook Secret. Or set SNIPPE_API_KEY and SNIPPE_WEBHOOK_SECRET as environment variables." },
  { id: "vercel_sandbox", name: "Vercel Sandbox (code execution)", fields: [["token", "Vercel access token"], ["teamId", "Team ID"], ["projectId", "Project ID"]], help: "Isolated microVMs for npm install, type-check, tests, builds and dev-server previews." },
  { id: "netlify_platform", name: "Netlify platform token", fields: [["token", "Netlify personal access token"]], help: "Lets KIKOA attach verified customer domains to its own Netlify site for KIKOA Hosting." },
  { id: "openrouter", name: "OpenRouter", fields: [["apiKey", "OpenRouter API key"]], help: "Optional. Only needed if a route in AI configuration uses provider \"openrouter\"." },
];

function PlatformIntegrations({ sa }: { sa: boolean }) {
  const { data, reload } = useApi<any>("/admin/integrations");
  const [open, setOpen] = useState<any>(null); const [vals, setVals] = useState<Record<string, string>>({});
  const [hosting, setHosting] = useState({ netlifySiteId: "", appHosts: "" });
  const toast = useToast();
  useEffect(() => { if (data) setHosting({ netlifySiteId: data.hosting.siteId ?? "", appHosts: (data.hosting.appHosts ?? []).join(",") }); }, [data]);
  if (!data) return <Spinner />;
  return (
    <div className="space-y-3">
      <Notice>Secrets are encrypted at rest and never returned to this page. Status only.</Notice>
      {PLATFORM.map((p) => {
        const row = data.platform.find((r: any) => r.provider === p.id);
        const envOk = p.id === "snippe" ? data.env.snippeApiKey && data.env.snippeWebhookSecret : p.id === "vercel_sandbox" ? data.env.vercelSandbox : false;
        return (
          <Card key={p.id} className="p-4 flex flex-wrap justify-between gap-3 items-center">
            <div><p className="font-medium">{p.name} {row || envOk ? <StatusBadge status="connected" /> : <StatusBadge status="required" />}</p><p className="text-[13px] text-muted">{p.help}</p>
              {row && <p className="text-[12px] text-subtle">Saved {fmtDate(row.lastVerifiedAt)}</p>}{envOk && <p className="text-[12px] text-subtle">Configured via environment variables</p>}</div>
            {sa && <Button size="sm" variant="outline" onClick={() => { setVals({}); setOpen(p); }}>{row ? "Replace" : "Configure"}</Button>}
          </Card>
        );
      })}
      <Card className="p-4 text-sm"><p className="font-medium">Webhook endpoint for Snippe</p><p className="font-mono text-cyan break-all">{location.origin}/api/webhooks/snippe</p><p className="text-[12px] text-muted">Sent automatically with each payment. Signatures (HMAC-SHA256), timestamps (5-minute window) and duplicate event IDs are verified.</p></Card>
      <Card className="p-4 text-sm"><p className="font-medium mb-1">User-connected providers</p>{data.userIntegrationCounts.length === 0 ? <p className="text-muted">No users have connected providers yet.</p> : data.userIntegrationCounts.map((u: any) => <p key={u.provider}>{u.provider}: {u.n} connected{u.invalid ? ` · ${u.invalid} invalid` : ""}</p>)}
        <p className="text-[12px] text-muted mt-2">Email is delivered by Netlify Identity (confirmation, password reset). Database (Supabase), DNS (Cloudflare), deployments (Netlify, Vercel) and GitHub use each customer's own least-privilege tokens.</p></Card>
      {sa && <Card className="p-4 space-y-2 text-sm"><p className="font-medium">KIKOA Hosting</p>
        <label className="block"><Label>KIKOA's Netlify site ID</Label><Input value={hosting.netlifySiteId} onChange={(e) => setHosting({ ...hosting, netlifySiteId: e.target.value })} /></label>
        <label className="block"><Label hint="comma separated; used as the CNAME target for customer domains">KIKOA app hostnames</Label><Input value={hosting.appHosts} onChange={(e) => setHosting({ ...hosting, appHosts: e.target.value })} placeholder="kikoa-ai-platform.netlify.app" /></label>
        <Button size="sm" onClick={async () => { try { await api.put("/admin/hosting", { netlifySiteId: hosting.netlifySiteId || null, appHosts: hosting.appHosts.split(",").map((s) => s.trim()).filter(Boolean) }); toast("ok", "Saved"); reload(); } catch (e) { toast("bad", (e as Error).message); } }}>Save hosting settings</Button></Card>}
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.name ?? ""}>
        {open && <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); try { await api.post(`/admin/integrations/${open.id}`, vals); toast("ok", "Saved"); setOpen(null); reload(); } catch (err) { toast("bad", (err as Error).message); } }}>
          {open.fields.map(([k, l]: string[]) => <label key={k} className="block"><Label>{l}</Label><Input type="password" autoComplete="off" required value={vals[k] ?? ""} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} /></label>)}
          <Button type="submit" className="w-full">Save</Button></form>}
      </Modal>
    </div>
  );
}

function ProjectsRuns() {
  const { data } = useApi<any>("/admin/projects");
  const [job, setJob] = useState<string | null>(null);
  const { data: jd } = useApi<any>(job ? `/admin/jobs/${job}` : null);
  if (!data) return <Spinner />;
  return (
    <div className="space-y-4">
      <Card className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">Project</th><th className="font-normal">Owner</th><th className="font-normal">Stack</th><th className="font-normal">Status</th><th className="font-normal pr-3">Updated</th></tr></thead>
        <tbody>{data.projects.map((p: any) => <tr key={p.id} className="border-t border-line"><td className="p-3">{p.name}{p.statusDetail && <p className="text-[12px] text-subtle">{p.statusDetail}</p>}</td><td className="text-muted">{p.email}</td><td>{p.techProfile ?? "—"}</td><td><StatusBadge status={p.status} /></td><td className="pr-3 text-muted">{ago(p.updatedAt)}</td></tr>)}</tbody></table></Card>
      <Card className="p-4"><p className="font-medium mb-2">Failed jobs</p>{data.failedJobs.length === 0 ? <p className="text-sm text-muted">None.</p> : data.failedJobs.map((j: any) => <button key={j.id} onClick={() => setJob(j.id)} className="block text-left text-[13px] py-0.5 hover:text-cyan">{fmtDate(j.createdAt)} · {j.kind} · <span className="text-bad">{j.error}</span></button>)}</Card>
      <Card className="p-4"><p className="font-medium mb-2">Failed builds</p>{data.failedBuilds.length === 0 ? <p className="text-sm text-muted">None.</p> : data.failedBuilds.map((b: any) => <details key={b.id} className="text-[13px]"><summary className="cursor-pointer">{fmtDate(b.createdAt)} · {b.kind} {b.command ?? ""}</summary><pre className="bg-navy-950 p-2 rounded font-mono text-[12px] whitespace-pre-wrap max-h-60 overflow-auto">{b.logs}</pre></details>)}</Card>
      <Card className="p-4"><p className="font-medium mb-2">Recent deployments</p>{data.deployments.map((d: any) => <p key={d.id} className="text-[13px] py-0.5">{fmtDate(d.createdAt)} · {d.provider} {d.environment} · <StatusBadge status={d.status} /> {d.error && <span className="text-bad">{d.error}</span>}</p>)}</Card>
      <Modal open={!!job} onClose={() => setJob(null)} title="Job inspection" wide>
        {!jd ? <Spinner /> : <div className="text-[13px] space-y-3">
          <p>{jd.job.kind} · <StatusBadge status={jd.job.status} /> · attempts {jd.job.attempts} · coins reserved {jd.job.coinsReserved}, charged {jd.job.coinsCharged}</p>
          <div><p className="font-medium">AI runs</p>{jd.agentRuns.map((a: any) => <p key={a.id} className="text-muted">{a.agentRole} · {a.model} · {a.inputTokens}/{a.outputTokens} · {a.durationMs}ms · {a.status}{a.error ? ` · ${a.error}` : ""}</p>)}</div>
          <div><p className="font-medium">Events</p><pre className="bg-navy-950 p-2 rounded font-mono text-[12px] whitespace-pre-wrap max-h-72 overflow-auto">{(jd.job.events as any[]).map((e) => `${e.at} ${e.type} ${e.message}`).join("\n")}</pre></div>
        </div>}
      </Modal>
    </div>
  );
}

function Health() {
  const { data, reload, loading } = useApi<any>("/admin/health");
  if (!data) return <Spinner />;
  const rows: [string, any][] = [["API", data.api], ["Database", data.database], ["Job queue", data.queue], ["AI providers (last hour)", data.aiProviders], ["Sandbox", data.sandbox], ["Payments (Snippe)", data.payments], ["Deployment providers", data.deploymentProviders]];
  return (
    <div className="space-y-2">
      <Button size="sm" variant="outline" loading={loading} onClick={reload}>Re-check</Button>
      {rows.map(([k, v]) => (
        <Card key={k} className="p-4 flex flex-wrap justify-between gap-2 text-sm"><span className="font-medium">{k}</span><span className="flex items-center gap-3"><span className="text-muted font-mono text-[12px] max-w-xl truncate">{JSON.stringify({ ...v, ok: undefined })}</span><StatusBadge status={v.ok ? "active" : "failed"} /></span></Card>
      ))}
    </div>
  );
}

function Audit() {
  const [q, setQ] = useState(""); const [query, setQuery] = useState("");
  const { data } = useApi<any[]>(`/admin/audit${query ? `?action=${encodeURIComponent(query)}` : ""}`, [query]);
  return (
    <div>
      <form className="flex gap-2 max-w-md mb-3" onSubmit={(e) => { e.preventDefault(); setQuery(q); }}><Input placeholder="Filter by action, e.g. admin. or payment" value={q} onChange={(e) => setQ(e.target.value)} /><Button variant="outline" type="submit">Filter</Button></form>
      <Card className="overflow-x-auto"><table className="w-full text-[13px]"><tbody>{(data ?? []).map((a) => (
        <tr key={a.id} className="border-t border-line align-top"><td className="p-2.5 text-muted whitespace-nowrap">{fmtDate(a.createdAt)}</td><td className="font-mono">{a.action}</td><td>{a.email ?? a.actorId ?? "system"}</td><td className="text-muted">{a.targetType} {a.targetId?.slice(0, 8)}</td><td className="text-subtle font-mono text-[11px] max-w-md truncate pr-2">{JSON.stringify(a.metadata)}</td></tr>))}</tbody></table></Card>
    </div>
  );
}
