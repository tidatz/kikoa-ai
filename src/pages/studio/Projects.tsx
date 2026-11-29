import { useState } from "react";
import { Link } from "react-router";
import { Plus, Search, FolderKanban } from "lucide-react";
import { Button, Card, Empty, ErrorNote, Input, SectionTitle, Spinner, StatusBadge, useApi } from "../../components/ui";
import { ago } from "../../lib/api";

export default function Projects() {
  const { data, loading, error } = useApi<any[]>("/projects");
  const [q, setQ] = useState("");
  const list = (data ?? []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.description.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="fade-in">
      <SectionTitle title="My Projects" desc="Every project keeps its plan, files, checkpoints, conversation and deployment history."
        action={<Link to="/app/projects/new"><Button><Plus className="size-4" />New project</Button></Link>} />
      <ErrorNote error={error} />
      {loading ? <Spinner /> : !data?.length ? (
        <Card><Empty icon={<FolderKanban className="size-8" />} title="No projects yet" desc="Start by describing what you want to build." action={<Link to="/app/projects/new"><Button>Create your first project</Button></Link>} /></Card>
      ) : (
        <>
          <div className="relative max-w-sm mb-4"><Search className="size-4 absolute left-3 top-3 text-subtle" /><Input placeholder="Search projects" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
            {list.map((p) => (
              <Link key={p.id} to={`/app/projects/${p.id}`}>
                <Card className="p-5 h-full hover:border-blue/50 transition-colors">
                  <div className="flex items-start justify-between gap-2"><h3 className="font-semibold">{p.name}</h3><StatusBadge status={p.status} /></div>
                  <p className="text-sm text-muted mt-2 line-clamp-3">{p.description}</p>
                  <p className="text-[12px] text-subtle mt-4">{p.projectType?.replace(/_/g, " ") ?? "Type pending"} · {p.techProfile ?? "stack pending"} · {ago(p.updatedAt)}</p>
                  {p.statusDetail && <p className="text-[12px] text-warn mt-1 line-clamp-2">{p.statusDetail}</p>}
                </Card>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
