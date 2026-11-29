import { Check } from "lucide-react";
import { tzs } from "../lib/api";
import { cx, Button } from "./ui";

const FEATURE_LABELS: Record<string, string> = {
  ai_builder: "AI Builder workspace", preview: "Live preview", kikoa_hosting: "KIKOA Hosting", database: "Database integration (Supabase)",
  testing: "Automated testing", deployments: "Netlify & Vercel deployments", custom_domains: "Custom domains & DNS", advanced_integrations: "Advanced integrations",
  github_sync: "GitHub sync", sandbox: "Remote sandbox execution", teams: "Team workspace & roles", priority: "Highest plan priority",
};

export const FAIR_USE = "Fair use: the Unlimited package is a commercial package name, not unrestricted AI execution. Its daily usage ceiling never exceeds the Starter package's daily ceiling.";

export default function PlanCards({ plans, currentId, onChoose, paymentsAvailable }: { plans: any[]; currentId?: string; onChoose?: (p: any) => void; paymentsAvailable?: boolean }) {
  return (
    <div className="grid sm:grid-cols-2 xl:grid-cols-5 gap-3">
      {plans.map((p) => {
        const current = p.id === currentId;
        const highlight = p.id === "pro";
        return (
          <div key={p.id} className={cx("rounded-xl border p-5 flex flex-col bg-navy-850/80", highlight ? "border-blue/60 glow-btn" : "border-line")}>
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">{p.name}</h3>
              {current && <span className="text-[11px] rounded bg-cyan/15 text-cyan px-1.5 py-0.5">Current</span>}
            </div>
            <p className="mt-3 font-display text-2xl font-semibold">{p.priceTzs === 0 ? "Free" : tzs(p.priceTzs)}</p>
            <p className="text-[12px] text-subtle">{p.priceTzs === 0 ? "forever" : "per month"}</p>
            <dl className="mt-4 space-y-1.5 text-[13px]">
              <Row k="AI Coins" v={p.id === "free" ? `${p.initialCredits} one-time` : p.monthlyCredits != null ? `${p.monthlyCredits.toLocaleString()} / month` : "Being configured"} />
              <Row k="Daily ceiling" v={p.dailyCap != null ? `${p.dailyCap} coins` : p.id === "free" ? "Balance-limited" : "Being configured"} />
              <Row k="Projects" v={p.maxProjects != null ? String(p.maxProjects) : "Expanded"} />
              <Row k="Concurrent runs" v={String(p.maxConcurrentRuns)} />
              {p.maxTeamMembers > 1 && <Row k="Team members" v={String(p.maxTeamMembers)} />}
            </dl>
            <ul className="mt-4 space-y-1.5 text-[13px] flex-1">
              {(p.features as string[]).map((f) => <li key={f} className="flex gap-2 text-white/85"><Check className="size-4 text-cyan shrink-0" />{FEATURE_LABELS[f] ?? f}</li>)}
            </ul>
            {onChoose && p.priceTzs > 0 && (
              <Button className="mt-5 w-full" variant={highlight ? "primary" : "outline"} disabled={!p.configured || !paymentsAvailable} onClick={() => onChoose(p)}
                title={!p.configured ? "Allowance is being configured" : !paymentsAvailable ? "Payments are not available yet" : undefined}>
                {current ? "Renew" : "Choose"} {p.name}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-2"><dt className="text-muted">{k}</dt><dd className="text-right">{v}</dd></div>;
}
