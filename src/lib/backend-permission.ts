// Only structured, persisted plan fields drive permission requests. Chat prose has no authority.
type Plan = {
  status?: string;
  requirements?: { data?: { persistenceRequired?: boolean }; auth?: { required?: boolean }; payments?: { required?: boolean } } | null;
  architecture?: { techProfile?: string; database?: { required?: boolean } } | null;
};
export function backendReasons(plan?: Plan | null) {
  if (!plan?.architecture || !["draft", "approved"].includes(plan.status ?? "")) return [];
  const r = plan.requirements;
  const reasons: ("records" | "accounts" | "payments")[] = [];
  if (r?.data?.persistenceRequired === true || plan.architecture.database?.required === true) reasons.push("records");
  if (r?.auth?.required === true) reasons.push("accounts");
  if (r?.payments?.required === true) reasons.push("payments");
  if (!reasons.length && plan.architecture.techProfile === "static-supabase") reasons.push("records");
  return reasons;
}
