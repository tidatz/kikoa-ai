export type PaymentState = {status: string; appliedAt?: string | null};
export function paymentFinal(p: PaymentState) {
  return ["failed","expired","voided"].includes(p.status) || (p.status==="completed" && !!p.appliedAt);
}
export function paymentNeedsCheck(p: PaymentState) {
  return ["created","pending","completed"].includes(p.status) && !paymentFinal(p);
}
export const validPaymentId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
export function stopChecking(attempts: number, errors: number, elapsed: number) {
  return attempts >= 20 || errors >= 3 || elapsed >= 120000;
}
