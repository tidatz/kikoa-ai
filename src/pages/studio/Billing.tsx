import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Smartphone, ExternalLink, Loader2 } from "lucide-react";
import { Button, Card, ErrorNote, Input, Label, Modal, Notice, SectionTitle, Spinner, Stat, StatusBadge, Tabs, useApi, useToast } from "../../components/ui";
import PlanCards, { FAIR_USE } from "../../components/PlanCards";
import { api, fmtDate, tzs } from "../../lib/api";
import { useAuth } from "../../lib/auth";

export default function Billing() {
  const { data, loading, error, reload } = useApi<any>("/billing");
  const { refresh } = useAuth();
  const [params, setParams] = useSearchParams();
  const [buy, setBuy] = useState<any>(null);
  const [watch, setWatch] = useState<string | null>(params.get("payment"));
  const [tab, setTab] = useState<"ledger" | "payments">("ledger");
  const toast = useToast();
  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorNote error={error} />;
  const e = data.entitlements; const t = data.totals;
  const balance = data.ledger[0]?.balanceAfter ?? 0;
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
      {watch && <PaymentWatcher id={watch} onDone={() => { setWatch(null); params.delete("payment"); setParams(params); reload(); refresh(); }} />}

      <h2 className="font-semibold mt-8 mb-3">Packages</h2>
      {!data.paymentsAvailable && <div className="mb-3"><Notice tone="warn">Online payments are not enabled yet — the Snippe integration is awaiting configuration by KIKOA. You can keep using the Free package.</Notice></div>}
      <PlanCards plans={data.plans} currentId={e.plan.id} paymentsAvailable={data.paymentsAvailable} onChoose={(p: any) => setBuy(p)} />
      <p className="text-[13px] text-muted mt-3">{FAIR_USE} You can schedule a return to Free. To buy a lower paid package, wait until your current period ends. An upgrade starts a new monthly period after Snippe confirms payment.</p>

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
                <td>{tzs(p.amount)}</td><td><StatusBadge status={p.status} />{p.failureReason && <p className="text-[12px] text-bad">{p.failureReason}</p>}{p.status === "pending" && <button className="text-[12px] text-cyan block" onClick={() => setWatch(p.id)}>Check status</button>}</td>
                <td className="pr-3 font-mono text-[12px] text-subtle">{p.providerReference?.slice(0, 18) ?? "—"}</td></tr>))}</tbody></table>
        )}
      </Card>
      <Checkout plan={buy} onClose={() => setBuy(null)} onStarted={(p: any) => { setBuy(null); reload(); if (p.method === "checkout" && p.checkoutUrl) window.location.href = p.checkoutUrl; else setWatch(p.id); }} toast={toast} />
    </div>
  );
}

function Checkout({ plan, onClose, onStarted, toast }: any) {
  const [method, setMethod] = useState<"mobile_money" | "checkout">("mobile_money");
  const [phone, setPhone] = useState(""); const [first, setFirst] = useState(""); const [last, setLast] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={!!plan} onClose={onClose} title={plan ? `${plan.name} · ${tzs(plan.priceTzs)} / month` : ""}>
      {plan && (
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try { onStarted(await api.post("/billing/checkout", { planId: plan.id, method, phone: method === "mobile_money" ? phone : undefined, firstName: first || undefined, lastName: last || undefined })); }
          catch (err) { toast("bad", (err as Error).message); } finally { setBusy(false); }
        }}>
          <div className="grid grid-cols-2 gap-2">
            {([["mobile_money", "Mobile money push", Smartphone], ["checkout", "Snippe checkout page", ExternalLink]] as const).map(([k, l, Icon]) => (
              <button type="button" key={k} onClick={() => setMethod(k)} className={`rounded-lg border p-3 text-left text-sm ${method === k ? "border-blue bg-blue/10" : "border-line"}`}><Icon className="size-4 text-cyan mb-1" />{l}</button>
            ))}
          </div>
          {method === "mobile_money" ? (<>
            <label className="block"><Label hint="M-Pesa, Airtel Money, Mixx by Yas or Halotel">Mobile number</Label><Input required inputMode="tel" placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
            <div className="grid grid-cols-2 gap-2"><label><Label>First name</Label><Input required value={first} onChange={(e) => setFirst(e.target.value)} /></label><label><Label>Last name</Label><Input required value={last} onChange={(e) => setLast(e.target.value)} /></label></div>
            <p className="text-[13px] text-muted">You'll get a prompt on your phone. Enter your mobile money PIN there — KIKOA never sees it.</p>
          </>) : <p className="text-[13px] text-muted">You'll be taken to Snippe's secure checkout page and brought back here afterwards. Your package activates when Snippe confirms the payment.</p>}
          <Button type="submit" className="w-full" loading={busy}>Pay {tzs(plan.priceTzs)}</Button>
        </form>
      )}
    </Modal>
  );
}

function PaymentWatcher({ id, onDone }: { id: string; onDone: () => void }) {
  const [p, setP] = useState<any>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try { const r = await api.get(`/billing/payments/${id}`); if (stop) return; setP(r); if (["completed", "failed", "voided", "expired"].includes(r.status) && (r.status !== "completed" || r.appliedAt)) return; } catch { /* retry */ }
      if (!stop) setTimeout(() => setN((x) => x + 1), 6000);
    };
    tick();
    return () => { stop = true; };
  }, [id, n]);
  if (!p) return null;
  const final = ["completed", "failed", "voided", "expired"].includes(p.status);
  return (
    <div className="mt-4">
      <Notice tone={p.status === "completed" ? "ok" : final ? "bad" : "info"}>
        {p.status === "completed" ? (p.appliedAt ? "Payment confirmed. Your package is active." : "Payment confirmed — activating your package…")
          : final ? <>Payment {p.status}. {p.failureReason} You can try again below.</>
          : <span className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" />Waiting for confirmation from Snippe. Approve the prompt on your phone{p.phoneMasked ? ` (${p.phoneMasked})` : ""}.</span>}
        {final && <button className="ml-2 text-cyan" onClick={onDone}>Dismiss</button>}
      </Notice>
    </div>
  );
}
