import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight, ExternalLink, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import { Button, Card, ErrorNote, Input, Label, Modal, Notice, SectionTitle, Spinner, Stat, StatusBadge, Tabs, useApi } from "../../components/ui";
import { api, fmtDate, tzs } from "../../lib/api";
import { useAuth } from "../../lib/auth";

type CheckoutPlan = { id: string; name: string; priceTzs: number; configured: boolean };
type CheckoutPayment = { id: string; method: "checkout" | "mobile_money"; checkoutUrl?: string | null };

function verifiedCheckoutUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && (url.host === "snippe.me" || url.host === "api.snippe.sh") &&
      url.pathname.startsWith("/checkout/") && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export default function Billing() {
  const { data, loading, error, reload } = useApi<any>("/billing");
  const { refresh } = useAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get("plan");
  const watch = params.get("payment");
  const updateParam = (key: "plan" | "payment", value: string | null) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  }, { replace: true });
  const updateAccount = useCallback(() => { void reload(); void refresh(); }, [reload, refresh]);
  const [tab, setTab] = useState<"ledger" | "payments">("ledger");
  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorNote error={error} />;
  const e = data.entitlements; const t = data.totals;
  const balance = data.ledger[0]?.balanceAfter ?? 0;
  const requestedPlan = (data.plans as CheckoutPlan[]).find((p) => p.id === requested && p.priceTzs >= 500);
  const buyingLower = requestedPlan && requestedPlan.priceTzs < e.plan.priceTzs &&
    new Date(e.subscription?.currentPeriodEnd ?? 0).getTime() > Date.now();
  const checkoutPlan = !watch && data.paymentsAvailable && requestedPlan?.configured && !buyingLower ? requestedPlan : null;
  const startPayment = (payment: CheckoutPayment) => {
    const checkoutUrl = verifiedCheckoutUrl(payment.checkoutUrl);
    if (payment.method === "checkout" && checkoutUrl) {
      window.location.assign(checkoutUrl);
      return;
    }
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("plan");
      next.set("payment", payment.id);
      return next;
    }, { replace: true });
    void reload();
  };
  return (
    <div className="fade-in">
      <SectionTitle title="Billing & Usage" desc="Your package, AI Coin ledger and payments. Subscriptions activate only after Snippe confirms the payment on our server." />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Current package" value={e.plan.name} sub={e.state === "grace" ? "Payment overdue · grace period" : e.state === "expired" ? "Expired · Free limits apply" : e.subscription?.currentPeriodEnd ? `Expires ${fmtDate(e.subscription.currentPeriodEnd)}` : "No expiry"} />
        <Stat label="Current balance" value={balance} sub="AI Coins" />
        <Stat label="Added / consumed" value={`${t.added} / ${t.consumed}`} sub={`Refunds ${t.refunds}${t.removed ? ` · expired ${t.removed}` : ""}`} />
        <Stat label="AI tokens · 30 days" value={(Number(data.tokens.input) + Number(data.tokens.output)).toLocaleString()} sub={`${data.tokens.calls} model calls`} />
      </div>
      {e.subscription?.cancelAtPeriodEnd || e.subscription?.scheduledPlanId ? (
        <div className="mt-3"><Notice tone="warn">At the end of this period your package changes to {e.subscription.scheduledPlanId ?? "Free"}. <button className="text-cyan" onClick={async () => { await api.post("/billing/change", { action: "undo" }); reload(); }}>Keep current package</button></Notice></div>
      ) : e.plan.id !== "free" && (
        <div className="mt-3 flex flex-wrap gap-2 text-[13px]">
          <Button size="sm" variant="ghost" onClick={async () => { if (confirm("Switch to Free at the end of the current period? Your projects are kept.")) { await api.post("/billing/change", { action: "cancel" }); reload(); } }}>Cancel at period end</Button>
        </div>
      )}
      {watch && <PaymentWatcher key={watch} id={watch} onApplied={updateAccount} onDone={() => { updateParam("payment", null); updateAccount(); }} />}
      {requested && !watch && !checkoutPlan && (
        <div className="mt-4"><Notice tone="warn">
          {buyingLower ? "Your current plan is still active. Choose a lower plan when your current period ends."
            : !data.paymentsAvailable ? "Snippe checkout is currently unavailable."
            : "This plan isn't open for checkout yet."}{" "}
          <Link to="/pricing" className="text-cyan underline">Back to Pricing</Link>
        </Notice></div>
      )}
      <Card className="mt-6 flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <div><h2 className="font-semibold">Compare or renew a plan</h2><p className="mt-1 text-sm text-muted">View current prices, allowances and payment availability.</p></div>
        <Link to="/pricing" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue px-4 text-sm font-semibold text-white hover:bg-blue-600">View Pricing <ArrowRight size={16} aria-hidden="true" /></Link>
      </Card>

      <Tabs className="mt-8" value={tab} onChange={setTab} tabs={[{ id: "ledger", label: "AI Coin ledger" }, { id: "payments", label: "Payment history" }]} />
      <Card className="mt-3 overflow-x-auto">
        {tab === "ledger" ? (
          data.ledger.length === 0 ? <p className="p-4 text-muted text-sm">No transactions.</p> : (
            <table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">When</th><th className="font-normal">Type</th><th className="font-normal">Description</th><th className="font-normal">Project</th><th className="font-normal text-right">Amount</th><th className="font-normal text-right pr-3">Balance</th></tr></thead>
              <tbody>{data.ledger.map((x: any) => (
                <tr key={x.id} className="border-t border-line"><td className="p-3 whitespace-nowrap text-muted">{fmtDate(x.createdAt)}</td><td>{x.type.replace(/_/g, " ")}</td><td className="max-w-72 truncate">{x.reason}</td><td className="text-muted">{x.projectName ?? "—"}</td>
                  <td className={`text-right font-mono ${x.amount < 0 ? "text-bad" : "text-ok"}`}>{x.amount > 0 ? "+" : ""}{x.amount}</td><td className="text-right font-mono pr-3">{x.balanceAfter}</td></tr>))}</tbody></table>
          )
        ) : data.payments.length === 0 ? <p className="p-4 text-muted text-sm">No payments yet.</p> : (
          <table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">When</th><th className="font-normal">Package</th><th className="font-normal">Method</th><th className="font-normal">Amount</th><th className="font-normal">Status</th><th className="font-normal pr-3">Reference</th></tr></thead>
            <tbody>{data.payments.map((p: any) => (
              <tr key={p.id} className="border-t border-line"><td className="p-3 whitespace-nowrap text-muted">{fmtDate(p.createdAt)}</td><td>{p.planId} <span className="text-subtle">· {p.purpose}</span></td><td>{p.method === "mobile_money" ? `Mobile money ${p.phoneMasked ?? ""}` : "Hosted checkout"}{p.channelProvider ? ` · ${p.channelProvider}` : ""}</td>
                <td>{tzs(p.amount)}</td><td><StatusBadge status={p.status} />{p.failureReason && <p className="text-[12px] text-bad">{p.failureReason}</p>}{["created", "pending"].includes(p.status) && <button className="text-[12px] text-cyan block" onClick={() => updateParam("payment", p.id)}>Check status</button>}</td>
                <td className="pr-3 font-mono text-[12px] text-subtle">{p.providerReference?.slice(0, 18) ?? "—"}</td></tr>))}</tbody></table>
        )}
      </Card>
      {checkoutPlan && <Checkout key={checkoutPlan.id} plan={checkoutPlan} onClose={() => updateParam("plan", null)} onStarted={startPayment} />}
    </div>
  );
}

function Checkout({ plan, onClose, onStarted }: { plan: CheckoutPlan; onClose: () => void; onStarted: (p: CheckoutPayment) => void }) {
  const [method, setMethod] = useState<"mobile_money" | "checkout">("checkout");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);
  return (
    <Modal open onClose={() => { if (!locked.current) onClose(); }} title={`${plan.name} checkout`}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        if (locked.current) return;
        locked.current = true;
        setError(null);
        setBusy(true);
        try {
          const p = await api.post<CheckoutPayment>("/billing/checkout", {
            planId: plan.id, method, ...(method === "mobile_money" ? { phone: phone.trim() } : {}),
          });
          if (p.method === "checkout" && !verifiedCheckoutUrl(p.checkoutUrl)) {
            setError("The Snippe checkout link isn't available. Check the payment status in Billing before trying again.");
            return;
          }
          onStarted(p);
        } catch (err) { setError((err as Error).message); }
        finally { setBusy(false); locked.current = false; }
      }}>
        <div className="rounded-xl border border-cyan/30 bg-cyan/8 p-4">
          <div className="flex items-center justify-between gap-3">
            <div><p className="text-xs font-semibold uppercase tracking-widest text-cyan">One month · TZS</p><p className="mt-1 text-2xl font-bold tracking-tight">{tzs(plan.priceTzs)}</p></div>
            <ShieldCheck className="size-6 text-cyan" aria-hidden="true" />
          </div>
          <p className="mt-2 text-sm text-muted">Your plan activates only after Snippe confirms the payment.</p>
        </div>
        {error && <div role="alert"><Notice tone="bad">{error}</Notice></div>}
        {method === "checkout" ? (
          <p className="text-sm text-muted">Continue to Snippe to choose your mobile money provider and approve the payment.</p>
        ) : (
          <label className="block"><Label hint="Enter a Tanzanian mobile number">Mobile money number</Label><Input type="tel" autoComplete="tel" required maxLength={20} placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
        )}
        <Button type="submit" className="w-full" loading={busy}>
          {method === "checkout" ? <><ExternalLink size={16} aria-hidden="true" /> Continue to Snippe</> : <><Smartphone size={16} aria-hidden="true" /> Send payment prompt</>}
        </Button>
        <button type="button" disabled={busy} className="mx-auto block min-h-9 text-sm font-medium text-cyan underline underline-offset-4 disabled:opacity-60"
          onClick={() => { setError(null); setMethod(method === "checkout" ? "mobile_money" : "checkout"); }}>
          {method === "checkout" ? "Send a mobile money prompt instead" : "Use Snippe's checkout page instead"}
        </button>
      </form>
    </Modal>
  );
}

function PaymentWatcher({ id, onDone, onApplied }: { id: string; onDone: () => void; onApplied: () => void }) {
  const [p, setP] = useState<any>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let stop = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try { const r = await api.get(`/billing/payments/${id}`); if (stop) return; setP(r); if (["completed", "failed", "voided", "expired"].includes(r.status) && (r.status !== "completed" || r.appliedAt)) { if (r.appliedAt) onApplied(); return; } } catch { /* retry */ }
      if (!stop) retry = setTimeout(() => setN((x) => x + 1), 6000);
    };
    tick();
    return () => { stop = true; clearTimeout(retry); };
  }, [id, n, onApplied]);
  if (!p) return <Spinner label="Checking payment status…" />;
  const final = ["completed", "failed", "voided", "expired"].includes(p.status);
  return (
    <div className="mt-4">
      <Notice tone={p.status === "completed" ? "ok" : final ? "bad" : "info"}>
        {p.status === "completed" ? (p.appliedAt ? "Payment confirmed. Your package is active." : "Payment confirmed — activating your package…")
          : final ? <>Payment {p.status}. {p.failureReason} You can choose a plan again on <Link to="/pricing" className="underline">Pricing</Link>.</>
          : <span className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" />Waiting for confirmation from Snippe. {p.method === "mobile_money" ? `Approve the prompt on your phone${p.phoneMasked ? ` (${p.phoneMasked})` : ""}.` : verifiedCheckoutUrl(p.checkoutUrl) ? <a href={verifiedCheckoutUrl(p.checkoutUrl)!} className="underline">Open Snippe checkout</a> : "Check your payment before trying again."}</span>}
        {final && <button className="ml-2 text-cyan" onClick={onDone}>Dismiss</button>}
      </Notice>
    </div>
  );
}
