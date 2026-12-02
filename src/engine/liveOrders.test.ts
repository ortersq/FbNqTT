import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractActiveLivePositions,
  extractActiveOpenOrders,
  filterLiveBotEvents,
  summarizeLiveClosedPerformance,
  summarizeLiveOrders,
} from './liveOrders';
import { BotLiveState, LiveClosedTradeRow } from '../types/trading';

const sampleBotState: BotLiveState = {
  updatedAt: 1733100000000,
  mode: 'live',
  symbol: 'XAUUSDT',
  symbols: ['XAUUSDT', 'BTCUSDT', 'ETHUSDT'],
  interval: '5m',
  wsConnected: true,
  wsPacketCount: 420,
  lastPrice: 3630.5,
  modelThreshold: 0.48,
  modelTrainedAt: '2026-12-01T12:00:00Z',
  telegramConfigured: true,
  telegramBound: true,
  botProcessActive: true,
  lastBar: null,
  position: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
  symbolStates: {
    XAUUSDT: {
      symbol: 'XAUUSDT',
      lastPrice: 3630.5,
      modelThreshold: 0.48,
      modelTrainedAt: '2026-12-01T12:00:00Z',
      lastBar: null,
      position: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
      openOrders: [],
    },
    BTCUSDT: {
      symbol: 'BTCUSDT',
      lastPrice: 96400,
      modelThreshold: 0.46,
      modelTrainedAt: '2026-12-01T12:00:00Z',
      lastBar: null,
      position: { hasPos: true, side: 'long', contracts: 0.05, entryPrice: 96000, pnl: 20.0 },
      openOrders: [
        {
          id: 'sl-101',
          symbol: 'BTCUSDT',
          type: 'STOP_MARKET',
          side: 'sell',
          price: 0,
          stopPrice: 95250,
          amount: 0.05,
          isAlgo: true,
          reduceOnly: true,
          timestamp: 1733100000000,
        },
        {
          id: 'tp-102',
          symbol: 'BTCUSDT',
          type: 'TAKE_PROFIT_MARKET',
          side: 'sell',
          price: 0,
          stopPrice: 97400,
          amount: 0.05,
          isAlgo: true,
          reduceOnly: true,
          timestamp: 1733100000100,
        },
      ],
    },
  },
  openOrders: [
    {
      id: 'sl-101',
      symbol: 'BTCUSDT',
      type: 'STOP_MARKET',
      side: 'sell',
      price: 0,
      stopPrice: 95250,
      amount: 0.05,
      isAlgo: true,
      reduceOnly: true,
      timestamp: 1733100000000,
    },
  ],
  recentEvents: [
    {
      id: 'ev-1',
      timestamp: 1733100000000,
      symbol: 'BTCUSDT',
      type: 'order_filled',
      title: '[BTCUSDT] 市价开仓成交并设止盈止损 · 做多 (LONG)',
      detail: '成交 0.05 BTC @ $96000.00 | SL $95250.00 / TP $97400.00',
      direction: 'LONG',
      entryPrice: 96000,
      slPrice: 95250,
      tpPrice: 97400,
      contracts: 0.05,
    },
    {
      id: 'ev-2',
      timestamp: 1733099700000,
      symbol: 'BTCUSDT',
      type: 'signal',
      title: '[BTCUSDT] AI 审批通过 · 做多 (LONG)',
      detail: '价格 $96000.00 | AI胜率 58.2%',
    },
    {
      id: 'ev-3',
      timestamp: 1733099400000,
      symbol: 'ETHUSDT',
      type: 'order_canceled',
      title: '[ETHUSDT] 风险守护 · 自动清理残留挂单',
      detail: '已清空 1 个残留挂单',
    },
  ],
};

test('extractActiveOpenOrders deduplicates orders across top-level and symbolStates', () => {
  const allOrders = extractActiveOpenOrders(sampleBotState, 'all');
  assert.equal(allOrders.length, 2);
  assert.equal(allOrders[0].id, 'tp-102');
  assert.equal(allOrders[1].id, 'sl-101');

  const xauOnly = extractActiveOpenOrders(sampleBotState, 'XAUUSDT');
  assert.equal(xauOnly.length, 0);
});

test('extractActiveLivePositions merges position PnL with resting SL/TP open orders', () => {
  const orders = extractActiveOpenOrders(sampleBotState);
  const positions = extractActiveLivePositions(sampleBotState, orders, ['XAUUSDT', 'BTCUSDT', 'ETHUSDT']);
  assert.equal(positions.length, 1);
  assert.equal(positions[0].symbol, 'BTCUSDT');
  assert.equal(positions[0].side, 'long');
  assert.equal(positions[0].contracts, 0.05);
  assert.equal(positions[0].slPrice, 95250);
  assert.equal(positions[0].tpPrice, 97400);
});

test('filterLiveBotEvents filters accurately by symbol, event type, and search term', () => {
  const btcFilled = filterLiveBotEvents(sampleBotState, {
    symbolFilter: 'BTCUSDT',
    typeFilter: 'filled',
  });
  assert.equal(btcFilled.length, 1);
  assert.equal(btcFilled[0].id, 'ev-1');

  const signalAndOrders = filterLiveBotEvents(sampleBotState, {
    typeFilter: 'orders',
  });
  assert.equal(signalAndOrders.length, 2);

  const riskOnly = filterLiveBotEvents(sampleBotState, {
    typeFilter: 'risk',
  });
  assert.equal(riskOnly.length, 1);
  assert.equal(riskOnly[0].id, 'ev-3');

  const searchRes = filterLiveBotEvents(sampleBotState, {
    searchQuery: '97400',
  });
  assert.equal(searchRes.length, 1);
  assert.equal(searchRes[0].id, 'ev-1');
});

test('summarizeLiveOrders aggregates positions, open orders, PnL, and badge count cleanly', () => {
  const summary = summarizeLiveOrders(sampleBotState, ['XAUUSDT', 'BTCUSDT']);
  assert.equal(summary.activePositions.length, 1);
  assert.equal(summary.openOrders.length, 2);
  assert.equal(summary.totalUnrealizedPnl, 20.0);
  assert.equal(summary.filledCount, 1);
  assert.equal(summary.eventCount, 3);
  assert.equal(summary.badgeCount, 6);
  assert.deepEqual(summary.monitoredSymbols, ['XAUUSDT', 'BTCUSDT', 'ETHUSDT']);

  const emptySummary = summarizeLiveOrders(null, ['SOLUSDT']);
  assert.equal(emptySummary.activePositions.length, 0);
  assert.equal(emptySummary.openOrders.length, 0);
  assert.equal(emptySummary.badgeCount, 0);
  assert.deepEqual(emptySummary.monitoredSymbols, ['SOLUSDT']);
});

test('summarizeLiveClosedPerformance merges exchange fills with bot_event attribution and diagnoses payoff coverage', () => {
  const closedAtBtc = 1733100600000;
  const closedAtEth1 = 1733101200000;
  const closedAtEth2 = 1733102000000;

  const exchangeRows: LiveClosedTradeRow[] = [
    {
      id: 'ex-1',
      symbol: 'BTCUSDT',
      direction: 'LONG',
      entryPrice: null,
      exitPrice: 97800,
      contracts: 0.05,
      realizedPnl: 90,
      fee: 4.5,
      netPnl: 85.5,
      pnlR: null,
      exitReason: 'CLOSED',
      closedAt: closedAtBtc,
      source: 'exchange',
    },
    {
      id: 'ex-2',
      symbol: 'ETHUSDT',
      direction: 'SHORT',
      entryPrice: null,
      exitPrice: 2040,
      contracts: 1.0,
      realizedPnl: -22,
      fee: 1.5,
      netPnl: -23.5,
      pnlR: null,
      exitReason: 'CLOSED',
      closedAt: closedAtEth1,
      source: 'exchange',
    },
    {
      id: 'ex-3',
      symbol: 'ETHUSDT',
      direction: 'SHORT',
      entryPrice: null,
      exitPrice: 2050,
      contracts: 1.0,
      realizedPnl: -18,
      fee: 1.5,
      netPnl: -19.5,
      pnlR: null,
      exitReason: 'CLOSED',
      closedAt: closedAtEth2,
      source: 'exchange',
    },
  ];

  const botWithClose: BotLiveState = {
    ...sampleBotState,
    recentEvents: [
      ...sampleBotState.recentEvents,
      {
        id: 'ev-close-btc',
        timestamp: closedAtBtc + 15000, // 15s later within 120s match window
        symbol: 'BTCUSDT',
        type: 'position_closed',
        title: '[BTCUSDT] 仓位已平仓',
        detail: '已清仓',
        direction: 'LONG',
        entryPrice: 96000,
        exitPrice: 97800,
        pnl: 90,
        pnlR: 2.25,
        exitReason: 'TP',
        strategyEngine: 'FIB_PULLBACK',
      },
    ],
  };

  // Even at 33.3% win rate (1 win vs 2 losses), high payoff covers both losses & fees cleanly
  const res = summarizeLiveClosedPerformance(exchangeRows, botWithClose, 'all');
  assert.equal(res.trades.length, 3);
  assert.equal(res.trades[2].source, 'merged');
  assert.equal(res.trades[2].entryPrice, 96000);
  assert.equal(res.trades[2].exitReason, 'TP');
  assert.equal(res.trades[2].pnlR, 2.25);
  assert.equal(res.trades[2].strategyEngine, 'FIB_PULLBACK');

  assert.equal(res.summary.winCount, 1);
  assert.equal(res.summary.lossCount, 2);
  assert.equal(res.summary.winRatePct, 33.3);
  assert.equal(res.summary.totalFees, 7.5);
  assert.equal(res.summary.netPnl, 42.5);
  assert.equal(res.summary.avgWin, 85.5);
  assert.equal(res.summary.avgLoss, 21.5);
  assert.equal(res.summary.payoffRatio, 3.98);
  assert.ok(res.summary.profitFactor > 1.9);
  assert.match(res.summary.diagnosticSummary, /盈利结构健康/);

  // Filter strictly to ETHUSDT where losses are not covered
  const ethOnly = summarizeLiveClosedPerformance(exchangeRows, botWithClose, 'ETHUSDT');
  assert.equal(ethOnly.trades.length, 2);
  assert.equal(ethOnly.summary.netPnl, -43);
});

