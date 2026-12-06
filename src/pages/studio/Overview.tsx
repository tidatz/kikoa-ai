import { Link } from "react-router";
import { Activity, ArrowRight, ArrowUpRight, CircleDollarSign, Coins, Command, FolderKanban, Globe2, LayoutTemplate, Layers3, Rocket, Sparkles } from "lucide-react";
import { ErrorNote, Spinner, StatusBadge, useApi } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { ago, fmtDate } from "../../lib/api";
import { StudioComposer } from "./NewProject";

type RecentProject = { id: string; name: string; status: string; statusDetail?: string | null; techProfile?: string | null; description?: string | null; updatedAt?: string };
type Dashboard = {
  projects: RecentProject[];
  totals: { projects: number; active: number; published: number };
  recentJobs: { id: string; projectId: string; kind: string; status: string; createdAt: string }[];
  deployments: { id: string; provider: string; environment: string; status: string; createdAt: string }[];
  domains: { id: string; hostname: string; status: string }[];
  usageByDay: { day: string; coins: number }[];
};

export default function Overview() {
  const { me } = useAuth();
  const { data, error, loading, reload } = useApi<Dashboard>("/dashboard");
  const firstName = me?.user.name?.trim().split(/\s+/)[0];
  const projects = data?.projects ?? [];
  const days = data?.usageByDay ?? [];
  const dailyPeak = Math.max(1, ...days.map((d) => d.coins));
  const planMessage = me?.planState === "grace" ? "Payment overdue · grace period" : me?.planState === "expired" ? "Expired · Free limits apply" : me?.subscription?.currentPeriodEnd ? `Period ends ${fmtDate(me.subscription.currentPeriodEnd)}` : "No expiry";
  const starterCredits = me?.plan?.id === "free" && typeof me.plan.initialCredits === "number" ? me.plan.initialCredits : null;

  return (
    <div className="studio-page fade-in">
      <section className="studio-stage" aria-labelledby="studio-overview-title">
        <div className="studio-stage-art" aria-hidden="true" />
        <div className="studio-stage-copy">
          <p className="studio-kicker"><Command size={14} aria-hidden="true" /> YOUR KIKOA STUDIO{firstName ? ` / HI, ${firstName}` : ""}</p>
          <h1 id="studio-overview-title">What will you <em>build?</em></h1>
          <p>A page, a store, or a tool your team needs. Start with the problem you want to solve.</p>
        </div>
        <StudioComposer />
        <div className="studio-stage-bottom"><LayoutTemplate size={18} aria-hidden="true" /><div><strong>Start from a template</strong><p>Preview real websites and apps before choosing a starter.</p></div><Link to="/app/templates" className="studio-text-link">Explore templates <ArrowUpRight size={16} aria-hidden="true" /></Link></div>
      </section>

      <section aria-labelledby="studio-projects-title" className="studio-section">
        <div className="studio-section-heading"><div><p className="studio-kicker">YOUR WORK</p><h2 id="studio-projects-title">Recent projects</h2></div><Link to="/app/projects" className="studio-text-link">All projects <ArrowRight size={17} aria-hidden="true" /></Link></div>
        {error && <><ErrorNote error={error} /><button type="button" className="studio-text-link mt-2" onClick={() => reload()}>Retry</button></>}
        {loading ? <div className="studio-panel"><Spinner label="Loading your projects…" /></div> : data && (projects.length ? (
          <div className="studio-project-grid">{projects.map((p) => <RecentProjectCard key={p.id} project={p} />)}</div>
        ) : (
          <div className="studio-empty"><span className="studio-project-icon"><FolderKanban size={23} aria-hidden="true" /></span><div><h3>No projects yet</h3><p>Your work will appear here after you send your first brief or choose a starter.</p></div><Link to="/app/projects/new" className="studio-text-link">New project <ArrowRight size={16} aria-hidden="true" /></Link></div>
        ))}
      </section>

      {me && <section aria-labelledby="studio-usage-title" className="studio-section">
        <div className="studio-section-heading"><div><p className="studio-kicker">ACCOUNT</p><h2 id="studio-usage-title">Plan & usage</h2></div><Link to="/app/billing" className="studio-text-link">Billing <ArrowRight size={17} aria-hidden="true" /></Link></div>
        <div className="studio-stats">
          <Stat icon={<CircleDollarSign size={17} aria-hidden="true" />} label="Current package" value={me.plan?.name ?? "—"} detail={planMessage} />
          <Stat icon={<Coins size={17} aria-hidden="true" />} label="AI Coins available" value={me.balance.toLocaleString()} detail={starterCredits != null ? `Free starts with ${starterCredits} Coins, granted once.` : "Balance from your account."} />
          <Stat icon={<Activity size={17} aria-hidden="true" />} label="Used today" value={me.usedToday.toLocaleString()} detail={me.dailyCap != null ? `of ${me.dailyCap} daily limit` : "No daily limit shown."} />
          <Stat icon={<Layers3 size={17} aria-hidden="true" />} label={me.plan?.id === "free" ? "Projects" : "Used this period"} value={me.plan?.id === "free" ? data?.totals.projects ?? "—" : me.usedThisPeriod.toLocaleString()} detail={me.plan?.id === "free" ? `${data?.totals.published ?? 0} published` : me.monthlyCap != null ? `of ${me.monthlyCap} monthly allowance` : "Allowance not configured"} />
        </div>
      </section>}

      {data && <details className="studio-activity studio-section">
        <summary><Activity size={17} aria-hidden="true" /> Recent workspace activity</summary>
        <div className="studio-activity-grid">
          <article className="studio-panel">
            <h3><Sparkles size={16} aria-hidden="true" /> Builds</h3>
            {!data.recentJobs.length ? <p>No builds yet.</p> : <ul>{data.recentJobs.slice(0, 5).map((j) => <li key={j.id}><Link to={`/app/projects/${j.projectId}`} className="capitalize">{j.kind.replaceAll("_", " ")} <small>· {ago(j.createdAt)}</small></Link><StatusBadge status={j.status} /></li>)}</ul>}
          </article>
          <article className="studio-panel">
            <h3><Rocket size={16} aria-hidden="true" /> Deployments</h3>
            {!data.deployments.length ? <p>Nothing published yet.</p> : <ul>{data.deployments.slice(0, 5).map((d) => <li key={d.id}><span>{d.provider} · {d.environment}</span><StatusBadge status={d.status} /></li>)}</ul>}
          </article>
          <article className="studio-panel">
            <h3><Globe2 size={16} aria-hidden="true" /> Domains</h3>
            {!data.domains.length ? <p>No custom domains. <Link to="/app/domains" className="studio-text-link">Connect one</Link></p> : <ul>{data.domains.slice(0, 5).map((d) => <li key={d.id}><span className="truncate">{d.hostname}</span><StatusBadge status={d.status} /></li>)}</ul>}
          </article>
          <article className="studio-panel">
            <h3><Coins size={16} aria-hidden="true" /> Coins · last 30 days</h3>
            {!days.length ? <p>No AI usage recorded.</p> : <ul aria-label="Daily Coin usage" className="studio-usage-chart">{days.map((d) => <li key={d.day} title={`${d.day}: ${d.coins} Coins net of refunds`}><span className="sr-only">{d.day}: {d.coins} Coins</span><span aria-hidden="true" style={{ height: `${Math.max(4, d.coins / dailyPeak * 100)}%` }} /></li>)}</ul>}
          </article>
        </div>
      </details>}
    </div>
  );
}

export function RecentProjectCard({ project }: { project: RecentProject }) {
  return (
    <Link to={`/app/projects/${project.id}`} className="studio-project-card">
      <div className="studio-project-top"><span className="studio-project-icon"><FolderKanban size={18} aria-hidden="true" /></span><StatusBadge status={project.status} /></div>
      <h3>{project.name}</h3>
      <p>{project.statusDetail || project.description || (project.techProfile ? project.techProfile.replaceAll("-", " ") : "Open chat, files and preview.")}</p>
      <div className="studio-project-bottom"><span>{project.updatedAt ? `Updated ${ago(project.updatedAt)}` : "Open workspace"}</span><ArrowUpRight size={16} aria-hidden="true" /></div>
    </Link>
  );
}

function Stat({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: string | number; detail: string }) {
  return <article className="studio-panel studio-stat"><p>{icon}{label}</p><strong>{value}</strong><small>{detail}</small></article>;
}
