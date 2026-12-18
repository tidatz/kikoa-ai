import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Globe, Trash2, Star, RefreshCw, Cloud, Copy } from "lucide-react";
import { Button, Card, Empty, ErrorNote, Input, Label, Modal, Notice, SectionTitle, Select, Spinner, StatusBadge, useApi, useToast } from "../../components/ui";
import { api, fmtDate } from "../../lib/api";
import { useAuth } from "../../lib/auth";

export default function Domains() {
  const { data, loading, error, reload } = useApi<any[]>("/domains");
  const { data: projects } = useApi<any[]>("/projects");
  const { data: caps } = useApi<any>("/capabilities");
  const [params] = useSearchParams();
  const { me } = useAuth();
  const eligible = !!me && me.plan?.priceTzs > 0 && me.features.includes("custom_domains");
  const [host, setHost] = useState(""); const [pid, setPid] = useState(() => params.get("project") ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [plan, setPlan] = useState<any>(null);
  const toast = useToast();
  const act = async (k: string, fn: () => Promise<any>) => { setBusy(k); try { const r = await fn(); reload(); return r; } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } };
  const cfConnected = caps?.dnsProviders?.find((d: any) => d.id === "cloudflare")?.available;

  return (
    <div className="fade-in">
      <SectionTitle title="Domains" desc="Connect a domain you already own to a project published on KIKOA Hosting. We check DNS ownership and confirm HTTPS serves that exact project." />
      <Notice>KIKOA does not sell or register domains. Buy your domain from a registrar (use a tzNIC-accredited registrar for .tz), then follow the DNS instructions here. Keep using your included KIKOA link while DNS and HTTPS are pending.</Notice>
      {me && !eligible && <div className="mt-3"><Notice tone="info">Custom domains require an eligible paid package. <Link className="text-cyan underline" to="/pricing">View Pricing</Link></Notice></div>}
      <Card className="p-5 mt-4">
        <form className="grid sm:grid-cols-[1fr_1fr_auto] gap-3 items-end" onSubmit={async (e) => { e.preventDefault(); if (!eligible) return; if (await act("add", () => api.post("/domains", { hostname: host, projectId: pid }))) { setHost(""); toast("ok", "Domain added. Add the DNS records shown below."); } }}>
          <label><Label hint="apex or subdomain">Domain</Label><Input required placeholder="www.example.co.tz" value={host} onChange={(e) => setHost(e.target.value)} /></label>
          <label><Label>Project</Label><Select required value={pid} onChange={(e) => setPid(e.target.value)}><option value="">Select project</option>{(projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></label>
          <Button type="submit" loading={busy === "add"} disabled={!eligible}>Connect domain</Button>
        </form>
      </Card>
      <ErrorNote error={error} />
      <div className="mt-4 space-y-3">
        {loading ? <Spinner /> : !data?.length ? <Card><Empty icon={<Globe className="size-8" />} title="No domains connected" desc="Publish a project, then connect your domain to it." /></Card> :
          data.map((d) => {
            const project = projects?.find((p) => p.id === d.projectId);
            const check = d.lastCheck;
            return (
              <Card key={d.id} className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold flex items-center gap-2">{d.hostname}{d.isPrimary && <Star className="size-4 text-warn fill-warn" />}</p>
                    <p className="text-[13px] text-muted">{project ? <Link to={`/app/projects/${project.id}`} className="hover:text-white">{project.name}</Link> : "No project"} · DNS via {d.dnsProvider} · last checked {fmtDate(d.lastCheckedAt)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={d.status} /><span className="text-[12px] text-muted">SSL: {d.sslStatus}</span>
                    <Button size="sm" variant="outline" disabled={!eligible} loading={busy === `c${d.id}`} onClick={() => act(`c${d.id}`, () => api.post(`/domains/${d.id}/check`))}><RefreshCw className="size-3.5" />Verify</Button>
                    {eligible && !d.hostingAttachedAt && d.ownershipVerifiedAt && d.dnsVerifiedAt &&
                      <Button size="sm" disabled={!!busy} loading={busy === `a${d.id}`} onClick={() => act(`a${d.id}`,()=>api.post(`/domains/${d.id}/check`,{attach:true,hostname:d.hostname}))}>Attach {d.hostname}</Button>}
                    {cfConnected && eligible && <Button size="sm" variant="outline" loading={busy === `p${d.id}`} onClick={async () => { const r = await act(`p${d.id}`, () => api.post(`/domains/${d.id}/cloudflare-plan`)); if (r) setPlan({ ...r, domain: d }); }}><Cloud className="size-3.5" />Cloudflare</Button>}
                    {eligible && !d.isPrimary && d.status === "connected" && <Button size="sm" variant="ghost" onClick={() => act(`s${d.id}`, () => api.post(`/domains/${d.id}/primary`))}>Make primary</Button>}
                    <Button size="sm" variant="ghost" aria-label="Remove domain" onClick={() => confirm(`Remove ${d.hostname} from KIKOA?`) && act(`r${d.id}`, () => api.del(`/domains/${d.id}`))}><Trash2 className="size-3.5" /></Button>
                  </div>
                </div>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-[13px]">
                    <thead className="text-subtle text-left"><tr><th className="py-1 pr-3 font-normal">Type</th><th className="pr-3 font-normal">Name</th><th className="pr-3 font-normal">Value</th><th className="pr-3 font-normal">Purpose</th><th className="font-normal">Status</th></tr></thead>
                    <tbody>{d.records.map((r: any) => (
                      <tr key={r.id} className="border-t border-line align-top">
                        <td className="py-2 pr-3 font-mono">{r.type}</td>
                        <td className="pr-3 font-mono break-all">{r.name}</td>
                        <td className="pr-3 font-mono break-all"><span className="inline-flex items-center gap-1">{r.value}<button aria-label="Copy" onClick={() => { navigator.clipboard.writeText(r.value); toast("info", "Copied"); }}><Copy className="size-3 text-subtle" /></button></span>
                          {r.observedValues?.length > 0 && r.status !== "verified" && <p className="text-bad text-[12px]">Found: {r.observedValues.join(", ")}</p>}</td>
                        <td className="pr-3 text-muted">{r.purpose}</td>
                        <td><StatusBadge status={r.status} /></td>
                      </tr>))}</tbody>
                  </table>
                </div>
                {check?.hosting && <p className="text-[13px] mt-3 text-muted">Hosting: {check.hosting.message}{check.ssl?.error ? ` · HTTPS: ${check.ssl.error}` : check.ssl?.validTo ? ` · Certificate valid until ${check.ssl.validTo}` : ""}</p>}
                {check?.records?.some((r:any)=>r.detail) && <ul className="mt-2 space-y-1 text-[13px] text-warn">{check.records.filter((r:any)=>r.detail).map((r:any)=><li key={r.purpose}>{r.detail}</li>)}</ul>}
                {d.status !== "connected" && <p className="text-[12px] text-subtle mt-2">Add and verify the DNS records, then approve attaching this domain to KIKOA Hosting. Use the existing KIKOA link while DNS or HTTPS is pending.</p>}
              </Card>
            );
          })}
      </div>
      {!cfConnected && <p className="text-[13px] text-muted mt-4">Use Cloudflare DNS? <Link to="/app/settings" className="text-cyan">Connect a Cloudflare API token</Link> restricted to Zone · DNS · Edit for your zone, and KIKOA can apply the records after you review them.</p>}
      <Modal open={!!plan} onClose={() => setPlan(null)} title={`Review DNS changes · ${plan?.zone?.name ?? ""}`} wide>
        {plan && (
          <div className="space-y-3 text-[13px]">
            <p className="text-muted">Only the records below are touched. Unrelated records in the zone are never modified or deleted.</p>
            <ul className="space-y-2">{plan.changes.map((c: any, i: number) => (
              <li key={i} className="border border-line rounded-lg p-2.5"><StatusBadge status={c.action === "none" ? "verified" : c.action === "conflict" ? "mismatch" : "pending"} />
                <span className="ml-2 font-mono">{c.action.toUpperCase()} {c.record.type} {c.record.name} → {c.record.value}</span>
                {c.before && <p className="text-subtle mt-1">Current value: {c.before}{c.beforeProxied ? " · Proxied → DNS only" : ""}</p>}
                {c.action === "conflict" && <p className="text-bad mt-1">Conflicts with existing {c.existing.map((e: any) => `${e.type} ${e.content}`).join(", ")}. Resolve it manually in Cloudflare.</p>}</li>))}</ul>
            {plan.approvalId ? <Button loading={busy === "apply"} onClick={async () => { if (await act("apply", () => api.post(`/domains/${plan.domain.id}/cloudflare-apply`, { approvalId: plan.approvalId }))) { toast("ok", "DNS records applied. Verify in a few minutes."); setPlan(null); } }}>Approve and apply changes</Button>
              : plan.changes.some((c:any)=>c.action==="conflict") ? <Notice tone="warn">No changes can be applied until you review the conflict.</Notice>
              : <Notice tone="ok">No changes needed in Cloudflare.</Notice>}
          </div>
        )}
      </Modal>
    </div>
  );
}
