import { Link } from "react-router";
import PublicLayout from "../components/PublicLayout";
import PlanCards, { FAIR_USE } from "../components/PlanCards";
import { Notice, Spinner, useApi } from "../components/ui";

export default function Pricing() {
  const { data, loading, error } = useApi<any>("/public/plans");
  return (
    <PublicLayout>
      <section className="mx-auto max-w-7xl px-4 sm:px-6 py-14">
        <h1 className="text-3xl sm:text-4xl font-semibold">Packages</h1>
        <p className="text-muted mt-2 max-w-2xl">Monthly packages billed in Tanzanian Shillings through Snippe — M-Pesa, Airtel Money, Mixx by Yas and Halotel. Start on Free and upgrade any time.</p>
        <div className="mt-8">
          {loading ? <Spinner /> : error ? <Notice tone="bad">{error}</Notice> : <PlanCards plans={data.plans} />}
        </div>
        <div className="mt-6 grid gap-3 max-w-3xl">
          <Notice tone="info">{FAIR_USE}</Notice>
          <Notice tone="info">AI Coins pay for AI work (planning, building, changes). The coin cost is shown before every task; failed tasks are refunded. Previews, automated checks and hosting do not use coins. Free package coins are a one-time grant and do not reset monthly.</Notice>
          <Notice tone="info">Payments are in TZS only. If your subscription lapses your projects are kept — the Free package limits simply apply until you renew.</Notice>
        </div>
        <div className="mt-8"><Link to="/register" className="h-11 px-6 inline-flex items-center rounded-lg bg-blue hover:bg-blue-600 font-medium">Start on Free</Link></div>
      </section>
    </PublicLayout>
  );
}
