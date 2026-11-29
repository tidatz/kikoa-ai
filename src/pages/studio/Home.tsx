import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowRight } from "lucide-react";
import PromptBox, { pendingPrompt, type Ref } from "../../components/PromptBox";
import { Notice, StatusBadge, useApi } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { ago } from "../../lib/api";
import { startProject } from "../../lib/start";
import { TEMPLATES } from "../../lib/templates";

/** Studio home: the prompt first, recent projects underneath. Nothing else. */
export default function Home() {
  const { me, refresh } = useAuth();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { data: pricing } = useApi<any>("/estimate");
  const { data: projects } = useApi<any[]>("/projects");
  const [initial, setInitial] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const tpl = TEMPLATES.find((t) => t.id === params.get("template"));
    const saved = pendingPrompt.take();
    setInitial(tpl?.idea ?? saved ?? "");
  }, [params]);

  const cost = (pricing?.plan ?? 1) + (pricing?.build ?? 3);
  const balance = me?.balance ?? 0;
  const go = async (text: string, refs: Ref[]) => {
    setBusy(true); setErr(null);
    try { const id = await startProject(text, refs); await refresh(); nav(`/app/projects/${id}`); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <div className="fade-in mx-auto max-w-3xl pt-6 sm:pt-16">
      <h1 className="text-center font-display font-extrabold tracking-[-0.02em] text-[clamp(2rem,5vw,3.2rem)] leading-tight">
        What do you want to <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#2F86FF] to-[#4FB4FF]">build</span>?
      </h1>
      <div className="mt-8">
        <PromptBox initial={initial} busy={busy} canAttach autoFocus onSubmit={go}
          footer={<>About {cost} AI Coins · balance {balance} · refunded if the build fails</>} />
        {err && <div className="mt-3"><Notice tone="bad">{err}</Notice></div>}
        {balance < cost && <div className="mt-3"><Notice tone="warn">You need about {cost} AI Coins for a full build. <Link to="/app/billing" className="text-cyan">Top up</Link></Notice></div>}
        <p className="mt-3 text-center text-[13px] text-subtle">Need a starting point? <Link to="/app/templates" className="text-cyan hover:underline">Browse templates</Link></p>
      </div>

      {!!projects?.length && (
        <section className="mt-16">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[15px] font-semibold">Recent projects</h2>
            <Link to="/app/projects" className="text-[13px] text-muted hover:text-white inline-flex items-center gap-1">All projects <ArrowRight className="size-3.5" /></Link>
          </div>
          <ul className="grid sm:grid-cols-2 gap-2">
            {projects.slice(0, 6).map((p) => (
              <li key={p.id}>
                <Link to={`/app/projects/${p.id}`} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-navy-850/60 px-4 py-3 hover:border-blue/50">
                  <span className="min-w-0"><span className="block font-medium truncate">{p.name}</span><span className="block text-[12px] text-subtle">{ago(p.updatedAt)}</span></span>
                  <StatusBadge status={p.status} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
