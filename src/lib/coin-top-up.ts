export const COIN_TOP_UP_PATH = "/app/billing?coins=1";
export const COIN_TOP_UP_PRICE_TZS = 1_000;
export const COIN_TOP_UP_MIN = 1;
export const COIN_TOP_UP_MAX = 1_000;

type CoinCatalog = { paymentsAvailable?: boolean; coinTopUpPriceTzs?: number | null; coinTopUpAvailable?: boolean };
export const canBuyCoins = (catalog: CoinCatalog | null | undefined) =>
  catalog?.paymentsAvailable === true && catalog.coinTopUpPriceTzs === COIN_TOP_UP_PRICE_TZS && catalog.coinTopUpAvailable !== false;

export function parseCoinQuantity(value: string) {
  if (!/^\d{1,4}$/.test(value)) return null;
  const quantity = Number(value);
  return quantity >= COIN_TOP_UP_MIN && quantity <= COIN_TOP_UP_MAX ? quantity : null;
}
