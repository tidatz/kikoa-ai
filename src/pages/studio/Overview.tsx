import { Link } from "react-router";
import { Plus, FolderKanban, Rocket, Globe, Activity } from "lucide-react";
import { Card, SectionTitle, Stat, StatusBadge, Spinner, Empty, ErrorNote, useApi, Button } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { ago, fmtDate } from "../../lib/api";

export default function Overview() {
  const { me } = useAuth();
  const { data, loading, error } = useApi<any>("/dashboard");
  if (loading || !me) return <Spinner />;
  const days = data?.usageByDay ?? [];
  const max = Math.max(1, ...days.map((d: any) => d.coins));
  return (
    <div className="fade-in">
      <SectionTitle title={`Welcome${me.user.name ? `, ${me.user.name.split(" ")[0]}` : ""}`} desc="Everything below comes from your live account records."
        action={<Link to="/app/projects/new"><Button><Plus className="size-4" />New project</Button></Link>} />
      <ErrorNote error={error} />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Package" value={me.plan?.name} sub={me.planState === "grace" ? "Payment overdue — grace period" : me.planState === "expired" ? "Expired — Free limits apply" : me.subscription?.currentPeriodEnd ? `Renews/expires ${fmtDate(me.subscription.currentPeriodEnd)}` : "No expiry"} />
        <Stat label="AI Coins available" value={me.balance} />
        <Stat label="Used today" value={me.usedToday} sub={me.dailyCap != null ? `of ${me.dailyCap} daily ceiling` : "No daily ceiling configured"} />
        <Stat label="Used this period" value={me.usedThisPeriod} sub={me.monthlyCap != null ? `of ${me.monthlyCap} monthly allowance` : me.plan?.id === "free" ? "One-time Free grant" : "Allowance not configured"} />
      </div>

      <div className="grid lg:grid-cols-3 gap-4 mt-4">
        <Card className="p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-4"><h2 className="font-semibold flex items-center gap-2"><FolderKanban className="size-4 text-cyan" />Recent projects</h2>
            <span className="text-[13px] text-muted">{data.totals.projects} total · {data.totals.active} active · {data.totals.published} published</span></div>
          {data.projects.length === 0 ? <Empty title="No projects yet" desc="Describe an idea and KIKOA will plan and build it." action={<Link to="/app/projects/new"><Button size="sm">Create project</Button></Link>} /> : (
            <ul className="divide-y divide-line">
              {data.projects.map((p: any) => (
                <li key={p.id}><Link to={`/app/projects/${p.id}`} className="flex items-center justify-between gap-3 py-3 hover:bg-navy-800/40 -mx-2 px-2 rounded-lg">
                  <div className="min-w-0"><p className="font-medium truncate">{p.name}</p><p className="text-[12px] text-subtle truncate">{p.statusDetail ?? `Updated ${ago(p.updatedAt)}`}</p></div>
                  <StatusBadge status={p.status} /></Link></li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold mb-4">AI Coins used · last 30 days</h2>
          {days.length === 0 ? <p className="text-sm text-muted">No AI usage recorded yet.</p> : (
            <div className="flex items-end gap-1 h-32" role="img" aria-label="Daily coin usage">
              {days.map((d: any) => (
                <div key={d.day} className="flex-1 flex flex-col justify-end group relative" title={`${d.day}: ${d.coins} coins`}>
                  <div className="rounded-t bg-blue group-hover:bg-cyan" style={{ height: `${Math.max(4, (d.coins / max) * 100)}%` }} />
                </div>
              ))}
            </div>
          )}
          <p className="text-[12px] text-subtle mt-3">Net of refunds, East Africa Time.</p>
        </Card>
      </div>

      <div className="grid lg:grid-cols-3 gap-4 mt-4">
        <Card className="p-5">
          <h2 className="font-semibold flex items-center gap-2 mb-3"><Activity className="size-4 text-cyan" />Build activity</h2>
          {data.recentJobs.length === 0 ? <p className="text-sm text-muted">No builds yet.</p> : <ul className="space-y-2.5 text-sm">
            {data.recentJobs.map((j: any) => <li key={j.id} className="flex justify-between gap-2"><span className="capitalize">{j.kind} <span className="text-subtle">· {ago(j.createdAt)}</span></span><StatusBadge status={j.status} /></li>)}
          </ul>}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold flex items-center gap-2 mb-3"><Rocket className="size-4 text-cyan" />Deployments</h2>
          {data.deployments.length === 0 ? <p className="text-sm text-muted">Nothing published yet.</p> : <ul className="space-y-2.5 text-sm">
            {data.deployments.map((d: any) => <li key={d.id} className="flex justify-between gap-2"><span>{d.provider} · {d.environment} <span className="text-subtle">· {ago(d.createdAt)}</span></span><StatusBadge status={d.status} /></li>)}
          </ul>}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold flex items-center gap-2 mb-3"><Globe className="size-4 text-cyan" />Domains</h2>
          {data.domains.length === 0 ? <p className="text-sm text-muted">No custom domains. <Link to="/app/domains" className="text-cyan">Connect one</Link></p> : <ul className="space-y-2.5 text-sm">
            {data.domains.map((d: any) => <li key={d.id} className="flex justify-between gap-2"><span className="truncate">{d.hostname}</span><StatusBadge status={d.status} /></li>)}
          </ul>}
        </Card>
      </div>
    </div>
  );
}
