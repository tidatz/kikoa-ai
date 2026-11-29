import { Link } from "react-router";
import { Rocket } from "lucide-react";
import { Card, Empty, ErrorNote, SectionTitle, Spinner, StatusBadge, useApi } from "../../components/ui";
import { ago } from "../../lib/api";

export default function Deployments() {
  const { data, loading, error } = useApi<any[]>("/deployments");
  const { data: caps } = useApi<any>("/capabilities");
  return (
    <div className="fade-in">
      <SectionTitle title="Deployments" desc="Every publish validates files, runs checks, asks for production approval and verifies the live URL. Publish and roll back from each project's workspace." />
      {caps && (
        <div className="flex flex-wrap gap-2 mb-4">
          {caps.deployProviders.map((p: any) => <span key={p.id} className="rounded-lg border border-line bg-navy-850 px-3 py-1.5 text-[13px]">{p.name}: <span className={p.available ? "text-ok" : "text-muted"}>{p.planned ? "not available yet" : p.available ? "available" : "connect in Settings"}</span></span>)}
        </div>
      )}
      <ErrorNote error={error} />
      {loading ? <Spinner /> : !data?.length ? <Card><Empty icon={<Rocket className="size-8" />} title="No deployments yet" desc="Open a project and press Publish." /></Card> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">Project</th><th className="font-normal">Provider</th><th className="font-normal">Environment</th><th className="font-normal">Status</th><th className="font-normal">URL</th><th className="font-normal pr-3">When</th></tr></thead>
            <tbody>{data.map((d) => (
              <tr key={d.id} className="border-t border-line">
                <td className="p-3"><Link to={`/app/projects/${d.projectId}`} className="hover:text-cyan">{d.projectName}</Link></td>
                <td>{d.provider}</td><td>{d.environment}</td><td><StatusBadge status={d.status} /></td>
                <td className="max-w-56 truncate">{d.url && ["live", "superseded"].includes(d.status) ? <a href={d.url} target="_blank" rel="noopener" className="text-cyan">{d.url.replace(/^https?:\/\//, "")}</a> : d.error ? <span className="text-bad text-[12px]">{d.error}</span> : "—"}</td>
                <td className="pr-3 text-muted whitespace-nowrap">{ago(d.createdAt)}</td>
              </tr>))}</tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
