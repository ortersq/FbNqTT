export interface SymbolPreset {
  symbol: string;
  label: string;
  asset: string;
}

export const DEFAULT_MONITORED_SYMBOLS = ['XAUUSDT', 'BTCUSDT', 'ETHUSDT'] as const;

export const MAX_MONITORED_SYMBOLS = 8;

export const PRESET_SYMBOLS: SymbolPreset[] = [
  { symbol: 'XAUUSDT', label: '黄金永续', asset: 'XAU' },
  { symbol: 'BTCUSDT', label: '比特币', asset: 'BTC' },
  { symbol: 'ETHUSDT', label: '以太坊', asset: 'ETH' },
  { symbol: 'SOLUSDT', label: 'Solana', asset: 'SOL' },
  { symbol: 'BNBUSDT', label: 'BNB', asset: 'BNB' },
  { symbol: 'XRPUSDT', label: 'Ripple', asset: 'XRP' },
  { symbol: 'DOGEUSDT', label: 'Dogecoin', asset: 'DOGE' },
];

const SYMBOL_REGEX = /^[A-Z0-9]{2,15}USDT$/;

export function isValidUsdtSymbol(raw: string): boolean {
  const cleaned = raw.trim().toUpperCase();
  return SYMBOL_REGEX.test(cleaned);
}

export function normalizeSymbol(raw: string): string | null {
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed || !/^[A-Z0-9\-_/ ]+$/.test(trimmed)) return null;
  const cleaned = trimmed.replace(/[\-_/ ]/g, '');
  if (!cleaned) return null;
  const withQuote = cleaned.endsWith('USDT') ? cleaned : `${cleaned}USDT`;
  return SYMBOL_REGEX.test(withQuote) ? withQuote : null;
}

export function normalizeSymbolList(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) {
    return [...DEFAULT_MONITORED_SYMBOLS];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const norm = normalizeSymbol(item);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
      if (out.length >= MAX_MONITORED_SYMBOLS) break;
    }
  }
  return out.length > 0 ? out : [...DEFAULT_MONITORED_SYMBOLS];
}

export function getAssetUnit(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.endsWith('USDT') && upper.length > 4) {
    return upper.slice(0, -4);
  }
  return upper || 'XAU';
}

export function getSymbolLabel(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  const preset = PRESET_SYMBOLS.find((p) => p.symbol === upper);
  return preset ? preset.label : `${getAssetUnit(upper)} 永续`;
}

export function getPriceDecimals(price: number): number {
  const abs = Math.abs(price);
  if (!Number.isFinite(abs) || abs === 0) return 2;
  if (abs >= 100) return 2;
  if (abs >= 10) return 3;
  if (abs >= 1) return 4;
  return 5;
}

export function roundSymbolPrice(price: number, referencePrice?: number): number {
  if (!Number.isFinite(price)) return 0;
  const decimals = getPriceDecimals(referencePrice ?? price);
  const factor = Math.pow(10, decimals);
  return Math.round(price * factor) / factor;
}

export function formatSymbolPrice(
  price: number | null | undefined,
  compact = false
): string {
  if (price === null || price === undefined || !Number.isFinite(price) || price <= 0) {
    return '--';
  }
  const decimals = compact && price >= 100 ? 1 : getPriceDecimals(price);
  return `$${price.toFixed(decimals)}`;
}
