import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight, FolderKanban, LayoutTemplate, Plus, Search } from "lucide-react";
import { ErrorNote, Spinner, useApi } from "../../components/ui";
import { RecentProjectCard } from "./Overview";

type Project = { id: string; name: string; description?: string | null; status: string; statusDetail?: string | null; projectType?: string | null; techProfile?: string | null; updatedAt?: string };
const FILTERS = [{ id: "all", label: "All projects" }, { id: "published", label: "Published" }, { id: "in-progress", label: "Not published" }] as const;
type Filter = (typeof FILTERS)[number]["id"];

export default function Projects() {
  const { data, loading, error, reload } = useApi<Project[]>("/projects");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const needle = query.trim().toLowerCase();
  const list = (data ?? []).filter((p) => (filter === "all" || (filter === "published" ? p.status === "published" : p.status !== "published")) && (!needle || [p.name, p.description, p.projectType].some((s) => s?.toLowerCase().includes(needle))));
  return (
    <div className="studio-page fade-in">
      <div className="studio-library-hero">
        <div><p className="studio-kicker"><FolderKanban size={14} aria-hidden="true" /> YOUR WORK / PROJECTS</p><h1>My projects</h1><p>Pick up from your latest brief, preview or published release.</p></div>
        <Link to="/app/projects/new" className="studio-primary studio-primary-link"><Plus size={17} aria-hidden="true" /> New project</Link>
      </div>
      {error && <><ErrorNote error={error} /><button type="button" className="studio-text-link mt-2" onClick={() => reload()}>Retry</button></>}
      {loading ? <div className="studio-panel mt-4"><Spinner label="Loading your projects…" /></div> : data?.length ? <>
        <div className="studio-project-tools">
          <label className="studio-search"><Search size={17} aria-hidden="true" /><span className="sr-only">Search projects</span><input placeholder="Search by name, description, or type" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          <div className="studio-filters" aria-label="Filter projects">{FILTERS.map((f) => <button type="button" key={f.id} onClick={() => setFilter(f.id)} aria-pressed={filter === f.id}>{f.label}</button>)}</div>
        </div>
        <p className="studio-result-count" role="status">{list.length} {list.length === 1 ? "project" : "projects"}</p>
        {list.length ? <div className="studio-project-grid">{list.map((p) => <RecentProjectCard key={p.id} project={p} />)}</div> : <div className="studio-empty"><span className="studio-project-icon"><Search size={22} aria-hidden="true" /></span><div><h2>No matching projects</h2><p>Try a different query or clear your filters.</p></div><button type="button" className="studio-text-link" onClick={() => { setQuery(""); setFilter("all"); }}>Clear filters</button></div>}
      </> : data && (
        <div className="studio-empty mt-4"><span className="studio-project-icon"><FolderKanban size={24} aria-hidden="true" /></span><div><h2>No projects yet</h2><p>Start with a brief or choose a template to make it your own.</p></div><Link to="/app/templates" className="studio-text-link"><LayoutTemplate size={16} aria-hidden="true" /> Browse templates <ArrowRight size={16} aria-hidden="true" /></Link></div>
      )}
    </div>
  );
}
