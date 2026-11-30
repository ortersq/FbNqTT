import {
  BotEvent,
  BotLiveState,
  Signal,
  TelegramNotificationPayload,
} from '../types/trading';

export interface ParsedLiveSignalRecord {
  id: string;
  timestamp: number;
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

export function parseBotEventRecord(evt: BotEvent): ParsedLiveSignalRecord {
  const combined = `${evt.title} ${evt.detail}`;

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
      : extractNumber(/(?:成交|BUY|SELL)\s*(\d+(?:\.\d+)?)\s*XAU/i, combined);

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
  limit = 8
): ParsedLiveSignalRecord[] {
  if (!botState || !Array.isArray(botState.recentEvents)) {
    return [];
  }
  return botState.recentEvents
    .filter((evt) => TRADE_EVENT_TYPES.has(evt.type))
    .slice(0, limit)
    .map(parseBotEventRecord);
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
    signalId: `${action.toLowerCase()}-${signal.id}-${signal.exitTimestamp ?? signal.timestamp}`,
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

  const parsed = parseBotEventRecord(evt);
  const posSide =
    botState.position?.side === 'short'
      ? 'SHORT'
      : botState.position?.side === 'long'
        ? 'LONG'
        : null;
  const direction = parsed.direction ?? posSide ?? 'LONG';
  const entryPrice = parsed.entryPrice ?? botState.position?.entryPrice ?? botState.lastPrice;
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
      : botState.position?.hasPos
        ? botState.position.pnl
        : 0;

  return {
    signalId: `bot-${evt.id}`,
    symbol: botState.symbol || 'XAUUSDT',
    action,
    direction,
    entryPrice,
    exitPrice: action === 'CLOSE' ? botState.lastPrice || entryPrice : undefined,
    slPrice: parsed.slPrice ?? botState.lastBar?.slPrice ?? undefined,
    tpPrice: parsed.tpPrice ?? botState.lastBar?.tpPrice ?? undefined,
    contracts: parsed.contracts ?? (botState.position?.contracts || undefined),
    accountPnl,
    mlProbability: parsed.mlProbability ?? botState.lastBar?.mlProbability ?? undefined,
    reason: evt.title,
  };
}
