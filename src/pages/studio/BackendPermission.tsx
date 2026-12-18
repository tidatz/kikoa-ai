import { useState } from "react";
import { Link } from "react-router";
import { Database, ShieldCheck } from "lucide-react";
import { Button, Card, ErrorNote, Label, Select, useApi } from "../../components/ui";
import { api } from "../../lib/api";
import { backendReasons } from "../../lib/backend-permission";

type Resource = { id: string; name: string; detail?: string };
type OAuthStatus = { enabled: boolean; grant?: { projectRef: string; name: string }; error?: string };
type Props = {
  projectId: string; spec: any; development?: { status: string };
  canAdmin: boolean; eligible: boolean; sw: boolean; onConnected: () => void;
};

export function BackendPermission(props: Props) {
  return <BackendPermissionForm key={`${props.projectId}:${props.spec?.id ?? ""}`} {...props} />;
}

function BackendPermissionForm({ projectId, spec, development, canAdmin, eligible, sw, onConnected }: Props) {
  const reasons = backendReasons(spec);
  const [callback] = useState(() => typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("supabaseOAuth"));
  const returned = callback === "granted" || callback === "denied" || callback === "error";
  const [review, setReview] = useState(returned);
  const [id, setId] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [starting, setStarting] = useState(false);
  const active = connected || development?.status === "active";
  const permissionPath = `/projects/${projectId}`;
  const canReview = review && !active && canAdmin && eligible && !!spec?.id && reasons.length > 0;
  const oauth = useApi<OAuthStatus>(canReview ? `${permissionPath}/supabase-oauth/status` : null);
  const oauthReady = !oauth.loading && !oauth.error;
  const usePat = canReview && oauthReady && oauth.data?.enabled === false;
  const providers = useApi<{provider: string; status: string}[]>(usePat ? "/integrations" : null);
  const authorized = usePat && providers.data?.some(row => row.provider === "supabase" && row.status === "connected");
  const resources = useApi<{resources: Resource[]}>(authorized ? `${permissionPath}/connectors/supabase/resources` : null);
  if (!reasons.length) return null;
  const oauthGrant = oauthReady && oauth.data?.enabled === true ? oauth.data.grant : undefined;
  const target = oauthGrant
    ? { id: oauthGrant.projectRef, name: oauthGrant.name }
    : authorized && !resources.loading && !resources.error ? resources.data?.resources.find(r => r.id === id) : undefined;
  async function beginOAuth() {
    if (!canReview || !oauthReady || oauth.data?.enabled !== true || starting || saving) return;
    setStarting(true); setFailure(null);
    try {
      const { authorizationUrl } = await api.post<{authorizationUrl: string}>(`${permissionPath}/supabase-oauth/start`, { specId: spec.id });
      const url = new URL(authorizationUrl);
      if (url.origin !== "https://api.supabase.com" || url.pathname !== "/v1/oauth/authorize" || url.username || url.password) {
        throw new Error(sw ? "Kiungo cha idhini si cha Supabase." : "The authorization link is not a Supabase link.");
      }
      window.location.assign(url.href);
    } catch (error) {
      setFailure((error as Error).message);
      setStarting(false);
    }
  }
  const labels = sw ? { records: "kuhifadhi data", accounts: "akaunti za watumiaji", payments: "rekodi za malipo" }
    : { records: "stored records", accounts: "user accounts", payments: "payment records" };
  async function grant() {
    if (!target || saving || starting || !canReview) return;
    setSaving(true); setFailure(null);
    try {
      const result = await api.post<{connectionVerified: boolean; environment: string}>(`/projects/${projectId}/backend-permission`, {
        specId: spec.id, projectRef: target.id, grant: "attach-existing-development",
      });
      if (result.connectionVerified !== true || result.environment !== "development") throw new Error(sw ? "Muunganiko haujathibitishwa." : "The connection was not confirmed.");
      setConnected(true);
      onConnected();
    } catch (error) { setFailure((error as Error).message); }
    finally { setSaving(false); }
  }

  return <Card className="p-4 space-y-3 text-sm" role="region" aria-label={sw ? "Ombi la kuunganisha backend" : "Backend connection request"}>
    <h2 className="font-semibold flex items-center gap-2"><Database className="size-4 text-cyan" />{sw ? "KIKOA AI inaomba kuunganisha Supabase" : "KIKOA AI requests a Supabase connection"}</h2>
    <p className="text-muted">{sw ? "Mpango huu unahitaji" : "This plan needs"}: {reasons.map(r => labels[r]).join(", ")}.</p>
    {active ? <div className="space-y-2" role="status">
      <p className="flex items-center gap-2"><ShieldCheck className="size-4 text-cyan" />{sw ? "Database ya Development imeunganishwa." : "Development database connected."}</p>
      <p className="text-muted">{sw ? "Hii haithibitishi kuwa schema, login au malipo vinafanya kazi." : "This does not verify the schema, sign-in or payments."}</p>
      <Link to={`/app/databases?project=${projectId}&setup=development`} className="text-cyan underline">{sw ? "Kagua schema ya Development" : "Review Development schema"}</Link>
    </div> : !canAdmin ? <p className="text-muted">{sw ? "Mmiliki au admin wa project ndiye anayeweza kuidhinisha muunganiko." : "A project owner or admin must approve the connection."}</p>
    : !eligible ? <p className="text-muted">{sw ? "Kifurushi hiki hakiruhusu kuunganisha database." : "Your package does not include database connections."} <Link to="/pricing" className="text-cyan underline">{sw ? "Angalia vifurushi" : "View packages"}</Link></p>
    : <>
      <p className="text-muted">{sw ? "Development pekee. Hakuna database mpya, migration, malipo au publish itakayoanzishwa hapa." : "Development only. This will not create a database, apply migrations, make a payment or publish."}</p>
      {!review ? <Button type="button" size="sm" onClick={() => setReview(true)}>{sw ? "Chagua database ya kuunganisha" : "Choose a database to connect"}</Button> : <>
        <ErrorNote error={failure ?? oauth.error ?? (usePat ? providers.error ?? resources.error : null)} />
        {!oauth.data && !oauth.error && <p role="status">{sw ? "Inakagua njia ya kuunganisha Supabase…" : "Checking how to connect Supabase…"}</p>}
        {oauth.error && <Button type="button" size="sm" variant="outline" onClick={oauth.reload}>{sw ? "Jaribu tena" : "Retry"}</Button>}
        {oauthReady && oauth.data?.enabled === true && <div className="space-y-2">
          {callback === "denied" && !oauthGrant && <p role="status">{sw ? "Hukutoa idhini ya Supabase. Hakuna database iliyounganishwa." : "Supabase access was not granted. No database was connected."}</p>}
          {(callback === "error" || (callback === "granted" && !oauthGrant) || oauth.data.error) && <p role="status">{sw ? "Idhini haijathibitishwa. Chagua project moja ya Development kisha ujaribu tena." : "Supabase permission could not be verified. Select exactly one development project and try again."}</p>}
          {oauthGrant ? <>
            <p>{sw ? "Supabase imeruhusu project hii. Bado haijaunganishwa na KIKOA." : "Supabase authorized this project. It is not connected to KIKOA yet."}</p>
            <p className="font-medium break-all">{oauthGrant.name} · {oauthGrant.projectRef}</p>
            <Button type="button" size="sm" disabled={saving || starting || !target?.id} loading={saving} onClick={() => void grant()}>
              {sw ? "Idhinisha na unganisha Development" : "Allow & connect Development"}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={saving || starting} loading={starting} onClick={() => void beginOAuth()}>
              {sw ? "Idhinisha tena kupitia Supabase" : "Authorize again in Supabase"}
            </Button>
          </> : <Button type="button" size="sm" disabled={starting} loading={starting} onClick={() => void beginOAuth()}>
            {sw ? "Unganisha Supabase" : "Connect Supabase"}
          </Button>}
        </div>}
        {usePat && providers.loading && <p role="status">{sw ? "Inakagua muunganiko wa akaunti…" : "Checking account connection…"}</p>}
        {usePat && providers.error && <Button type="button" size="sm" variant="outline" onClick={providers.reload}>{sw ? "Jaribu tena" : "Retry"}</Button>}
        {usePat && providers.data && !authorized && <div className="space-y-2">
          <p className="text-muted">{sw ? "Akaunti yako ya Supabase bado haijaunganishwa. Usibandike token kwenye chat." : "Your Supabase account is not connected yet. Never paste a token into chat."}</p>
          <div className="flex items-center gap-3 flex-wrap"><Link className="text-cyan underline" to="/app/settings?tab=integrations&connect=supabase" target="_blank" rel="noopener noreferrer">{sw ? "Fungua mipangilio salama ↗" : "Open secure settings ↗"}</Link>
            <Button type="button" size="sm" variant="outline" onClick={providers.reload}>{sw ? "Kagua tena" : "Refresh connection"}</Button></div>
        </div>}
        {authorized && <div className="space-y-2">
          <label className="block"><Label>{sw ? "Supabase project ya Development" : "Development Supabase project"}</Label>
            <Select value={id} onChange={e => { setId(e.target.value); setFailure(null); }} disabled={saving || resources.loading}>
              <option value="">{resources.loading ? (sw ? "Inapakia…" : "Loading…") : (sw ? "Chagua moja" : "Choose one")}</option>
              {(resources.data?.resources ?? []).map(r => <option key={r.id} value={r.id}>{r.name} · {r.id}</option>)}
            </Select>
          </label>
          {resources.error && <Button type="button" size="sm" variant="outline" onClick={resources.reload}>{sw ? "Jaribu tena" : "Retry"}</Button>}
          {resources.data?.resources.length === 0 && <p className="text-muted">{sw ? "Hakuna project inayopatikana kwa ruhusa ya akaunti hii." : "No Supabase project is visible to this account."}</p>}
          <Button type="button" size="sm" className="h-auto min-h-8 py-1.5 !whitespace-normal text-left" disabled={!target || saving || resources.loading || !!resources.error} loading={saving} onClick={() => void grant()}>
            {sw ? "Idhinisha na unganisha" : "Allow & connect"}{target ? `: ${target.name}` : ""}
          </Button>
        </div>}
      </>}
    </>}
  </Card>;
}
