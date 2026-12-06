import { useEffect, useState } from "react";
import { ArrowRight, Check, ChevronDown, Coins, Menu } from "lucide-react";
import { Link } from "react-router";
import { canBuyCoins, COIN_TOP_UP_PATH, COIN_TOP_UP_PRICE_TZS } from "../lib/coin-top-up";
import { useAuth } from "../lib/auth";
import "./Pricing.css";

type Plan = {
  id: string;
  name: string;
  priceTzs: number;
  initialCredits: number;
  monthlyCredits: number | null;
  maxProjects: number | null;
  maxConcurrentRuns: number;
  maxTeamMembers: number;
  features: string[];
  configured: boolean;
};
type Catalog = { currency: "TZS"; paymentsAvailable: boolean; coinTopUpPriceTzs?: number | null; coinTopUpAvailable?: boolean; plans: Plan[] };
type CatalogState = "loading" | "live" | "unavailable";

const CORE = ["ai_builder", "preview", "kikoa_hosting"];
const STARTER = [...CORE, "database", "testing", "deployments", "custom_domains"];
const PRO = [...STARTER, "advanced_integrations", "github_sync", "sandbox"];
const TEAM = [...PRO, "teams"];

// Display-only fallback mirrors the seeded catalog; it never enables purchasing.
const REFERENCE_PLANS: Plan[] = [
  { id: "free", name: "Free", priceTzs: 0, initialCredits: 10, maxProjects: 3, maxConcurrentRuns: 1, maxTeamMembers: 1, features: CORE },
  { id: "starter", name: "Starter", priceTzs: 15000, initialCredits: 0, maxProjects: 10, maxConcurrentRuns: 1, maxTeamMembers: 1, features: STARTER },
  { id: "pro", name: "Pro", priceTzs: 50000, initialCredits: 0, maxProjects: 30, maxConcurrentRuns: 2, maxTeamMembers: 1, features: PRO },
  { id: "business", name: "Business", priceTzs: 80000, initialCredits: 0, maxProjects: 60, maxConcurrentRuns: 3, maxTeamMembers: 10, features: TEAM },
  { id: "unlimited", name: "Unlimited", priceTzs: 150000, initialCredits: 0, maxProjects: null, maxConcurrentRuns: 4, maxTeamMembers: 25, features: [...TEAM, "priority"] },
].map((p) => ({ ...p, monthlyCredits: null, configured: false }));

const FEATURE_LABELS: Record<string, string> = {
  ai_builder: "AI Builder workspace",
  preview: "Live preview",
  kikoa_hosting: "KIKOA Hosting",
  database: "Supabase database integration",
  testing: "Automated checks",
  deployments: "Netlify and Vercel deployments",
  custom_domains: "Custom domains",
  advanced_integrations: "Advanced integrations",
  github_sync: "GitHub sync",
  sandbox: "Remote sandbox",
  teams: "Team workspace and roles",
  priority: "Highest plan priority",
};
const featureLabels = (p: Plan, ids: string[]) => ids.filter((id) => p.features.includes(id)).map((id) => FEATURE_LABELS[id]);
const projectsLabel = (p: Plan) => p.maxProjects == null ? "Expanded projects" : `${p.maxProjects} projects`;
const teamsLabel = (p: Plan) => `${p.maxTeamMembers} team members`;
const creditLabel = (p: Plan) => p.priceTzs === 0
  ? `${p.initialCredits} AI Coins once`
  : p.monthlyCredits == null ? null : `${p.monthlyCredits.toLocaleString("en-TZ")} AI Coins granted monthly`;

function summary(p: Plan) {
  if (p.id === "free") return [creditLabel(p), projectsLabel(p)];
  if (p.id === "starter") return [projectsLabel(p), ...featureLabels(p, ["custom_domains"])];
  if (p.id === "business") return [projectsLabel(p), teamsLabel(p)];
  if (p.id === "unlimited") return [teamsLabel(p), creditLabel(p)];
  return [projectsLabel(p), creditLabel(p)];
}

function highlights(p: Plan) {
  const builds = p.maxConcurrentRuns > 1 ? `${p.maxConcurrentRuns} concurrent builds` : "1 build at a time";
  const grant = creditLabel(p);
  if (p.id === "free") return [creditLabel(p), projectsLabel(p), ...featureLabels(p, CORE)];
  if (p.id === "pro") return [projectsLabel(p), builds, ...featureLabels(p, ["github_sync", "sandbox"]), grant];
  if (p.id === "starter") return [projectsLabel(p), builds, ...featureLabels(p, ["custom_domains", "database", "deployments"]), grant];
  if (p.id === "business" || p.id === "unlimited") {
    return [projectsLabel(p), teamsLabel(p), builds, ...featureLabels(p, ["github_sync", "sandbox"]), grant];
  }
  return [projectsLabel(p), builds, grant, ...featureLabels(p, Object.keys(FEATURE_LABELS))];
}

const asList = (rows: (string | null)[]) => rows.filter((row): row is string => typeof row === "string");
const tsh = (amount: number) => `TSh ${amount.toLocaleString("en-TZ")}`;
const validNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const validLimit = (v: unknown) => v === null || validNumber(v);
function isCatalog(value: unknown): value is Catalog {
  if (typeof value !== "object" || !value) return false;
  const catalog = value as Catalog;
  return catalog.currency === "TZS" && typeof catalog.paymentsAvailable === "boolean" &&
    Array.isArray(catalog.plans) && catalog.plans.every((p) => p && typeof p.id === "string" &&
      typeof p.name === "string" && validNumber(p.priceTzs) && validNumber(p.initialCredits) &&
      validLimit(p.monthlyCredits) && validLimit(p.maxProjects) &&
      validNumber(p.maxConcurrentRuns) && validNumber(p.maxTeamMembers) && Array.isArray(p.features) &&
      p.features.every((feature) => typeof feature === "string") && typeof p.configured === "boolean");
}

export default function Pricing() {
  const { signedIn } = useAuth();
  const [selection, setSelection] = useState<string | null | undefined>(undefined);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogState, setCatalogState] = useState<CatalogState>("loading");
  const [attempt, setAttempt] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const plans = catalog?.plans ?? REFERENCE_PLANS;
  const starter = plans.find((p) => p.id === "starter" && p.priceTzs > 0);
  const purchaseOpen = (plan: Plan) => catalogState === "live" && catalog?.paymentsAvailable === true && plan.configured;
  const selected = selection === undefined ? (starter && purchaseOpen(starter) ? starter.id : "pro") : selection;

  useEffect(() => {
    let mounted = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 7000);
    fetch("/api/public/plans", { signal: controller.signal, headers: { Accept: "application/json" } })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || !result?.ok || !isCatalog(result.data)) throw new Error("Invalid pricing catalog");
        if (mounted) {
          setCatalog(result.data);
          setCatalogState("live");
        }
      })
      .catch(() => { if (mounted) setCatalogState("unavailable"); })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      mounted = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt]);

  const paidNotReady = catalogState === "live" &&
    (!catalog?.paymentsAvailable || !plans.some((p) => p.priceTzs > 0 && p.configured));
  const coinCheckoutOpen = catalogState === "live" && canBuyCoins(catalog);
  const allowedPartial = catalogState === "live" && !paidNotReady &&
    plans.some((p) => p.priceTzs > 0 && !p.configured);

  return (
    <div className="k-pricing">
      <header className="k-pricing-header">
        <div className="k-pricing-header-inner">
          <Link to="/" aria-label="KIKOA home">
            <img src="/kikoa/brand.webp" alt="" width={117} height={35} />
          </Link>
          <button type="button" className="k-pricing-menu" aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen} aria-controls="k-pricing-nav" onClick={() => setMenuOpen((open) => !open)}>
            <Menu size={29} strokeWidth={2.1} aria-hidden="true" />
          </button>
          <nav id="k-pricing-nav" className="k-pricing-nav" aria-label="Main navigation" hidden={!menuOpen}>
            <Link to="/build">Start Building</Link>
            <Link to="/pricing" aria-current="page" onClick={() => setMenuOpen(false)}>Pricing</Link>
            <Link to={signedIn ? "/app" : "/login"}>{signedIn ? "Studio" : "Sign in"}</Link>
          </nav>
        </div>
      </header>

      <main className="k-pricing-main">
        <div className="k-pricing-intro">
          <h1>Pricing</h1>
          <p>Monthly plans in Tanzanian shillings. Pay by mobile money with Snippe.</p>
        </div>

        <section className="k-pricing-topup" aria-labelledby="k-pricing-topup">
          <span className="k-pricing-topup-icon" aria-hidden="true"><Coins size={22} /></span>
          <div>
            <h2 id="k-pricing-topup">Buy AI Coins</h2>
            <p>{tsh(COIN_TOP_UP_PRICE_TZS)} per Coin. Top up without changing your plan.</p>
          </div>
          {coinCheckoutOpen ? <Link className="k-pricing-topup-link" to={COIN_TOP_UP_PATH}>Buy Coins <ArrowRight size={17} aria-hidden="true" /></Link>
            : <span className="k-pricing-topup-status">{catalogState === "loading" ? "Checking checkout…" : "Checkout unavailable"}</span>}
        </section>

        <div className="k-pricing-plans" aria-label="KIKOA plans">
          {plans.map((plan) => {
            const open = selected === plan.id;
            const paid = plan.priceTzs > 0;
            const buyable = paid && purchaseOpen(plan);
            const labelId = `k-pricing-plan-${plan.id}`;
            const bodyId = `${labelId}-details`;
            return (
              <article key={plan.id} className="k-pricing-card" data-open={open}>
                <h2>
                  <button className="k-pricing-trigger" type="button" id={labelId} aria-expanded={open} aria-controls={bodyId} aria-label={`${plan.name} ${tsh(plan.priceTzs)}${plan.priceTzs > 0 ? " per month" : ""}`}
                    onClick={() => setSelection(open ? null : plan.id)}>
                    <span className="k-pricing-card-title">{plan.name}</span>
                    <span className="k-pricing-card-price">{tsh(plan.priceTzs)}{plan.priceTzs > 0 && <span> / mo</span>}</span>
                    <ChevronDown className="k-pricing-chevron" size={21} strokeWidth={2.3} aria-hidden="true" />
                    {!open && <span className="k-pricing-card-summary">{asList(summary(plan)).join(" · ")}</span>}
                  </button>
                </h2>
                <div id={bodyId} role="region" aria-labelledby={labelId} hidden={!open} className="k-pricing-card-body">
                  <ul>{asList(highlights(plan)).map((label) => <li key={label}><Check size={19} strokeWidth={2.4} aria-hidden="true" /><span>{label}</span></li>)}</ul>
                  {buyable ? <Link className="k-pricing-pay" to={`/app/billing?plan=${encodeURIComponent(plan.id)}`}>
                    <span>Choose {plan.name}<small>{tsh(plan.priceTzs)} for one month · Checkout with Snippe</small></span><ArrowRight size={20} aria-hidden="true" />
                  </Link> : paid && catalogState === "live" && <p className="k-pricing-status">{catalog?.paymentsAvailable ? "This plan isn't open for checkout yet." : "Snippe checkout is currently unavailable."}</p>}
                </div>
              </article>
            );
          })}
          {catalogState === "live" && plans.length === 0 && <p>No plans are currently listed.</p>}
        </div>

        <div className="k-pricing-actions">
          <Link className="k-pricing-cta" to={signedIn ? "/app" : "/register"}>{signedIn ? "Open Studio" : "Start on Free"}</Link>
          {signedIn && <Link className="k-pricing-account-link" to="/app/billing">View billing and payment history</Link>}
        </div>

        <div className="k-pricing-note" aria-live="polite">
          {catalogState === "loading" && <p>Checking live plan availability…</p>}
          {catalogState === "unavailable" && (
            <p>Reference pricing only. Live availability could not be confirmed.{" "}
              <button type="button" onClick={() => { setCatalogState("loading"); setAttempt((count) => count + 1); }}>Check again</button>
            </p>
          )}
          {paidNotReady && <p>You can start on Free. Paid plans aren’t open for purchase yet.</p>}
          {allowedPartial && <p>Some plans are not yet open for checkout.</p>}
        </div>

        <details className="k-pricing-fineprint">
          <summary>Plan and billing notes</summary>
          <p>AI Coins are used for plans, builds, and changes. The cost is shown before each AI task. Preview, automated checks, and hosting do not use coins. Free Coins are granted once. Monthly package Coins are a grant, not a spending limit. AI use draws from your available balance with no daily or monthly Coin spending cap. Your package still controls feature access and project limits. KIKOA refunds failed AI tasks that produce nothing usable.</p>
          <p>Payments are in TZS only through Snippe (M-Pesa, Airtel Money, Mixx by Yas or Halotel). If a subscription lapses, projects are kept and Free limits apply until renewal.</p>
        </details>
        <footer className="k-pricing-footer">
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
        </footer>
      </main>
    </div>
  );
}
