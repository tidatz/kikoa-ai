import { useState } from "react";
import { Link } from "react-router";
import { Database, GitBranch, Rocket, Plug } from "lucide-react";
import { Button, Card, ErrorNote, Label, Modal, Notice, Select, StatusBadge, useApi, useToast } from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";

export type HostingProvider = "netlify" | "vercel";
type Provider = "supabase" | "github" | HostingProvider;
type Resource = { id: string; name: string; detail?: string };

const options = [
  { id: "supabase", name: "Supabase", desc: "Choose an existing database for development or production.", icon: Database },
  { id: "github", name: "GitHub", desc: "Check branches and select a repository for syncing source.", icon: GitBranch },
  { id: "vercel", name: "Vercel", desc: "Choose a project to publish into your Vercel account.", icon: Rocket },
  { id: "netlify", name: "Netlify", desc: "Choose a site to publish into your Netlify account.", icon: Rocket },
] as const;

export function ConnectorsModal({ projectId, canAdmin, open, onClose, onUpdated, onPublish, onGitHub, onContext }: {
  projectId: string; canAdmin: boolean; open: boolean; onClose: () => void; onUpdated: () => void;
  onPublish: (provider: HostingProvider, targetId: string) => void; onGitHub: (repo: string) => void;
  onContext: (label: string, names: string[]) => void;
}) {
  const { data, reload, error } = useApi<{provider: string; status: string}[]>(open ? "/integrations" : null);
  const [provider, setProvider] = useState<Provider | null>(null);
  const active = data?.some((i) => i.provider === provider && i.status === "connected");
  const meta = options.find(p => p.id === provider);
  return (
    <Modal open={open} onClose={onClose} title="Project connectors" wide>
      <div className="space-y-4">
        <p className="text-[13px] text-muted">Use accounts you control. Choose the exact database, repository or hosting target for this project. Nothing is published from this screen.</p>
        <ErrorNote error={error} />
        <div className="grid gap-2 sm:grid-cols-2">
          {options.map(({ id, name, desc, icon: Icon }) => (
            <button type="button" key={id} aria-pressed={provider === id} onClick={() => setProvider(id)}
              className={`min-w-0 rounded-xl border p-3 text-left ${provider === id ? "border-cyan bg-navy-950" : "border-line hover:bg-navy-950"}`}>
              <span className="flex items-center flex-wrap gap-2 font-medium text-sm"><Icon className="size-4 text-cyan" />{name}
                {data?.some(i => i.provider === id && i.status === "connected") && <StatusBadge status="connected" />}</span>
              <span className="block mt-1 text-[12px] text-muted">{desc}</span>
            </button>
          ))}
        </div>
        {open && provider && meta && data && (active
          ? <ResourcePicker key={provider} projectId={projectId} provider={provider} canAdmin={canAdmin}
              onUpdated={onUpdated} onPublish={onPublish} onGitHub={onGitHub} onContext={onContext} />
          : <Card className="p-4 space-y-3">
              <div className="flex gap-2 items-center"><Plug className="size-4 text-cyan" /><span className="font-medium">Connect {meta.name} first</span></div>
              <p className="text-[13px] text-muted">Add your provider token once in Settings. Never paste credentials into the chat.</p>
              <div className="flex items-center gap-4 flex-wrap">
                <Link className="text-sm text-cyan underline" to={`/app/settings?tab=integrations&connect=${provider}`} target="_blank" rel="noopener noreferrer">Open secure settings ↗</Link>
                <Button variant="outline" size="sm" onClick={reload}>Refresh connection</Button>
              </div>
            </Card>)}
      </div>
    </Modal>
  );
}

function ResourcePicker({ projectId, provider, canAdmin, onUpdated, onPublish, onGitHub, onContext }: {
  projectId: string; provider: Provider; canAdmin: boolean; onUpdated: () => void;
  onPublish: (p: HostingProvider, target: string) => void; onGitHub: (repo: string) => void;
  onContext: (label: string, names: string[]) => void;
}) {
  const { me } = useAuth();
  const toast = useToast();
  const path = `/projects/${projectId}/connectors/${provider}`;
  const { data, error, loading, reload } = useApi<{resources: Resource[]}>(`${path}/resources`);
  const [id, setId] = useState("");
  const [environment, setEnvironment] = useState("development");
  const [inFlight, setInFlight] = useState<"connect" | "mcp" | null>(null);
  const [result, setResult] = useState<{names: string[]} | null>(null);
  const [failure, setFailure] = useState("");
  const selected = data?.resources.find(r => r.id === id);
  const database = provider === "supabase";
  const github = provider === "github";
  const requiredFeature = database ? "database" : github ? "github_sync" : "deployments";
  const hasFeature = me?.features.includes(requiredFeature);
  const kind = database ? "table names" : "branch names";
  async function handle(action: "connect" | "mcp") {
    if (!selected || inFlight) return;
    setInFlight(action); setFailure("");
    try {
      if (action === "mcp") setResult(await api.post(`${path}/mcp/read`, { targetId: selected.id }));
      else {
        await api.post(`/projects/${projectId}/databases`, { environment, mode: "existing", projectRef: selected.id });
        toast("ok", `Supabase ${environment} database connected and verified`);
        onUpdated();
      }
    } catch (e) { setFailure((e as Error).message); }
    finally { setInFlight(null); }
  }
  return <Card className="p-4 space-y-3">
    <label className="block">
      <Label>{database ? "Supabase project" : github ? "GitHub repository" : "Hosting target"}</Label>
      <Select value={id} disabled={loading || Boolean(inFlight)} onChange={(e) => { setId(e.target.value); setResult(null); setFailure(""); }}>
        <option value="">{loading ? "Loading…" : "Choose from your account"}</option>
        {(data?.resources ?? []).map(r => <option key={r.id} value={r.id}>{r.name}{r.detail ? ` · ${r.detail}` : ""}</option>)}
      </Select>
    </label>
    <ErrorNote error={error ?? failure} />
    {error && <Button size="sm" variant="outline" onClick={reload}>Retry</Button>}
    {!loading && data?.resources.length === 0 && <Notice>No accessible items. Check which resources your provider token can access.</Notice>}
    {database && <label className="block"><Label>Connect to environment</Label>
      <Select value={environment} disabled={!!inFlight} onChange={(e) => setEnvironment(e.target.value)}>
        <option value="development">Development</option><option value="production">Production</option>
      </Select></label>}
    {!hasFeature && <p className="text-[12px] text-muted">{github ? "GitHub source sync requires Pro." : "This action requires Starter or above."} <Link to="/app/billing" className="text-cyan">View plans</Link></p>}
    <div className="flex gap-2 flex-wrap">
      {database
        ? <Button size="sm" disabled={!selected || !canAdmin || !hasFeature || !!inFlight} loading={inFlight === "connect"} onClick={() => {
            if (environment !== "production" || confirm(`Connect "${selected?.name}" as this project's production database? This does not run migrations.`)) void handle("connect");
          }}>Connect database</Button>
        : github ? <Button size="sm" disabled={!selected || !hasFeature || !!inFlight} onClick={() => onGitHub(id)}>Review source sync</Button>
        : <Button size="sm" disabled={!selected || !hasFeature} onClick={() => onPublish(provider, id)}>Open Publish</Button>}
      {(database || github) && <Button size="sm" variant="outline" disabled={!selected || !!inFlight} loading={inFlight === "mcp"} onClick={() => void handle("mcp")}>Read {kind} with MCP</Button>}
    </div>
    {database && !canAdmin && <p className="text-xs text-muted">Only project owners and admins can attach a database.</p>}
    {result && <div className="rounded-lg border border-line p-3 text-sm space-y-2">
      <p className="font-medium">MCP · {kind}</p>
      {result.names.length ? <ul className="max-h-32 overflow-auto list-disc pl-5 text-muted break-all">
        {result.names.map((name, i) => <li key={i}>{name}</li>)}</ul> : <p className="text-muted">No items found.</p>}
      <Button size="sm" variant="outline" onClick={() => onContext(`${provider} ${kind}`, result.names)}>Add to chat draft</Button>
      <p className="text-xs text-muted">Review the names before sending them to KIKOA AI.</p>
    </div>}
  </Card>;
}
