// Only use metadata read over the merchant-authenticated session API.
export function matchesReservedCheckout(
  session: {reference?: unknown; metadata?: Record<string,unknown> | null},
  reference: string,
  payment: {id:string; purpose:string; planId:string|null; coinQuantity:number|null},
) {
  const meta = session.metadata;
  if (!meta || session.reference !== reference || meta.kikoa_payment_id !== payment.id) return false;
  if (payment.purpose==="coin_topup") return meta.purchase_type==="coin_topup" &&
    payment.coinQuantity!==null && String(meta.coin_quantity)===String(payment.coinQuantity);
  return !!payment.planId && meta.plan===payment.planId && meta.purchase_type==null;
}
