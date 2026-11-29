import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams, Link } from "react-router";
import { Paperclip, Link2, X, Coins, Sparkles } from "lucide-react";
import { Button, Card, Input, Label, Notice, SectionTitle, Select, Textarea, useApi, useToast } from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { TEMPLATES } from "../../lib/templates";

const TYPES = [
  ["", "Let the AI identify it"], ["business_website", "Business / corporate website"], ["landing_page", "Landing page"], ["portfolio_website", "Portfolio"],
  ["restaurant_website", "Restaurant / hotel"], ["educational_website", "School / education"], ["blog", "Blog / news"], ["ecommerce_website", "E-commerce catalogue"],
  ["real_estate_website", "Real estate"], ["institutional_website", "Church / institution"], ["documentation", "Documentation"], ["saas_app", "SaaS web application"],
  ["booking_system", "Booking / appointments"], ["crm_system", "CRM"], ["inventory_system", "Inventory / POS"], ["management_system", "School / hospital / employee management"],
  ["dashboard", "Financial / business dashboard"], ["pwa", "Installable PWA (mobile web app)"],
];

export default function NewProject() {
  const [params] = useSearchParams();
  const tpl = TEMPLATES.find((t) => t.id === params.get("template"));
  const { me, refresh } = useAuth();
  const { data: pricing } = useApi<any>("/estimate");
  const nav = useNavigate();
  const toast = useToast();
  const [name, setName] = useState(tpl ? `My ${tpl.name}` : "");
  const [idea, setIdea] = useState(tpl?.idea ?? "");
  const [type, setType] = useState(tpl?.type ?? "");
  const [refs, setRefs] = useState<{ key?: string; url?: string; label: string }[]>([]);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (tpl) { setIdea(tpl.idea); setType(tpl.type); } }, [tpl]);

  const upload = async (files: FileList | null) => {
    if (!files) return;
    setUploading(true);
    for (const f of Array.from(files).slice(0, 6 - refs.length)) {
      try { const r = await api.upload(f); setRefs((x) => [...x, { key: r.key, label: r.name }]); } catch (e) { toast("bad", `${f.name}: ${(e as Error).message}`); }
    }
    setUploading(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      const r = await api.post("/projects", { name, idea, projectType: type || undefined, references: refs.map(({ key, url }) => ({ key, url })) }, { idempotent: true });
      await refresh();
      nav(`/app/projects/${r.project.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  const cost = pricing?.plan ?? 1;
  return (
    <div className="fade-in max-w-3xl">
      <SectionTitle title="New project" desc="Describe your idea. The Product Analyst and Solution Architect produce a plan you can review before any code is written." />
      <form onSubmit={submit}>
        <Card className="p-5 sm:p-6 space-y-5">
          {err && <Notice tone="bad">{err}</Notice>}
          <label className="block"><Label>Project name</Label><Input required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mama Ntilie Kitchen" /></label>
          <label className="block"><Label hint="the more detail, the better the plan">Describe your idea</Label>
            <Textarea required minLength={20} maxLength={8000} rows={8} value={idea} onChange={(e) => setIdea(e.target.value)}
              placeholder="Who is it for, what should visitors be able to do, which pages or features you need, any colours or style you like…" />
            <span className="text-[12px] text-subtle">{idea.length}/8000</span></label>
          <label className="block"><Label>Project type</Label><Select value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
          <div>
            <Label hint="optional · images, text, PDF or a URL">References</Label>
            <div className="flex flex-wrap gap-2 mb-2">
              {refs.map((r, i) => <span key={i} className="inline-flex items-center gap-1.5 rounded-md border border-line bg-navy-800 px-2 py-1 text-[13px]">{r.label}<button type="button" aria-label="Remove" onClick={() => setRefs(refs.filter((_, j) => j !== i))}><X className="size-3.5" /></button></span>)}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input ref={fileRef} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.csv,.json,.html,application/pdf" onChange={(e) => upload(e.target.files)} />
              <Button type="button" variant="outline" loading={uploading} disabled={refs.length >= 6} onClick={() => fileRef.current?.click()}><Paperclip className="size-4" />Attach files</Button>
              <div className="flex gap-2 flex-1">
                <Input type="url" placeholder="https://example.com (a site you like)" value={url} onChange={(e) => setUrl(e.target.value)} />
                <Button type="button" variant="outline" disabled={!url || refs.length >= 6} onClick={() => { setRefs([...refs, { url, label: url }]); setUrl(""); }}><Link2 className="size-4" />Add</Button>
              </div>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-line">
            <p className="text-[13px] text-muted flex items-center gap-1.5"><Coins className="size-4 text-cyan" />Planning costs <strong className="text-white">{cost} AI Coin{cost === 1 ? "" : "s"}</strong>. Balance: {me?.balance ?? 0}. Refunded if planning fails.</p>
            <Button type="submit" loading={busy} disabled={(me?.balance ?? 0) < cost}><Sparkles className="size-4" />Generate plan</Button>
          </div>
          {(me?.balance ?? 0) < cost && <Notice tone="warn">Not enough AI Coins. <Link to="/app/billing" className="text-cyan">Choose a package</Link> to continue.</Notice>}
        </Card>
      </form>
    </div>
  );
}
