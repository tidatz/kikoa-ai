import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight, Coins, ExternalLink, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import { Button, Card, ErrorNote, Input, Label, Modal, Notice, SectionTitle, Spinner, Stat, StatusBadge, Tabs, useApi } from "../../components/ui";
import { readEntry } from "../../lib/entry-draft";
import { paymentFinal, paymentNeedsCheck, stopChecking, validPaymentId } from "../../lib/payment-watch";
import { api, fmtDate, tzs } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { canBuyCoins, COIN_TOP_UP_MAX, COIN_TOP_UP_MIN, COIN_TOP_UP_PATH, COIN_TOP_UP_PRICE_TZS, parseCoinQuantity } from "../../lib/coin-top-up";

type CheckoutPlan = { id: string; name: string; priceTzs: number; configured: boolean };
type CheckoutPayment = { id: string; method: "checkout" | "mobile_money"; checkoutUrl?: string | null };

const coinCount = (n: number) => `${n.toLocaleString("en-TZ")} AI Coin${n === 1 ? "" : "s"}`;
const isTopUp = (p: {purpose?: string; coinQuantity?: number | null}) => p.purpose === "coin_topup" || (typeof p.coinQuantity === "number" && p.coinQuantity > 0);
const coinPurchaseLabel = (p: {coinQuantity?: number | null}) => typeof p.coinQuantity === "number" && p.coinQuantity > 0 ? coinCount(p.coinQuantity) : "AI Coins";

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
  const coinRequested = params.get("coins") === "1";
  const watch = params.get("payment");
  const updateParam = (key: "plan" | "coins" | "payment", value: string | null) => setParams((current) => {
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
  const balance = data.balance ?? data.ledger[0]?.balanceAfter ?? 0;
  const requestedPlan = (data.plans as CheckoutPlan[]).find((p) => p.id === requested && p.priceTzs >= 500);
  const buyingLower = requestedPlan && requestedPlan.priceTzs < e.plan.priceTzs &&
    new Date(e.subscription?.currentPeriodEnd ?? 0).getTime() > Date.now();
  const topUpOpen = canBuyCoins(data);
  const checkoutPlan = !watch && !coinRequested && data.paymentsAvailable && requestedPlan?.configured && !buyingLower ? requestedPlan : null;
  const startPayment = (payment: CheckoutPayment) => {
    const checkoutUrl = verifiedCheckoutUrl(payment.checkoutUrl);
    if (payment.method === "checkout" && checkoutUrl) {
      window.location.assign(checkoutUrl);
      return;
    }
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("plan");
      next.delete("coins");
      next.set("payment", payment.id);
      return next;
    }, { replace: true });
    void reload();
  };
  return (
    <div className="fade-in">
      <SectionTitle title="Billing & Usage" desc="Manage your package, buy AI Coins and check payments. Purchases apply after Snippe confirms payment." />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Current package" value={e.plan.name} sub={e.state === "grace" ? "Payment overdue · grace period" : e.state === "expired" ? "Expired · Free features apply" : e.subscription?.currentPeriodEnd ? `Expires ${fmtDate(e.subscription.currentPeriodEnd)}` : "No expiry"} />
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
      {watch && <PaymentWatcher key={watch} id={watch} onApplied={updateAccount} onDone={() => { updateParam("payment", null); setTab("payments"); updateAccount(); }} />}
      {requested && !watch && !coinRequested && !checkoutPlan && (
        <div className="mt-4"><Notice tone="warn">
          {buyingLower ? "Your current plan is still active. Choose a lower plan when your current period ends."
            : !data.paymentsAvailable ? "Snippe checkout is currently unavailable."
            : "This plan isn't open for checkout yet."}{" "}
          <Link to="/pricing" className="text-cyan underline">Back to Pricing</Link>
        </Notice></div>
      )}
      <Card className="mt-6 flex flex-wrap items-center gap-4 border-cyan/30 bg-cyan/5 p-4 sm:p-5">
        <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-cyan/10 text-cyan"><Coins size={22} aria-hidden="true" /></div>
        <div className="min-w-40 flex-1"><h2 className="font-semibold">Buy AI Coins</h2><p className="mt-1 text-sm text-muted">TSh {COIN_TOP_UP_PRICE_TZS.toLocaleString("en-TZ")} per Coin. A one-time payment that does not change your package.</p></div>
        {topUpOpen && !watch
          ? <Link to={COIN_TOP_UP_PATH} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-cyan px-4 text-sm font-semibold text-navy-950 hover:bg-cyan/85">Buy Coins <ArrowRight size={16} aria-hidden="true" /></Link>
          : <span className="text-sm text-muted">{watch ? "Check your current payment first." : "Snippe checkout unavailable."}</span>}
      </Card>
      {coinRequested && !watch && !topUpOpen && <div className="mt-4"><Notice tone="warn">Coin checkout is currently unavailable. No payment has been started.</Notice></div>}

      <Card className="mt-3 flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <div><h2 className="font-semibold">Compare or renew a plan</h2><p className="mt-1 text-sm text-muted">View current prices, monthly Coin grants and available features.</p></div>
        <Link to="/pricing" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue px-4 text-sm font-semibold text-white hover:bg-blue-600">View Pricing <ArrowRight size={16} aria-hidden="true" /></Link>
      </Card>

      <Tabs className="mt-8" value={tab} onChange={setTab} tabs={[{ id: "ledger", label: "AI Coin ledger" }, { id: "payments", label: "Payment history" }]} />
      <Card className="mt-3 overflow-x-auto">
        {tab === "ledger" ? (
          data.ledger.length === 0 ? <p className="p-4 text-muted text-sm">No transactions.</p> : (
            <table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">When</th><th className="font-normal">Type</th><th className="font-normal">Description</th><th className="font-normal">Project</th><th className="font-normal text-right">Amount</th><th className="font-normal text-right pr-3">Balance</th></tr></thead>
              <tbody>{data.ledger.map((x: any) => (
                <tr key={x.id} className="border-t border-line"><td className="p-3 whitespace-nowrap text-muted">{fmtDate(x.createdAt)}</td><td>{x.type === "topup_grant" ? "Coin purchase" : x.type.replace(/_/g, " ")}</td><td className="max-w-72 truncate">{x.reason}</td><td className="text-muted">{x.projectName ?? "—"}</td>
                  <td className={`text-right font-mono ${x.amount < 0 ? "text-bad" : "text-ok"}`}>{x.amount > 0 ? "+" : ""}{x.amount}</td><td className="text-right font-mono pr-3">{x.balanceAfter}</td></tr>))}</tbody></table>
          )
        ) : data.payments.length === 0 ? <p className="p-4 text-muted text-sm">No payments yet.</p> : (
          <table className="w-full text-sm"><thead className="text-left text-subtle text-[12px]"><tr><th className="p-3 font-normal">When</th><th className="font-normal">Purchase</th><th className="font-normal">Method</th><th className="font-normal">Amount</th><th className="font-normal">Status</th><th className="font-normal pr-3">Reference</th></tr></thead>
            <tbody>{data.payments.map((p: any) => (
              <tr key={p.id} className="border-t border-line"><td className="p-3 whitespace-nowrap text-muted">{fmtDate(p.createdAt)}</td><td>{isTopUp(p) ? coinPurchaseLabel(p) : <>{p.planId} <span className="text-subtle">· {p.purpose}</span></>}</td><td>{p.method === "mobile_money" ? `Mobile money ${p.phoneMasked ?? ""}` : "Hosted checkout"}{p.channelProvider ? ` · ${p.channelProvider}` : ""}</td>
                <td>{tzs(p.amount)}</td><td><StatusBadge status={p.status} />{p.failureReason && <p className="text-[12px] text-bad">{p.failureReason}</p>}{paymentNeedsCheck(p) && <button className="text-[12px] text-cyan block" onClick={() => updateParam("payment", p.id)}>Check status</button>}</td>
                <td className="pr-3 font-mono text-[12px] text-subtle">{p.providerReference?.slice(0, 18) ?? "—"}</td></tr>))}</tbody></table>
        )}
      </Card>
      {checkoutPlan && <Checkout key={checkoutPlan.id} plan={checkoutPlan} onClose={() => updateParam("plan", null)} onStarted={startPayment} />}
      {coinRequested && topUpOpen && !watch && <CoinsCheckout onClose={() => updateParam("coins", null)} onStarted={startPayment} />}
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

function CoinsCheckout({ onClose, onStarted }: { onClose: () => void; onStarted: (p: CheckoutPayment) => void }) {
  const [input, setInput] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);
  const quantity = parseCoinQuantity(input);
  const unit = COIN_TOP_UP_PRICE_TZS;
  return (
    <Modal open title="Buy AI Coins" onClose={() => { if (!locked.current) onClose(); }}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        if (quantity == null || locked.current) return;
        locked.current = true;
        setError(null);
        setBusy(true);
        try {
          const p = await api.post<CheckoutPayment>("/billing/coins/checkout", { quantity, method: "checkout" });
          if (p.method !== "checkout" || !verifiedCheckoutUrl(p.checkoutUrl)) {
            setError("The Snippe checkout link isn't available. Check Billing before trying again.");
            return;
          }
          onStarted(p);
        } catch (err) { setError((err as Error).message); }
        finally { locked.current = false; setBusy(false); }
      }}>
        <p className="text-sm text-muted">One-time purchase. Coins are added to your balance after Snippe confirms your payment. Your package and its features stay the same.</p>
        <label className="block"><Label>How many AI Coins?</Label>
          <Input type="text" inputMode="numeric" autoComplete="off" required maxLength={4} pattern="[0-9]{1,4}"
            disabled={busy} value={input} onChange={(e) => setInput(e.target.value)} aria-describedby="coin-purchase-quantity-note" />
        </label>
        <p id="coin-purchase-quantity-note" className="text-[13px] text-muted">Choose {COIN_TOP_UP_MIN} to {COIN_TOP_UP_MAX.toLocaleString("en-TZ")} per purchase.</p>
        <div className="flex flex-wrap gap-2" aria-label="Quick quantities">
          {[1, 5, 10, 25].map((n) => <Button key={n} type="button" variant={quantity === n ? "primary" : "outline"} size="sm" disabled={busy}
            aria-pressed={quantity === n} onClick={() => setInput(String(n))}>{n}</Button>)}
        </div>
        <div className="flex items-center justify-between gap-3 rounded-xl border border-cyan/30 bg-cyan/8 p-4" aria-live="polite">
          <div><p className="text-xs font-semibold uppercase tracking-widest text-cyan">Total</p>
            <p className="mt-1 text-2xl font-bold tracking-tight">{quantity == null ? "—" : `TSh ${(quantity * unit).toLocaleString("en-TZ")}`}</p>
            <p className="mt-1 text-sm text-muted">{quantity == null ? "Enter a valid quantity" : `${coinCount(quantity)} × TSh ${unit.toLocaleString("en-TZ")}`}</p>
          </div><ShieldCheck size={25} className="shrink-0 text-cyan" aria-hidden="true" />
        </div>
        {error && <div role="alert"><Notice tone="bad">{error}</Notice></div>}
        <Button type="submit" className="w-full" loading={busy} disabled={quantity == null}><ExternalLink size={16} aria-hidden="true" /> Continue to Snippe</Button>
      </form>
    </Modal>
  );
}

function PaymentWatcher({ id, onDone, onApplied }: { id: string; onDone: () => void; onApplied: () => void }) {
  const { me } = useAuth();
  const draft = readEntry();
  const [p, setP] = useState<any>(null);
  const [cycle, setCycle] = useState(0);
  const [paused, setPaused] = useState(false);
  const valid = validPaymentId(id);
  useEffect(() => {
    if (!valid) return;
    let cancelled = false, attempts = 0, errors = 0;
    const start = Date.now();
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const deadline = setTimeout(() => {
      controller.abort();
      clearTimeout(retry);
      setPaused(true);
    },120000);
    async function tick() {
      if (cancelled || controller.signal.aborted) return;
      attempts++;
      try {
        const r = await api.get("/billing/payments/"+id, controller.signal);
        if (cancelled || controller.signal.aborted) return;
        if (r?.id !== id || (!paymentFinal(r) && !paymentNeedsCheck(r))) throw new Error("Invalid payment response");
        errors = 0;
        setP(r);
        if (paymentFinal(r)) {
          clearTimeout(deadline);
          if (r.status==="completed" && r.appliedAt) onApplied();
          return;
        }
      } catch {
        if (cancelled || controller.signal.aborted) return;
        errors++;
      }
      if (stopChecking(attempts,errors,Date.now()-start)) {
        clearTimeout(deadline);
        setPaused(true);
      } else retry = setTimeout(tick,6000);
    }
    void tick();
    return () => { cancelled=true; controller.abort(); clearTimeout(retry); clearTimeout(deadline); };
  },[id,valid,cycle,onApplied]);
  const close = <button className="underline" onClick={onDone}>View payment history</button>;
  if (!valid) return <Notice tone="warn">This payment link is invalid. {close}</Notice>;
  if (paused) return <Notice tone="warn">
    <div role="status" className="break-all">Automatic checks paused. This does not cancel the payment. If money was deducted, do not pay again. Keep this ID for support: {id}</div>
    <div className="flex flex-wrap gap-4 mt-2"><button className="underline" onClick={()=>{setPaused(false); setCycle(x=>x+1);}}>Check again</button>{close}</div>
  </Notice>;
  if (!p) return <div><Spinner label="Checking payment status…" />{close}</div>;
  const final = paymentFinal(p);
  const topUp = isTopUp(p);
  return (
    <div className="mt-4">
      <Notice tone={p.status === "completed" && p.appliedAt ? "ok" : final ? "bad" : "info"}>
        {p.status === "completed" ? (p.appliedAt ? topUp ? `Payment confirmed. ${coinPurchaseLabel(p)} added to your balance.` : "Payment confirmed. Your package is active." : topUp ? "Payment confirmed. Adding Coins to your balance…" : "Payment confirmed. Activating your package…")
          : final ? <>Payment {p.status}. {p.failureReason} {topUp ? <Link to={COIN_TOP_UP_PATH} className="underline">Try buying Coins again</Link> : <>You can choose a plan again on <Link to="/pricing" className="underline">Pricing</Link>.</>}</>
          : <span className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" />Waiting for confirmation from Snippe. {p.method === "mobile_money" ? `Approve the prompt on your phone${p.phoneMasked ? ` (${p.phoneMasked})` : ""}.` : verifiedCheckoutUrl(p.checkoutUrl) ? <a href={verifiedCheckoutUrl(p.checkoutUrl)!} className="underline">Open Snippe checkout</a> : "Check your payment before trying again."}</span>}
        {!final && <div className="mt-2">{close}</div>}
        {p.appliedAt && p.status==="completed" && draft?.pending && me?.user.id && draft.ownerId===me.user.id &&
          <Link className="block underline mt-2" to="/build">Return to your saved draft</Link>}
        {final && <button className="ml-2 text-cyan" onClick={onDone}>Dismiss</button>}
      </Notice>
    </div>
  );
}
