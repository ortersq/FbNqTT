import {
  BotEvent,
  BotLiveState,
  BotOpenOrder,
  BotPosition,
  LiveClosedTradeRow,
  LivePerformanceSummary,
  LiveSymbolPerfItem,
} from '../types/trading';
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

function normalizeExitReason(raw?: string): 'TP' | 'TRAIL' | 'SL' | 'CLOSED' {
  const upper = (raw || '').trim().toUpperCase();
  if (upper === 'TP' || upper === 'TRAIL' || upper === 'SL') return upper;
  return 'CLOSED';
}

function inferDirectionFromEvent(evt: BotEvent): 'LONG' | 'SHORT' | 'UNKNOWN' {
  if (evt.direction === 'LONG' || evt.direction === 'SHORT') return evt.direction;
  const text = `${evt.title || ''} ${evt.detail || ''}`.toUpperCase();
  if (text.includes('LONG') || text.includes('做多')) return 'LONG';
  if (text.includes('SHORT') || text.includes('做空')) return 'SHORT';
  return 'UNKNOWN';
}

function inferExitReasonFromEvent(evt: BotEvent, netPnl: number): 'TP' | 'TRAIL' | 'SL' | 'CLOSED' {
  const explicit = normalizeExitReason(evt.exitReason);
  if (explicit !== 'CLOSED') return explicit;
  const text = `${evt.title || ''} ${evt.detail || ''}`.toUpperCase();
  if (text.includes('TRAIL') || text.includes('追踪') || text.includes('保本')) return 'TRAIL';
  if (text.includes('止盈') || text.includes('TP')) return 'TP';
  if (text.includes('止损') || text.includes('SL')) return 'SL';
  if (typeof evt.pnlR === 'number') {
    if (evt.pnlR <= -0.7) return 'SL';
    if (evt.pnlR >= 1.5) return 'TP';
    if (evt.pnlR > 0) return 'TRAIL';
  }
  return netPnl < 0 ? 'SL' : 'CLOSED';
}

export interface LiveClosedAnalyticsResult {
  trades: LiveClosedTradeRow[];
  summary: LivePerformanceSummary;
}

export function summarizeLiveClosedPerformance(
  exchangeTrades: LiveClosedTradeRow[] | null | undefined,
  botState: BotLiveState | null | undefined,
  symbolFilter = 'all'
): LiveClosedAnalyticsResult {
  const fallbackSym = (botState?.symbol || 'XAUUSDT').toUpperCase();
  const baseRows: LiveClosedTradeRow[] = Array.isArray(exchangeTrades)
    ? exchangeTrades.map((t) => ({
        ...t,
        symbol: (t.symbol || fallbackSym).trim().toUpperCase(),
        direction: t.direction || 'UNKNOWN',
        entryPrice: typeof t.entryPrice === 'number' && t.entryPrice > 0 ? t.entryPrice : null,
        exitPrice: typeof t.exitPrice === 'number' && t.exitPrice > 0 ? t.exitPrice : null,
        contracts: typeof t.contracts === 'number' && t.contracts > 0 ? t.contracts : null,
        realizedPnl: Number(t.realizedPnl || 0),
        fee: Math.max(0, Number(t.fee || 0)),
        netPnl: Number.isFinite(Number(t.netPnl))
          ? Number(t.netPnl)
          : Number(t.realizedPnl || 0) - Math.max(0, Number(t.fee || 0)),
        pnlR: typeof t.pnlR === 'number' && Number.isFinite(t.pnlR) ? t.pnlR : null,
        exitReason: normalizeExitReason(t.exitReason),
        closedAt: Number(t.closedAt || 0),
        source: t.source || 'exchange',
      }))
    : [];

  const events = Array.isArray(botState?.recentEvents) ? botState.recentEvents : [];
  const closedBotEvents = events.filter((e) => e && e.type === 'position_closed');

  const mergedRows: LiveClosedTradeRow[] = [...baseRows];
  const matchedEventIds = new Set<string>();

  for (const row of mergedRows) {
    let bestEvt: BotEvent | null = null;
    let bestTimeDiff = Infinity;
    for (const evt of closedBotEvents) {
      if (matchedEventIds.has(evt.id)) continue;
      const parsed = parseBotEventRecord(evt, fallbackSym);
      if (parsed.symbol !== row.symbol) continue;
      const dt = Math.abs(Number(evt.timestamp || 0) - row.closedAt);
      if (dt <= 120_000 && dt < bestTimeDiff) {
        bestTimeDiff = dt;
        bestEvt = evt;
      }
    }
    if (bestEvt) {
      matchedEventIds.add(bestEvt.id);
      const parsed = parseBotEventRecord(bestEvt, fallbackSym);
      if (row.direction === 'UNKNOWN') {
        row.direction = inferDirectionFromEvent(bestEvt);
      }
      if (row.entryPrice === null && parsed.entryPrice) {
        row.entryPrice = parsed.entryPrice;
      }
      if (row.exitPrice === null && typeof bestEvt.exitPrice === 'number' && bestEvt.exitPrice > 0) {
        row.exitPrice = bestEvt.exitPrice;
      }
      if (row.contracts === null && typeof bestEvt.contracts === 'number' && bestEvt.contracts > 0) {
        row.contracts = bestEvt.contracts;
      }
      if (row.pnlR === null && typeof bestEvt.pnlR === 'number' && Number.isFinite(bestEvt.pnlR)) {
        row.pnlR = bestEvt.pnlR;
      }
      if (row.fee === 0 && typeof bestEvt.fee === 'number' && bestEvt.fee > 0) {
        row.fee = bestEvt.fee;
        row.netPnl = row.realizedPnl - row.fee;
      }
      if (row.exitReason === 'CLOSED') {
        row.exitReason = inferExitReasonFromEvent(bestEvt, row.netPnl);
      }
      if (!row.strategyEngine && bestEvt.strategyEngine) {
        row.strategyEngine = bestEvt.strategyEngine;
      }
      row.source = 'merged';
    } else if (row.exitReason === 'CLOSED' && row.netPnl < 0) {
      row.exitReason = 'SL';
    }
  }

  // Include bot position_closed events that are outside/newer than exchange cache or when exchange sync is unavailable
  for (const evt of closedBotEvents) {
    if (matchedEventIds.has(evt.id)) continue;
    const parsed = parseBotEventRecord(evt, fallbackSym);
    const fee = typeof evt.fee === 'number' && evt.fee > 0 ? evt.fee : 0;
    const netPnl = typeof evt.pnl === 'number' && Number.isFinite(evt.pnl) ? evt.pnl : 0;
    const realized = netPnl + fee;
    mergedRows.push({
      id: `bot-${evt.id}`,
      symbol: parsed.symbol,
      direction: inferDirectionFromEvent(evt),
      entryPrice: parsed.entryPrice ?? null,
      exitPrice: typeof evt.exitPrice === 'number' && evt.exitPrice > 0 ? evt.exitPrice : null,
      contracts: typeof evt.contracts === 'number' && evt.contracts > 0 ? evt.contracts : null,
      realizedPnl: realized,
      fee,
      netPnl,
      pnlR: typeof evt.pnlR === 'number' && Number.isFinite(evt.pnlR) ? evt.pnlR : null,
      exitReason: inferExitReasonFromEvent(evt, netPnl),
      strategyEngine: evt.strategyEngine,
      closedAt: Number(evt.timestamp || 0),
      source: 'bot_event',
    });
  }

  const normFilter = symbolFilter.trim().toUpperCase();
  const filtered = mergedRows
    .filter((t) => symbolFilter === 'all' || t.symbol === normFilter)
    .sort((a, b) => b.closedAt - a.closedAt);

  let winCount = 0;
  let lossCount = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalFees = 0;
  let netPnl = 0;

  const symMap = new Map<string, LiveSymbolPerfItem>();

  for (const t of filtered) {
    totalFees += t.fee;
    netPnl += t.netPnl;
    const item = symMap.get(t.symbol) || {
      symbol: t.symbol,
      trades: 0,
      wins: 0,
      losses: 0,
      netPnl: 0,
      grossProfit: 0,
      grossLoss: 0,
      fees: 0,
      payoffRatio: 0,
    };
    item.trades += 1;
    item.fees += t.fee;
    item.netPnl += t.netPnl;

    if (t.netPnl > 0) {
      winCount += 1;
      grossProfit += t.netPnl;
      item.wins += 1;
      item.grossProfit += t.netPnl;
    } else if (t.netPnl < 0) {
      lossCount += 1;
      const absLoss = Math.abs(t.netPnl);
      grossLoss += absLoss;
      item.losses += 1;
      item.grossLoss += absLoss;
    }
    symMap.set(t.symbol, item);
  }

  const bySymbol: LiveSymbolPerfItem[] = Array.from(symMap.values())
    .map((item) => {
      const avgW = item.wins > 0 ? item.grossProfit / item.wins : 0;
      const avgL = item.losses > 0 ? item.grossLoss / item.losses : 0;
      return {
        ...item,
        netPnl: Math.round(item.netPnl * 100) / 100,
        grossProfit: Math.round(item.grossProfit * 100) / 100,
        grossLoss: Math.round(item.grossLoss * 100) / 100,
        fees: Math.round(item.fees * 100) / 100,
        payoffRatio: avgL > 0 ? Math.round((avgW / avgL) * 100) / 100 : avgW > 0 ? 9.99 : 0,
      };
    })
    .sort((a, b) => b.netPnl - a.netPnl);

  const totalTrades = filtered.length;
  const winRatePct = totalTrades > 0 ? (winCount / totalTrades) * 100 : 0;
  const avgWin = winCount > 0 ? grossProfit / winCount : 0;
  const avgLoss = lossCount > 0 ? grossLoss / lossCount : 0;
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? 9.99 : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 1;
  const expectancyUsd = totalTrades > 0 ? netPnl / totalTrades : 0;

  let diagnosticSummary = '当前窗口内暂无实盘平仓账单记录；v7 引擎已锁定 ≥1.75:1 盈亏比及 +1.75R 锁 +0.45R 追踪锁盈，新开平仓将自动在此归因分析。';
  if (totalTrades > 0) {
    if (avgLoss > 0 && payoffRatio < 1.2) {
      diagnosticSummary = `诊断警报：当前平均单笔盈利 ($${avgWin.toFixed(2)}) 仅为平均单笔亏损 ($${avgLoss.toFixed(2)}) 的 ${payoffRatio.toFixed(2)} 倍（盈利未能覆盖亏损）。v7 引擎已强化顺势入场并把移动保本推迟到 +1.75R 锁 +0.45R / +2.25R ATR 追踪，让盈利单真正跑满。`;
    } else if (totalFees > Math.max(1, grossProfit * 0.35) && netPnl <= 0) {
      diagnosticSummary = `手续费侵蚀警报：累计手续费 $${totalFees.toFixed(2)} 已占总毛利较大比例，叠加胜率 ${winRatePct.toFixed(1)}% 导致净利转负。v7 已将最低止损宽度提高至 0.45%（0.75×ATR 缓冲）并要求净期望 EV ≥ +0.14R，显著压低手续费摩擦。`;
    } else if (netPnl < 0) {
      diagnosticSummary = `收益诊断：均盈/均亏覆盖比为 ${payoffRatio.toFixed(2)}x，但盈亏因子 ${profitFactor.toFixed(2)} 仍低于 1.0。请重点观察下方亏损靠前的币种与逆势抄底/追涨情况（v7 已禁用无趋势顺风的 Sweep 与末端追涨）。`;
    } else {
      diagnosticSummary = `盈利结构健康：均盈/均亏覆盖比达到 ${payoffRatio.toFixed(2)}x（盈利因子 PF ${profitFactor.toFixed(2)}），哪怕胜率 ${winRatePct.toFixed(1)}%，盈利单也能充分覆盖全部亏损与 $${totalFees.toFixed(2)} 手续费。`;
    }
  }

  return {
    trades: filtered,
    summary: {
      totalTrades,
      winCount,
      lossCount,
      winRatePct: Math.round(winRatePct * 10) / 10,
      grossProfit: Math.round(grossProfit * 100) / 100,
      grossLoss: Math.round(grossLoss * 100) / 100,
      totalFees: Math.round(totalFees * 100) / 100,
      netPnl: Math.round(netPnl * 100) / 100,
      avgWin: Math.round(avgWin * 100) / 100,
      avgLoss: Math.round(avgLoss * 100) / 100,
      payoffRatio: Math.round(payoffRatio * 100) / 100,
      profitFactor: Math.round(profitFactor * 100) / 100,
      expectancyUsd: Math.round(expectancyUsd * 100) / 100,
      bySymbol,
      diagnosticSummary,
    },
  };
}
