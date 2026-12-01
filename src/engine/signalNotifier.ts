import {
  BotEvent,
  BotLiveState,
  Signal,
  TelegramNotificationPayload,
} from '../types/trading';

export interface ParsedLiveSignalRecord {
  id: string;
  timestamp: number;
  symbol: string;
  type: BotEvent['type'];
  title: string;
  detail: string;
  direction: 'LONG' | 'SHORT' | null;
  entryPrice: number | null;
  slPrice: number | null;
  tpPrice: number | null;
  contracts: number | null;
  pnl: number | null;
  mlProbability: number | null;
}

const TRADE_EVENT_TYPES = new Set<BotEvent['type']>([
  'order_filled',
  'order_placed',
  'signal',
  'position_closed',
  'order_canceled',
  'ai_rejected',
]);

function extractNumber(pattern: RegExp, text: string): number | null {
  const match = pattern.exec(text);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

function extractSymbol(evt: BotEvent, fallbackSymbol = 'XAUUSDT'): string {
  if (typeof evt.symbol === 'string' && evt.symbol.trim()) {
    return evt.symbol.trim().toUpperCase();
  }
  const combined = `${evt.title} ${evt.detail}`;
  const bracketMatch = /\[([A-Z0-9]{2,15}USDT)\]/.exec(combined);
  if (bracketMatch) {
    return bracketMatch[1].toUpperCase();
  }
  const inlineMatch = /\b([A-Z0-9]{2,12}USDT)\b/.exec(combined);
  if (inlineMatch) {
    return inlineMatch[1].toUpperCase();
  }
  return fallbackSymbol;
}

export function parseBotEventRecord(evt: BotEvent, fallbackSymbol = 'XAUUSDT'): ParsedLiveSignalRecord {
  const combined = `${evt.title} ${evt.detail}`;
  const symbol = extractSymbol(evt, fallbackSymbol);

  let direction: 'LONG' | 'SHORT' | null = evt.direction ?? null;
  if (!direction) {
    if (/LONG|做多|BUY/i.test(combined)) {
      direction = 'LONG';
    } else if (/SHORT|做空|SELL/i.test(combined)) {
      direction = 'SHORT';
    }
  }

  const entryPrice =
    typeof evt.entryPrice === 'number' && Number.isFinite(evt.entryPrice)
      ? evt.entryPrice
      : extractNumber(/(?:@|入场|价格|委托价|收盘价)\s*\$?(\d+(?:\.\d+)?)/i, evt.detail);

  const slPrice =
    typeof evt.slPrice === 'number' && Number.isFinite(evt.slPrice)
      ? evt.slPrice
      : extractNumber(/(?:SL|止损)\s*\$?(\d+(?:\.\d+)?)/i, evt.detail);

  const tpPrice =
    typeof evt.tpPrice === 'number' && Number.isFinite(evt.tpPrice)
      ? evt.tpPrice
      : extractNumber(/(?:TP|止盈)\s*\$?(\d+(?:\.\d+)?)/i, evt.detail);

  const contracts =
    typeof evt.contracts === 'number' && Number.isFinite(evt.contracts)
      ? evt.contracts
      : extractNumber(/(?:成交|BUY|SELL)\s*(\d+(?:\.\d+)?)\s*[A-Z]{2,12}/i, combined);

  const pnl =
    typeof evt.pnl === 'number' && Number.isFinite(evt.pnl) ? evt.pnl : null;

  const mlProbability =
    typeof evt.mlProbability === 'number' && Number.isFinite(evt.mlProbability)
      ? evt.mlProbability
      : (() => {
          const pct = extractNumber(/AI胜率\s*(\d+(?:\.\d+)?)%/i, evt.detail);
          return pct !== null ? pct / 100 : null;
        })();

  return {
    id: evt.id,
    timestamp: evt.timestamp,
    symbol,
    type: evt.type,
    title: evt.title,
    detail: evt.detail,
    direction,
    entryPrice,
    slPrice,
    tpPrice,
    contracts,
    pnl,
    mlProbability,
  };
}

export function extractLiveTriggerRecords(
  botState: BotLiveState | null,
  limit = 8,
  filterSymbol?: string
): ParsedLiveSignalRecord[] {
  if (!botState || !Array.isArray(botState.recentEvents)) {
    return [];
  }
  const fallbackSym = botState.symbol || 'XAUUSDT';
  const normFilter = filterSymbol ? filterSymbol.trim().toUpperCase() : undefined;

  const parsed = botState.recentEvents
    .filter((evt) => TRADE_EVENT_TYPES.has(evt.type))
    .map((evt) => parseBotEventRecord(evt, fallbackSym));

  const filtered = normFilter ? parsed.filter((r) => r.symbol === normFilter) : parsed;
  return filtered.slice(0, limit);
}

export function buildTelegramPayloadFromSignal(params: {
  signal: Signal;
  symbol: string;
  action: 'OPEN' | 'CLOSE';
  accountPnl: number;
  accountPnlPct: number;
  accountEquity: number;
}): TelegramNotificationPayload {
  const { signal, symbol, action, accountPnl, accountPnlPct, accountEquity } = params;
  return {
    signalId: `${symbol}-${action.toLowerCase()}-${signal.id}-${signal.exitTimestamp ?? signal.timestamp}`,
    symbol,
    action,
    direction: signal.direction === 1 ? 'LONG' : 'SHORT',
    entryPrice: signal.entryPrice,
    exitPrice: action === 'CLOSE' ? signal.exitPrice : undefined,
    slPrice: signal.slPrice,
    tpPrice: signal.tpPrice,
    accountPnl,
    accountPnlPct,
    accountEquity,
    mlProbability: signal.mlProbability,
    reason:
      action === 'CLOSE'
        ? `平仓原因: ${signal.exitReason || '目标达成'}`
        : `AI 胜率 ${(signal.mlProbability * 100).toFixed(1)}% (门槛 ${(signal.threshold * 100).toFixed(1)}%)`,
  };
}

export function buildTelegramPayloadFromBotEvent(
  evt: BotEvent,
  botState: BotLiveState
): TelegramNotificationPayload | null {
  if (evt.telegramSent) {
    return null;
  }
  if (evt.type !== 'signal' && evt.type !== 'order_filled' && evt.type !== 'position_closed') {
    return null;
  }

  const fallbackSym = botState.symbol || 'XAUUSDT';
  const parsed = parseBotEventRecord(evt, fallbackSym);
  const symSlice = botState.symbolStates?.[parsed.symbol];
  const effectivePos = symSlice?.position ?? (parsed.symbol === fallbackSym ? botState.position : undefined);
  const effectiveLastBar = symSlice?.lastBar ?? (parsed.symbol === fallbackSym ? botState.lastBar : null);
  const effectiveLastPrice = symSlice?.lastPrice ?? (parsed.symbol === fallbackSym ? botState.lastPrice : 0);

  const posSide =
    effectivePos?.side === 'short'
      ? 'SHORT'
      : effectivePos?.side === 'long'
        ? 'LONG'
        : null;
  const direction = parsed.direction ?? posSide ?? 'LONG';
  const entryPrice = parsed.entryPrice ?? effectivePos?.entryPrice ?? effectiveLastPrice;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    return null;
  }

  const action: TelegramNotificationPayload['action'] =
    evt.type === 'position_closed'
      ? 'CLOSE'
      : evt.type === 'order_filled'
        ? 'OPEN'
        : 'SIGNAL';

  const accountPnl =
    parsed.pnl !== null
      ? parsed.pnl
      : effectivePos?.hasPos
        ? effectivePos.pnl
        : 0;

  return {
    signalId: `bot-${parsed.symbol}-${evt.id}`,
    symbol: parsed.symbol,
    action,
    direction,
    entryPrice,
    exitPrice: action === 'CLOSE' ? effectiveLastPrice || entryPrice : undefined,
    slPrice: parsed.slPrice ?? effectiveLastBar?.slPrice ?? undefined,
    tpPrice: parsed.tpPrice ?? effectiveLastBar?.tpPrice ?? undefined,
    contracts: parsed.contracts ?? (effectivePos?.contracts || undefined),
    accountPnl,
    mlProbability: parsed.mlProbability ?? effectiveLastBar?.mlProbability ?? undefined,
    reason: evt.title,
  };
}

