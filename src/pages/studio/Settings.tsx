import { useState } from "react";
import { useSearchParams } from "react-router";
import { updateUser } from "@netlify/identity";
import { Button, Card, Input, Label, Modal, Notice, SectionTitle, Select, StatusBadge, Tabs, useApi, useToast } from "../../components/ui";
import { api, fmtDate } from "../../lib/api";
import { useAuth } from "../../lib/auth";

const SECRET_SETTINGS: Record<string, string> = {
  github: "https://github.com/settings/personal-access-tokens",
  netlify: "https://app.netlify.com/user/applications",
  vercel: "https://vercel.com/account/tokens",
  supabase: "https://supabase.com/dashboard/account/tokens",
};
const PROVIDERS = [
  { id: "supabase", name: "Supabase", use: "Create and manage project databases.", fields: [["token", "Personal access token (sbp_…)"]], help: "supabase.com → Account → Access Tokens." },
  { id: "cloudflare", name: "Cloudflare DNS", use: "Apply DNS records for your domains after you review them.", fields: [["token", "API token"]], help: "Create a token with only Zone · DNS · Edit (and Zone · Read) for the specific zone. Do not use the Global API Key." },
  { id: "netlify", name: "Netlify", use: "Deploy projects to sites in your Netlify account.", fields: [["token", "Personal access token"]], help: "app.netlify.com → User settings → Applications → Personal access tokens." },
  { id: "vercel", name: "Vercel", use: "Deploy projects to your Vercel account.", fields: [["token", "Access token"], ["teamId", "Team ID (optional)"]], help: "vercel.com → Account Settings → Tokens." },
  { id: "github", name: "GitHub", use: "Push project source to your repositories.", fields: [["token", "Fine-grained token"]], help: "Grant Contents: read & write (and Administration: write to let KIKOA create repositories)." },
];

export default function Settings() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab = requested === "integrations" || requested === "team" ? requested : "account";
  const setTab = (value: "account" | "integrations" | "team") => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value === "account") next.delete("tab");
    else next.set("tab", value);
    return next;
  });
  return (
    <div className="fade-in max-w-4xl">
      <SectionTitle title="Settings" />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "account", label: "Account" }, { id: "integrations", label: "Integrations" }, { id: "team", label: "Team workspace" }]} />
      <div className="mt-5">{tab === "account" ? <Account /> : tab === "integrations" ? <Integrations /> : <Team />}</div>
    </div>
  );
}

function Account() {
  const { me, refresh } = useAuth(); const toast = useToast();
  const [name, setName] = useState(me?.user.name ?? ""); const [pw, setPw] = useState(""); const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (k: string, fn: () => Promise<any>, msg: string) => { setBusy(k); try { await fn(); toast("ok", msg); await refresh(); } catch (e) { toast("bad", (e as Error).message); } finally { setBusy(null); } };
  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-3">
        <p className="text-sm"><span className="text-muted">Email:</span> {me?.user.email} {me?.user.emailVerified ? <StatusBadge status="verified" /> : <StatusBadge status="pending" />}</p>
        <p className="text-sm"><span className="text-muted">Role:</span> {me?.user.role.replace("_", " ")} · <span className="text-muted">Package:</span> {me?.plan?.name}</p>
        <label className="block"><Label>Display name</Label><div className="flex gap-2"><Input value={name} onChange={(e) => setName(e.target.value)} /><Button variant="outline" loading={busy === "n"} onClick={() => act("n", () => updateUser({ data: { full_name: name } }), "Profile updated")}>Save</Button></div></label>
      </Card>
      <Card className="p-5 space-y-3">
        <label className="block"><Label>Change password</Label><div className="flex gap-2"><Input type="password" autoComplete="new-password" placeholder="New password (min. 8)" value={pw} onChange={(e) => setPw(e.target.value)} /><Button variant="outline" disabled={pw.length < 8} loading={busy === "p"} onClick={() => act("p", () => updateUser({ password: pw }).then(() => setPw("")), "Password changed")}>Update</Button></div></label>
        <label className="block"><Label>Change email</Label><div className="flex gap-2"><Input type="email" placeholder="new@email.com" value={email} onChange={(e) => setEmail(e.target.value)} /><Button variant="outline" disabled={!email} loading={busy === "e"} onClick={() => act("e", () => updateUser({ email }), "Check your new inbox to confirm the change")}>Update</Button></div></label>
      </Card>
    </div>
  );
}

function Integrations() {
  const { data, reload } = useApi<any[]>("/integrations");
  const [params] = useSearchParams();
  const [open, setOpen] = useState<any>(() => PROVIDERS.find(p => p.id === params.get("connect")) ?? null);
  const toast = useToast();
  return (
    <div className="space-y-3">
      <Notice>Credentials are verified with the provider, encrypted on the server and never shown again or sent to your browser. Use tokens limited to what KIKOA needs.</Notice>
      {PROVIDERS.map((p) => {
        const row = data?.find((d) => d.provider === p.id);
        return (
          <Card key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div><p className="font-medium">{p.name} {row && <StatusBadge status={row.status} />}</p><p className="text-[13px] text-muted">{p.use}</p>
              {row && <p className="text-[12px] text-subtle">{row.label} · verified {fmtDate(row.lastVerifiedAt)}{row.lastError ? ` · ${row.lastError}` : ""}</p>}</div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setOpen(p)}>{row ? "Replace" : "Connect"}</Button>
              {row && <Button size="sm" variant="ghost" onClick={async () => { if (confirm(`Disconnect ${p.name}?`)) { await api.del(`/integrations/${p.id}`); reload(); toast("ok", "Disconnected"); } }}>Disconnect</Button>}
            </div>
          </Card>
        );
      })}
      <ConnectModal key={open?.id ?? "closed"} provider={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); reload(); }} />
    </div>
  );
}

function ConnectModal({ provider, onClose, onDone }: any) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false); const toast = useToast();
  return (
    <Modal open={!!provider} onClose={onClose} title={provider ? `Connect ${provider.name}` : ""}>
      {provider && (
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try { await api.post(`/integrations/${provider.id}`, Object.fromEntries(Object.entries(vals).filter(([, v]) => v))); toast("ok", `${provider.name} connected`); setVals({}); onDone(); }
          catch (err) { toast("bad", (err as Error).message); } finally { setBusy(false); }
        }}>
          <p className="text-[13px] text-muted">{provider.help}</p>
          {SECRET_SETTINGS[provider.id] && <a href={SECRET_SETTINGS[provider.id]} target="_blank" rel="noopener noreferrer" className="text-[13px] text-cyan underline">Open provider token settings ↗</a>}
          {provider.fields.map(([k, l]: string[]) => <label key={k} className="block"><Label>{l}</Label><Input type={k === "token" ? "password" : "text"} autoComplete="off" required={!l.includes("optional")} value={vals[k] ?? ""} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} /></label>)}
          <Button type="submit" loading={busy} className="w-full">Verify & save</Button>
        </form>
      )}
    </Modal>
  );
}

function Team() {
  const { me } = useAuth();
  const { data, reload } = useApi<any[]>("/orgs");
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [role, setRole] = useState("developer");
  const toast = useToast();
  const can = me?.features.includes("teams");
  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); toast("ok", msg); reload(); } catch (e) { toast("bad", (e as Error).message); } };
  return (
    <div className="space-y-4">
      {!can && <Notice tone="warn">Team workspaces with shared projects and roles (Owner, Admin, Developer, Viewer) are part of the Business and Unlimited packages.</Notice>}
      {can && !data?.some((o) => o.ownerId === me?.user.id) && (
        <Card className="p-5"><form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act(() => api.post("/orgs", { name }), "Workspace created"); }}>
          <Input placeholder="Workspace name" value={name} onChange={(e) => setName(e.target.value)} required /><Button type="submit">Create workspace</Button></form></Card>
      )}
      {(data ?? []).map((o) => {
        const mine = o.members.find((m: any) => m.userId === me?.user.id);
        const admin = mine && ["owner", "admin"].includes(mine.role);
        return (
          <Card key={o.id} className="p-5">
            <p className="font-semibold">{o.name} <span className="text-[13px] text-muted font-normal">· your role: {mine?.role}</span></p>
            <p className="text-[12px] text-subtle mb-3">Move a project into this workspace from its settings to share it. Developers can build and edit; Viewers can only look.</p>
            <ul className="divide-y divide-line text-sm">{o.members.map((m: any) => (
              <li key={m.userId} className="py-2 flex justify-between gap-2"><span>{m.name ?? m.email} <span className="text-subtle">{m.email}</span></span>
                <span className="flex items-center gap-2"><span className="text-muted">{m.role}</span>{admin && m.role !== "owner" && <button className="text-bad text-[12px]" onClick={() => act(() => api.del(`/orgs/${o.id}/members/${m.userId}`), "Removed")}>Remove</button>}</span></li>))}</ul>
            {admin && <form className="flex flex-wrap gap-2 mt-3" onSubmit={(e) => { e.preventDefault(); act(() => api.post(`/orgs/${o.id}/members`, { email, role }), "Member added"); setEmail(""); }}>
              <Input type="email" className="flex-1 min-w-48" placeholder="teammate@company.com (must have a KIKOA account)" value={email} onChange={(e) => setEmail(e.target.value)} required />
              <Select className="w-36" value={role} onChange={(e) => setRole(e.target.value)}><option value="admin">Admin</option><option value="developer">Developer</option><option value="viewer">Viewer</option></Select>
              <Button type="submit">Add</Button></form>}
          </Card>
        );
      })}
    </div>
  );
}
