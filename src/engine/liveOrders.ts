import { BotEvent, BotLiveState, BotOpenOrder, BotPosition } from '../types/trading';
import { parseBotEventRecord } from './signalNotifier';
import { normalizeSymbolList } from './symbolUtils';

export type LiveOrderEventFilter = 'all' | 'filled' | 'orders' | 'risk';

export interface ActiveLivePositionRow {
  symbol: string;
  side: 'long' | 'short';
  contracts: number;
  entryPrice: number;
  markPrice: number;
  pnl: number;
  slPrice: number | null;
  tpPrice: number | null;
}

export interface LiveOrdersSummary {
  monitoredSymbols: string[];
  activePositions: ActiveLivePositionRow[];
  openOrders: BotOpenOrder[];
  totalUnrealizedPnl: number;
  filledCount: number;
  eventCount: number;
  badgeCount: number;
}

export function resolveMonitoredSymbolsFromBotState(
  botState: BotLiveState | null | undefined,
  fallbackSymbols?: string[]
): string[] {
  const collected: string[] = [];
  if (Array.isArray(fallbackSymbols)) collected.push(...fallbackSymbols);
  if (Array.isArray(botState?.symbols)) collected.push(...botState.symbols);
  if (botState?.symbol) collected.push(botState.symbol);
  if (botState?.symbolStates) {
    collected.push(...Object.keys(botState.symbolStates));
  }
  return normalizeSymbolList(collected);
}

export function extractActiveOpenOrders(
  botState: BotLiveState | null | undefined,
  symbolFilter = 'all'
): BotOpenOrder[] {
  if (!botState) return [];
  const byKey = new Map<string, BotOpenOrder>();

  const pushOrder = (raw: BotOpenOrder, defaultSym: string) => {
    if (!raw || !raw.id) return;
    const sym = (raw.symbol || defaultSym || botState.symbol || 'XAUUSDT').trim().toUpperCase();
    const key = `${sym}::${String(raw.id)}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        ...raw,
        id: String(raw.id),
        symbol: sym,
        type: String(raw.type || ''),
        side: String(raw.side || ''),
        price: Number(raw.price || 0),
        stopPrice: Number(raw.stopPrice || 0),
        amount: Number(raw.amount || 0),
        timestamp: Number(raw.timestamp || botState.updatedAt || 0),
      });
    }
  };

  if (Array.isArray(botState.openOrders)) {
    for (const o of botState.openOrders) {
      pushOrder(o, botState.symbol);
    }
  }

  if (botState.symbolStates) {
    for (const [sym, slice] of Object.entries(botState.symbolStates)) {
      if (Array.isArray(slice?.openOrders)) {
        for (const o of slice.openOrders) {
          pushOrder(o, slice.symbol || sym);
        }
      }
    }
  }

  const normFilter = symbolFilter.trim().toUpperCase();
  return Array.from(byKey.values())
    .filter((o) => symbolFilter === 'all' || o.symbol === normFilter)
    .sort((a, b) => b.timestamp - a.timestamp);
}

export function extractActiveLivePositions(
  botState: BotLiveState | null | undefined,
  openOrders: BotOpenOrder[],
  monitoredSymbols: string[]
): ActiveLivePositionRow[] {
  if (!botState) return [];
  const rows: ActiveLivePositionRow[] = [];
  const seen = new Set<string>();
  const events = Array.isArray(botState.recentEvents) ? botState.recentEvents : [];

  const checkSymbolPos = (
    sym: string,
    pos: BotPosition | undefined,
    markPrice: number
  ) => {
    if (!pos?.hasPos || seen.has(sym)) return;
    seen.add(sym);
    const side = pos.side?.toLowerCase() === 'short' ? 'short' : 'long';

    // Prefer live resting exchange SL/TP orders, fall back to latest matching order_filled event
    const symOrders = openOrders.filter((o) => o.symbol === sym);
    const slOrder = symOrders.find((o) => /STOP(?!.*PROFIT)|SL/i.test(o.type));
    const tpOrder = symOrders.find((o) => /TAKE_PROFIT|TP/i.test(o.type));

    let slPrice: number | null =
      slOrder && (slOrder.stopPrice > 0 || slOrder.price > 0)
        ? slOrder.stopPrice || slOrder.price
        : null;
    let tpPrice: number | null =
      tpOrder && (tpOrder.stopPrice > 0 || tpOrder.price > 0)
        ? tpOrder.stopPrice || tpOrder.price
        : null;

    if (slPrice === null || tpPrice === null) {
      const latestFill = events.find((e) => {
        if (e.type !== 'order_filled') return false;
        const parsed = parseBotEventRecord(e, botState.symbol || sym);
        return parsed.symbol === sym;
      });
      if (latestFill) {
        const parsed = parseBotEventRecord(latestFill, sym);
        if (slPrice === null && parsed.slPrice) slPrice = parsed.slPrice;
        if (tpPrice === null && parsed.tpPrice) tpPrice = parsed.tpPrice;
      }
    }

    rows.push({
      symbol: sym,
      side,
      contracts: Number(pos.contracts || 0),
      entryPrice: Number(pos.entryPrice || 0),
      markPrice: Number(markPrice || pos.entryPrice || 0),
      pnl: Number(pos.pnl || 0),
      slPrice,
      tpPrice,
    });
  };

  for (const sym of monitoredSymbols) {
    const slice = botState.symbolStates?.[sym];
    const pos = slice?.position ?? (botState.symbol === sym ? botState.position : undefined);
    const mark = slice?.lastPrice ?? (botState.symbol === sym ? botState.lastPrice : 0);
    checkSymbolPos(sym, pos, mark);
  }

  if (botState.symbolStates) {
    for (const [sym, slice] of Object.entries(botState.symbolStates)) {
      checkSymbolPos(sym, slice?.position, slice?.lastPrice ?? 0);
    }
  }
  if (botState.symbol) {
    checkSymbolPos(botState.symbol, botState.position, botState.lastPrice);
  }

  return rows;
}

export function filterLiveBotEvents(
  botState: BotLiveState | null | undefined,
  options: {
    symbolFilter?: string;
    typeFilter?: LiveOrderEventFilter;
    searchQuery?: string;
  } = {}
): BotEvent[] {
  if (!botState || !Array.isArray(botState.recentEvents)) return [];
  const { symbolFilter = 'all', typeFilter = 'all', searchQuery = '' } = options;
  const fallbackSym = (botState.symbol || 'XAUUSDT').toUpperCase();
  const normFilter = symbolFilter.trim().toUpperCase();
  const q = searchQuery.trim().toLowerCase();

  return botState.recentEvents.filter((evt) => {
    const parsed = parseBotEventRecord(evt, fallbackSym);
    const evtSym = parsed.symbol;
    if (symbolFilter !== 'all' && evtSym !== normFilter) return false;

    if (typeFilter === 'filled') {
      if (evt.type !== 'order_filled' && evt.type !== 'position_closed') return false;
    } else if (typeFilter === 'orders') {
      if (
        evt.type !== 'order_placed' &&
        evt.type !== 'order_canceled' &&
        evt.type !== 'signal'
      ) {
        return false;
      }
    } else if (typeFilter === 'risk') {
      const isRisk =
        evt.type === 'order_error' ||
        evt.type === 'order_canceled' ||
        evt.type === 'ai_rejected' ||
        evt.title.includes('清理') ||
        evt.title.includes('风控') ||
        evt.title.includes('强撤');
      if (!isRisk) return false;
    }

    if (q) {
      const timeStr = new Date(evt.timestamp).toLocaleString().toLowerCase();
      const hay = `${timeStr} ${evt.id} ${evtSym} ${evt.title} ${evt.detail}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function summarizeLiveOrders(
  botState: BotLiveState | null | undefined,
  fallbackSymbols?: string[]
): LiveOrdersSummary {
  const monitoredSymbols = resolveMonitoredSymbolsFromBotState(botState, fallbackSymbols);
  const openOrders = extractActiveOpenOrders(botState, 'all');
  const activePositions = extractActiveLivePositions(botState, openOrders, monitoredSymbols);
  const events = Array.isArray(botState?.recentEvents) ? botState.recentEvents : [];
  const filledCount = events.filter(
    (e) => e.type === 'order_filled' || e.type === 'position_closed'
  ).length;
  const totalUnrealizedPnl = activePositions.reduce((acc, p) => acc + p.pnl, 0);
  const badgeCount = activePositions.length + openOrders.length + events.length;

  return {
    monitoredSymbols,
    activePositions,
    openOrders,
    totalUnrealizedPnl: Math.round(totalUnrealizedPnl * 100) / 100,
    filledCount,
    eventCount: events.length,
    badgeCount,
  };
}
