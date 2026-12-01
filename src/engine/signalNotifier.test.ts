import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBotEventRecord,
  extractLiveTriggerRecords,
  buildTelegramPayloadFromSignal,
  buildTelegramPayloadFromBotEvent,
} from './signalNotifier';
import { BotLiveState, Signal } from '../types/trading';

test('parseBotEventRecord extracts direction, prices, and probability from legacy event text', () => {
  const parsed = parseBotEventRecord({
    id: 'evt-1',
    timestamp: 1700000000000,
    type: 'order_filled',
    title: '开仓成交并设止盈止损 · 做多 (LONG)',
    detail: '成交 0.45 XAU @ $3664.30 | SL $3652.10 / TP $3685.40',
  });

  assert.equal(parsed.direction, 'LONG');
  assert.equal(parsed.entryPrice, 3664.3);
  assert.equal(parsed.slPrice, 3652.1);
  assert.equal(parsed.tpPrice, 3685.4);
  assert.equal(parsed.contracts, 0.45);
});

test('parseBotEventRecord prefers explicit structured fields over regex fallback', () => {
  const parsed = parseBotEventRecord({
    id: 'evt-2',
    timestamp: 1700000000000,
    type: 'signal',
    title: 'AI 审批通过',
    detail: '无数字文本',
    direction: 'SHORT',
    entryPrice: 3670.5,
    slPrice: 3682.0,
    tpPrice: 3648.0,
    mlProbability: 0.63,
  });

  assert.equal(parsed.direction, 'SHORT');
  assert.equal(parsed.entryPrice, 3670.5);
  assert.equal(parsed.slPrice, 3682.0);
  assert.equal(parsed.tpPrice, 3648.0);
  assert.equal(parsed.mlProbability, 0.63);
});

test('extractLiveTriggerRecords filters non-trade system events and limits output', () => {
  const state: BotLiveState = {
    updatedAt: 1700000000000,
    mode: 'live',
    symbol: 'XAUUSDT',
    interval: '5m',
    wsConnected: true,
    wsPacketCount: 100,
    lastPrice: 3665,
    modelThreshold: 0.54,
    modelTrainedAt: '',
    telegramConfigured: true,
    telegramBound: true,
    botProcessActive: true,
    lastBar: null,
    position: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
    recentEvents: [
      { id: '1', timestamp: 1, type: 'telegram', title: 'TG绑定', detail: 'ok' },
      { id: '2', timestamp: 2, type: 'order_filled', title: '开仓 · 做多 (LONG)', detail: '成交 0.2 XAU @ $3660.00 | SL $3650.00 / TP $3680.00' },
      { id: '3', timestamp: 3, type: 'model_retrain', title: '进化', detail: 'ok' },
      { id: '4', timestamp: 4, type: 'ai_rejected', title: 'AI 拦截 · 做空 (SHORT)', detail: '价格 $3670.00 | AI胜率 41.2% < 门槛 54.0%' },
    ],
  };

  const records = extractLiveTriggerRecords(state, 5);
  assert.equal(records.length, 2);
  assert.equal(records[0].id, '2');
  assert.equal(records[1].id, '4');
});

test('buildTelegramPayloadFromSignal creates open and close notification payloads', () => {
  const sig: Signal = {
    id: 'sig-100',
    idx: 100,
    timestamp: 1700000000000,
    direction: 1,
    entryPrice: 3655.25,
    slPrice: 3645.0,
    tpPrice: 3675.0,
    rrr: 1.93,
    fibRatio: 0.618,
    mlProbability: 0.64,
    threshold: 0.54,
    mlApproved: true,
    waveStart: 3640,
    waveEnd: 3672,
    exitPrice: 3675.0,
    exitTimestamp: 1700001800000,
    exitReason: 'TP',
  };

  const openPayload = buildTelegramPayloadFromSignal({
    signal: sig,
    symbol: 'XAUUSDT',
    action: 'OPEN',
    accountPnl: 120.5,
    accountPnlPct: 1.21,
    accountEquity: 10120.5,
  });
  assert.equal(openPayload.symbol, 'XAUUSDT');
  assert.equal(openPayload.direction, 'LONG');
  assert.equal(openPayload.entryPrice, 3655.25);
  assert.equal(openPayload.accountPnl, 120.5);

  const closePayload = buildTelegramPayloadFromSignal({
    signal: sig,
    symbol: 'XAUUSDT',
    action: 'CLOSE',
    accountPnl: 240.0,
    accountPnlPct: 2.4,
    accountEquity: 10240.0,
  });
  assert.equal(closePayload.action, 'CLOSE');
  assert.equal(closePayload.exitPrice, 3675.0);
});

test('buildTelegramPayloadFromBotEvent skips already-sent events and formats unsent ones', () => {
  const baseState: BotLiveState = {
    updatedAt: 1700000000000,
    mode: 'live',
    symbol: 'XAUUSDT',
    interval: '5m',
    wsConnected: true,
    wsPacketCount: 10,
    lastPrice: 3668,
    modelThreshold: 0.54,
    modelTrainedAt: '',
    telegramConfigured: true,
    telegramBound: true,
    botProcessActive: true,
    lastBar: null,
    position: { hasPos: true, side: 'long', contracts: 0.3, entryPrice: 3660, pnl: 2.4 },
    recentEvents: [],
  };

  assert.equal(
    buildTelegramPayloadFromBotEvent(
      {
        id: 'sent-1',
        timestamp: 1,
        type: 'order_filled',
        title: '开仓成交',
        detail: '成交 0.3 XAU @ $3660.00',
        telegramSent: true,
      },
      baseState
    ),
    null
  );

  const payload = buildTelegramPayloadFromBotEvent(
    {
      id: 'unsent-1',
      timestamp: 2,
      type: 'order_filled',
      title: '开仓成交 · 做多 (LONG)',
      detail: '成交 0.3 XAU @ $3660.00 | SL $3648.00 / TP $3680.00',
      telegramSent: false,
    },
    baseState
  );

  assert.ok(payload);
  assert.equal(payload.symbol, 'XAUUSDT');
  assert.equal(payload.action, 'OPEN');
  assert.equal(payload.direction, 'LONG');
  assert.equal(payload.entryPrice, 3660);
  assert.equal(payload.accountPnl, 2.4);
});

test('multi-symbol bot events extract symbols, filter correctly, and resolve symbolStates', () => {
  const multiState: BotLiveState = {
    updatedAt: 1700000000000,
    mode: 'demo',
    symbol: 'XAUUSDT',
    symbols: ['XAUUSDT', 'BTCUSDT', 'ETHUSDT'],
    interval: '5m',
    wsConnected: true,
    wsPacketCount: 50,
    lastPrice: 3665,
    modelThreshold: 0.52,
    modelTrainedAt: '',
    telegramConfigured: true,
    telegramBound: true,
    botProcessActive: true,
    lastBar: null,
    position: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
    symbolStates: {
      BTCUSDT: {
        symbol: 'BTCUSDT',
        lastPrice: 96420,
        modelThreshold: 0.51,
        modelTrainedAt: '',
        regime: 'TREND_EXPANSION',
        regimeLabel: '单边趋势',
        lastBar: null,
        position: { hasPos: true, side: 'short', contracts: 0.05, entryPrice: 96500, pnl: 14.8 },
      },
    },
    recentEvents: [
      {
        id: 'btc-1',
        timestamp: 10,
        symbol: 'BTCUSDT',
        type: 'order_filled',
        title: '[BTCUSDT] 开仓成交并设止盈止损 · 做空 (SHORT)',
        detail: '成交 0.05 BTC @ $96500.00 | SL $96900.00 / TP $95800.00',
        telegramSent: false,
      },
      {
        id: 'eth-1',
        timestamp: 9,
        type: 'signal',
        title: '[ETHUSDT] AI 审批通过 · 做多 (LONG)',
        detail: '价格 $3420.50 | AI胜率 61.5%',
      },
    ],
  };

  const allRecords = extractLiveTriggerRecords(multiState, 10);
  assert.equal(allRecords.length, 2);
  assert.equal(allRecords[0].symbol, 'BTCUSDT');
  assert.equal(allRecords[1].symbol, 'ETHUSDT');
  assert.equal(allRecords[0].contracts, 0.05);

  const btcOnly = extractLiveTriggerRecords(multiState, 10, 'BTCUSDT');
  assert.equal(btcOnly.length, 1);
  assert.equal(btcOnly[0].id, 'btc-1');

  const tgPayload = buildTelegramPayloadFromBotEvent(multiState.recentEvents[0], multiState);
  assert.ok(tgPayload);
  assert.equal(tgPayload.symbol, 'BTCUSDT');
  assert.equal(tgPayload.direction, 'SHORT');
  assert.equal(tgPayload.accountPnl, 14.8);
});

