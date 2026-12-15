export type EntryPricing = { plan: number; build: number };
export const currentEntryQuote = (pricing: EntryPricing, planOnly: boolean) =>
  planOnly ? pricing.plan : pricing.plan + pricing.build;

export function fitsEntryQuote(approved: unknown, current: number) {
  return typeof approved === "number" && Number.isSafeInteger(approved)
    && approved >= 0 && Number.isSafeInteger(current) && current >= 0 && approved >= current;
}
