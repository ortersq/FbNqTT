import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startLogRotationScheduler } from './src/engine/logRotator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const INTERVAL = '5m';
const MAX_CANDLES = 4500;
const MAX_MONITORED_SYMBOLS = 8;
const DEFAULT_SYMBOLS = ['XAUUSDT', 'BTCUSDT', 'ETHUSDT'];
const SYMBOL_PATTERN = /^[A-Z0-9]{2,15}USDT$/;

interface CandleItem {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyRatio: number;
}

interface SymbolMarketCache {
  cachedCandles: CandleItem[];
  formingCandle: CandleItem | null;
  wsPacketCount: number;
  wsLastMessageAt: number | null;
  lastPrice: number;
  lastRestFetchMs: number;
  lastTickBroadcastMs: number;
}

const DATA_DIR = path.resolve(__dirname, 'data');
const BOT_STATE_PATH = path.join(DATA_DIR, 'bot_live_state.json');
const MONITORED_SYMBOLS_PATH = path.join(DATA_DIR, 'monitored_symbols.json');
const TELEGRAM_CHAT_CACHE = path.join(DATA_DIR, 'telegram_chat_id.txt');
const DEEPSEEK_OVERRIDES_PATH = path.join(DATA_DIR, 'deepseek_overrides.json');
const DEEPSEEK_REPORTS_DIR = path.join(DATA_DIR, 'deepseek_reports');
const DEEPSEEK_LATEST_REPORT_PATH = path.join(DATA_DIR, 'deepseek_latest_report.json');

const DEEPSEEK_SAFETY_BOUNDS: Record<string, [number, number, string]> = {
  min_sl_pct: [0.0035, 0.015, '最小止损幅度比率'],
  sl_atr_buffer: [0.5, 1.5, '止损防扫损 ATR 缓冲'],
  min_rrr: [1.5, 2.8, '最低结构盈亏比要求'],
  tp_fib_ext: [0.35, 0.85, '斐波那契止盈扩展位'],
  fib_min: [0.382, 0.618, '回撤入场深折价下限'],
  fib_max: [0.7, 0.886, '回撤入场上限'],
  sl_fib_level: [1.0, 1.25, '斐波那契止损锚定位'],
  micro_min_wave_atr: [2.0, 4.5, '微周期最小波段高度 ATR'],
  micro_rev_atr: [1.2, 2.5, '微周期反转阈值 ATR'],
  risk_per_trade: [0.005, 0.025, '单笔风险占用比率'],
};

function sanitizeSymbolList(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const upper = item.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const withQuote = upper.endsWith('USDT') ? upper : `${upper}USDT`;
    if (SYMBOL_PATTERN.test(withQuote) && !seen.has(withQuote)) {
      seen.add(withQuote);
      out.push(withQuote);
      if (out.length >= MAX_MONITORED_SYMBOLS) break;
    }
  }
  return out;
}

function loadInitialMonitoredSymbols(): string[] {
  if (fs.existsSync(MONITORED_SYMBOLS_PATH)) {
    try {
      const raw = JSON.parse(fs.readFileSync(MONITORED_SYMBOLS_PATH, 'utf-8'));
      const parsed = sanitizeSymbolList(raw);
      if (parsed.length > 0) return parsed;
    } catch {
      // fall through to env/default
    }
  }
  const envRaw = (process.env.SYMBOLS || '').trim();
  if (envRaw) {
    const parsed = sanitizeSymbolList(envRaw.split(','));
    if (parsed.length > 0) return parsed;
  }
  return [...DEFAULT_SYMBOLS];
}

let monitoredSymbols: string[] = loadInitialMonitoredSymbols();

function persistMonitoredSymbols(symbols: string[]) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${MONITORED_SYMBOLS_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(symbols, null, 2), 'utf-8');
    fs.renameSync(tmp, MONITORED_SYMBOLS_PATH);
  } catch {
    // ignore disk write warning
  }
}

function getServerCredentialState() {
  const apiKey = (process.env.BINANCE_API_KEY || '').trim();
  const apiSecret = (process.env.BINANCE_API_SECRET || '').trim();
  const isTestnet = (process.env.DEMO_MODE || 'true').toLowerCase() === 'true';
  const configured = apiKey.length > 0 && apiSecret.length > 0;
  return { isTestnet, configured };
}

const SSE_HEARTBEAT_MS = 25_000;

const marketCaches = new Map<string, SymbolMarketCache>();

function getOrCreateCache(symbol: string): SymbolMarketCache {
  const upper = symbol.trim().toUpperCase();
  let entry = marketCaches.get(upper);
  if (!entry) {
    entry = {
      cachedCandles: [],
      formingCandle: null,
      wsPacketCount: 0,
      wsLastMessageAt: null,
      lastPrice: 0,
      lastRestFetchMs: 0,
      lastTickBroadcastMs: 0,
    };
    marketCaches.set(upper, entry);
  }
  return entry;
}

let binanceBannedUntilMs = 0;
let wsConnected = false;
let wsPacketCount = 0;
let wsLastMessageAt: number | null = null;
let wsConnectedAt: number | null = null;
let activeWs: globalThis.WebSocket | null = null;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsWatchdogTimer: ReturnType<typeof setInterval> | null = null;
let wsGeneration = 0;

function getCombinedWsUrl(): string {
  const streams = monitoredSymbols.map((s) => `${s.toLowerCase()}@kline_${INTERVAL}`).join('/');
  return `wss://fstream.binance.com/market/stream?streams=${streams}`;
}

function getWsTelemetrySnapshot() {
  const symbolTelemetry: Record<
    string,
    { symbol: string; wsPacketCount: number; wsLastMessageAt: number | null; lastPrice: number }
  > = {};
  for (const sym of monitoredSymbols) {
    const cache = getOrCreateCache(sym);
    symbolTelemetry[sym] = {
      symbol: sym,
      wsPacketCount: cache.wsPacketCount,
      wsLastMessageAt: cache.wsLastMessageAt,
      lastPrice: cache.lastPrice,
    };
  }
  return {
    wsConnected,
    wsPacketCount,
    wsHeartbeatIntervalMs: SSE_HEARTBEAT_MS,
    wsLastMessageAt,
    symbolTelemetry,
  };
}

const sseClients = new Set<Response>();

function broadcastSse(eventName: string, data: unknown) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

let botWatcherStarted = false;

function getTelegramState() {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  let chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!chatId && fs.existsSync(TELEGRAM_CHAT_CACHE)) {
    try {
      chatId = fs.readFileSync(TELEGRAM_CHAT_CACHE, 'utf-8').trim();
    } catch {
      chatId = '';
    }
  }
  return {
    token,
    chatId,
    telegramConfigured: token.length > 0,
    telegramBound: token.length > 0 && chatId.length > 0,
  };
}

function readBotStateFromDisk() {
  const { isTestnet } = getServerCredentialState();
  const { telegramConfigured, telegramBound } = getTelegramState();
  const primary = monitoredSymbols[0] || 'XAUUSDT';
  const fallback = {
    updatedAt: null as number | null,
    mode: isTestnet ? 'demo' : 'live',
    symbol: primary,
    symbols: monitoredSymbols,
    interval: INTERVAL,
    wsConnected: false,
    wsPacketCount: 0,
    lastPrice: 0,
    modelThreshold: 0.5,
    modelTrainedAt: '',
    telegramConfigured,
    telegramBound,
    lastBar: null,
    position: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
    symbolStates: {} as Record<string, unknown>,
    openOrders: [] as unknown[],
    recentEvents: [] as unknown[],
    botProcessActive: false,
  };

  if (!fs.existsSync(BOT_STATE_PATH)) {
    return fallback;
  }

  try {
    const raw = fs.readFileSync(BOT_STATE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : null;
    const botProcessActive = updatedAt !== null && Date.now() - updatedAt <= 180_000;
    return {
      ...fallback,
      ...parsed,
      telegramConfigured,
      telegramBound: telegramConfigured && (telegramBound || Boolean(parsed.telegramBound)),
      botProcessActive,
    };
  } catch {
    return fallback;
  }
}

function ensureBotStateWatcher() {
  if (botWatcherStarted) return;
  botWatcherStarted = true;
  fs.watchFile(BOT_STATE_PATH, { interval: 2000 }, () => {
    broadcastSse('bot_state', readBotStateFromDisk());
  });
}

function upsertClosedCandle(cache: SymbolMarketCache, candle: CandleItem) {
  const len = cache.cachedCandles.length;
  if (len > 0 && cache.cachedCandles[len - 1].timestamp === candle.timestamp) {
    cache.cachedCandles[len - 1] = candle;
  } else if (len === 0 || candle.timestamp > cache.cachedCandles[len - 1].timestamp) {
    cache.cachedCandles.push(candle);
    if (cache.cachedCandles.length > MAX_CANDLES) {
      cache.cachedCandles = cache.cachedCandles.slice(cache.cachedCandles.length - MAX_CANDLES);
    }
  } else {
    const idx = cache.cachedCandles.findIndex((c) => c.timestamp === candle.timestamp);
    if (idx >= 0) {
      cache.cachedCandles[idx] = candle;
    } else {
      cache.cachedCandles.push(candle);
      cache.cachedCandles.sort((a, b) => a.timestamp - b.timestamp);
      if (cache.cachedCandles.length > MAX_CANDLES) {
        cache.cachedCandles = cache.cachedCandles.slice(cache.cachedCandles.length - MAX_CANDLES);
      }
    }
  }
}

function connectBinanceWebSocket(forceRestart = false) {
  const { configured } = getServerCredentialState();
  if (!configured) return;
  if (typeof globalThis.WebSocket === 'undefined') return;

  if (activeWs && !forceRestart) {
    return;
  }

  wsGeneration += 1;
  const currentGen = wsGeneration;

  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }

  if (activeWs) {
    try {
      activeWs.close();
    } catch {
      // ignore
    }
    activeWs = null;
  }

  const wsUrl = getCombinedWsUrl();

  const connect = () => {
    if (currentGen !== wsGeneration) return;
    try {
      const ws = new globalThis.WebSocket(wsUrl);
      activeWs = ws;

      ws.addEventListener('open', () => {
        if (currentGen !== wsGeneration) return;
        wsConnected = true;
        wsConnectedAt = Date.now();
        console.log(`[WS] 已连接币安多币种组合行情流: ${wsUrl}`);
        broadcastSse('telemetry', getWsTelemetrySnapshot());
      });

      ws.addEventListener('message', (ev) => {
        if (currentGen !== wsGeneration) return;
        try {
          const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
          const msg = JSON.parse(text);
          const payload = msg?.data ?? msg;
          const k = payload?.k;
          if (!k) return;

          const symFromStream =
            typeof msg?.stream === 'string' ? msg.stream.split('@')[0].toUpperCase() : '';
          const symRaw =
            typeof k.s === 'string'
              ? k.s.toUpperCase()
              : typeof payload.s === 'string'
                ? payload.s.toUpperCase()
                : symFromStream;
          if (!SYMBOL_PATTERN.test(symRaw)) return;

          const cache = getOrCreateCache(symRaw);
          const now = Date.now();

          wsPacketCount += 1;
          wsLastMessageAt = now;
          cache.wsPacketCount += 1;
          cache.wsLastMessageAt = now;

          const volume = Number(k.v);
          const takerBuyBase = Number(k.V ?? 0);
          const takerBuyRatio =
            volume > 0 ? Math.min(1, Math.max(0, takerBuyBase / volume)) : 0.5;

          const candle: CandleItem = {
            timestamp: Number(k.t),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume,
            takerBuyRatio,
          };

          if (
            !Number.isFinite(candle.timestamp) ||
            !Number.isFinite(candle.open) ||
            !Number.isFinite(candle.close)
          ) {
            return;
          }

          cache.lastPrice = candle.close;

          const isFinal = Boolean(k.x);
          if (cache.formingCandle && candle.timestamp > cache.formingCandle.timestamp) {
            upsertClosedCandle(cache, cache.formingCandle);
            broadcastSse('kline', { symbol: symRaw, isFinal: true, candle: cache.formingCandle });
          }

          cache.formingCandle = isFinal ? null : candle;

          if (isFinal) {
            upsertClosedCandle(cache, candle);
            broadcastSse('kline', { symbol: symRaw, isFinal: true, candle });
            broadcastSse('telemetry', getWsTelemetrySnapshot());
          } else if (now - cache.lastTickBroadcastMs >= 1000) {
            cache.lastTickBroadcastMs = now;
            broadcastSse('kline', { symbol: symRaw, isFinal: false, candle });
            broadcastSse('telemetry', getWsTelemetrySnapshot());
          }
        } catch {
          // ignore malformed WS frames
        }
      });

      const scheduleReconnect = () => {
        if (currentGen !== wsGeneration) return;
        wsConnected = false;
        activeWs = null;
        broadcastSse('telemetry', getWsTelemetrySnapshot());
        if (wsReconnectTimer) return;
        wsReconnectTimer = setTimeout(() => {
          wsReconnectTimer = null;
          connect();
        }, 5000);
      };

      ws.addEventListener('close', () => {
        scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        if (currentGen !== wsGeneration) return;
        wsConnected = false;
        try {
          ws.close();
        } catch {
          // ignore
        }
        scheduleReconnect();
      });
    } catch {
      if (currentGen === wsGeneration) {
        wsReconnectTimer = setTimeout(connect, 5000);
      }
    }
  };

  connect();

  if (!wsWatchdogTimer) {
    wsWatchdogTimer = setInterval(() => {
      if (!activeWs || !wsConnected) return;
      const lastActivity = wsLastMessageAt ?? wsConnectedAt ?? 0;
      if (lastActivity > 0 && Date.now() - lastActivity > 90_000) {
        console.warn('[WS 看门狗] 超过 90 秒未收到行情数据包，正在强制重连币安组合流...');
        wsConnectedAt = Date.now();
        connectBinanceWebSocket(true);
      }
    }, 15_000);
  }
}

function parseBinanceBanMs(bodyText: string, statusCode: number): number {
  const match = /banned until (\d+)/.exec(bodyText);
  if (match) {
    return Number(match[1]) + 10000;
  }
  if (statusCode === 418) return Date.now() + 300000;
  if (statusCode === 429) return Date.now() + 120000;
  return 0;
}

async function seedHistoricalCandlesIfNeeded(
  symbol: string,
  totalLimit: number
): Promise<{ ok: boolean; error?: string }> {
  const cache = getOrCreateCache(symbol);
  const now = Date.now();
  const latestCachedTs =
    cache.cachedCandles.length > 0
      ? cache.cachedCandles[cache.cachedCandles.length - 1].timestamp
      : 0;
  const cacheFresh =
    cache.cachedCandles.length >= Math.min(totalLimit, 200) &&
    now - latestCachedTs < 10 * 60 * 1000;

  if (cacheFresh || (cache.cachedCandles.length > 0 && now - cache.lastRestFetchMs < 60_000)) {
    return { ok: true };
  }

  if (now < binanceBannedUntilMs) {
    if (cache.cachedCandles.length > 0) {
      return { ok: true };
    }
    const waitSec = Math.ceil((binanceBannedUntilMs - now) / 1000);
    return {
      ok: false,
      error: `币安 REST 接口处于冷却期（约剩余 ${waitSec} 秒），WebSocket 正在后台待命接收新 K 线，请稍后自动刷新。`,
    };
  }

  cache.lastRestFetchMs = now;
  const host = 'https://fapi.binance.com';

  try {
    const allRaw: (string | number)[][] = [];
    let endTime: number | undefined;
    const maxBatches = Math.ceil(totalLimit / 1500);

    for (let b = 0; b < maxBatches; b++) {
      const batchLimit = Math.min(1500, totalLimit - allRaw.length);
      if (batchLimit <= 0) break;

      const queryParams = new URLSearchParams({
        symbol,
        interval: INTERVAL,
        limit: String(batchLimit),
      });
      if (endTime !== undefined) {
        queryParams.set('endTime', String(endTime));
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      const upstream = await fetch(`${host}/fapi/v1/klines?${queryParams.toString()}`, {
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!upstream.ok) {
        const statusCode = upstream.status;
        const errText = await upstream.text().catch(() => '');
        const banUntil = parseBinanceBanMs(errText, statusCode);
        if (banUntil > 0) {
          binanceBannedUntilMs = Math.max(binanceBannedUntilMs, banUntil);
        }
        if (allRaw.length > 0) break;
        if (cache.cachedCandles.length > 0) return { ok: true };
        return {
          ok: false,
          error:
            banUntil > 0
              ? `币安接口频控 (${statusCode})，服务端已启动冷却保护并切换 WebSocket 接收后续推送，请稍候片刻再刷新。`
              : `币安合约接口返回异常状态 (${statusCode})，请确认 ${symbol} 交易对存在及网络连通性。`,
        };
      }

      const rawData = (await upstream.json()) as unknown;
      if (!Array.isArray(rawData) || rawData.length === 0) break;

      const validRows = rawData.filter(
        (item): item is (string | number)[] => Array.isArray(item) && item.length >= 6
      );
      if (validRows.length === 0) break;

      allRaw.unshift(...validRows);
      const earliestTs = Number(validRows[0][0]);
      if (!Number.isFinite(earliestTs) || validRows.length < batchLimit) break;
      endTime = earliestTs - 1;
    }

    if (allRaw.length === 0) {
      return cache.cachedCandles.length > 0
        ? { ok: true }
        : { ok: false, error: `币安接口返回空数据集 (${symbol})。` };
    }

    const seenTs = new Set<number>();
    const candles = allRaw
      .map((item) => {
        const volume = Number(item[5]);
        const takerBuyBase = Number(item[9] ?? 0);
        const takerBuyRatio =
          volume > 0 ? Math.min(1, Math.max(0, takerBuyBase / volume)) : 0.5;

        return {
          timestamp: Number(item[0]),
          open: Number(item[1]),
          high: Number(item[2]),
          low: Number(item[3]),
          close: Number(item[4]),
          volume,
          takerBuyRatio,
        };
      })
      .filter((c) => {
        if (
          !Number.isFinite(c.timestamp) ||
          !Number.isFinite(c.open) ||
          !Number.isFinite(c.high) ||
          !Number.isFinite(c.low) ||
          !Number.isFinite(c.close) ||
          !Number.isFinite(c.volume) ||
          seenTs.has(c.timestamp)
        ) {
          return false;
        }
        seenTs.add(c.timestamp);
        return true;
      })
      .sort((a, b) => a.timestamp - b.timestamp);

    const closedOnly = candles.filter((c) => c.timestamp + 5 * 60 * 1000 <= Date.now() + 10000);
    cache.cachedCandles = (closedOnly.length > 20 ? closedOnly : candles).slice(-MAX_CANDLES);
    if (cache.cachedCandles.length > 0 && cache.lastPrice <= 0) {
      cache.lastPrice = cache.cachedCandles[cache.cachedCandles.length - 1].close;
    }
    return { ok: true };
  } catch {
    return cache.cachedCandles.length > 0
      ? { ok: true }
      : { ok: false, error: '服务端请求币安接口超时或受网络限制。新加坡部署节点可直接畅通访问。' };
  }
}

function formatPriceServer(price: number): string {
  const abs = Math.abs(price);
  if (!Number.isFinite(abs) || abs <= 0) return '0.00';
  if (abs >= 100) return price.toFixed(2);
  if (abs >= 10) return price.toFixed(3);
  if (abs >= 1) return price.toFixed(4);
  return price.toFixed(5);
}

interface ServerClosedTradeRow {
  id: string;
  symbol: string;
  direction: 'LONG' | 'SHORT' | 'UNKNOWN';
  entryPrice: number | null;
  exitPrice: number | null;
  contracts: number | null;
  realizedPnl: number;
  fee: number;
  netPnl: number;
  pnlR: number | null;
  exitReason: 'TP' | 'TRAIL' | 'SL' | 'CLOSED';
  strategyEngine?: string;
  closedAt: number;
  source: 'exchange' | 'bot_event' | 'merged';
}

const closedTradesCache = new Map<
  string,
  { fetchedAt: number; payload: { ok: boolean; source: string; trades: ServerClosedTradeRow[]; error?: string } }
>();

function getSignedBinanceHosts(isTestnet: boolean): string[] {
  return isTestnet
    ? ['https://demo-fapi.binance.com', 'https://testnet.binancefuture.com']
    : ['https://fapi.binance.com'];
}

async function fetchSignedBinanceEndpoint(
  apiKey: string,
  apiSecret: string,
  isTestnet: boolean,
  endpointPath: string,
  params: Record<string, string | number>
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const now = Date.now();
  if (now < binanceBannedUntilMs) {
    const waitSec = Math.ceil((binanceBannedUntilMs - now) / 1000);
    return { ok: false, error: `币安 REST 接口处于频控冷却中（剩余约 ${waitSec}s）` };
  }

  const hosts = getSignedBinanceHosts(isTestnet);
  let lastError = '币安私有接口请求失败';

  for (const host of hosts) {
    try {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') {
          sp.set(k, String(v));
        }
      }
      sp.set('recvWindow', '10000');
      sp.set('timestamp', String(Date.now()));
      const queryStr = sp.toString();
      const signature = crypto.createHmac('sha256', apiSecret).update(queryStr).digest('hex');
      const url = `${host}${endpointPath}?${queryStr}&signature=${signature}`;

      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 8000);
      const upstream = await fetch(url, {
        headers: { 'X-MBX-APIKEY': apiKey },
        signal: controller.signal,
      });
      clearTimeout(tid);

      if (!upstream.ok) {
        const statusCode = upstream.status;
        const bodyText = await upstream.text().catch(() => '');
        const banUntil = parseBinanceBanMs(bodyText, statusCode);
        if (banUntil > 0) {
          binanceBannedUntilMs = Math.max(binanceBannedUntilMs, banUntil);
          return { ok: false, error: `币安私有接口触发频控 (${statusCode})，已自动冷却保护。` };
        }
        lastError = `币安私有接口异常 (${statusCode})`;
        // Try alternate demo/testnet host on auth/sandbox mismatch
        if (isTestnet && (statusCode === 401 || statusCode === 403 || bodyText.includes('-2015'))) {
          continue;
        }
        return { ok: false, error: lastError };
      }

      const data = (await upstream.json()) as unknown;
      return { ok: true, data };
    } catch {
      lastError = '连接币安账户成交接口超时';
    }
  }

  return { ok: false, error: lastError };
}

async function fetchExchangeClosedTrades(days: number): Promise<{
  ok: boolean;
  source: 'exchange+bot' | 'bot_only' | 'error';
  trades: ServerClosedTradeRow[];
  error?: string;
}> {
  const apiKey = (process.env.BINANCE_API_KEY || '').trim();
  const apiSecret = (process.env.BINANCE_API_SECRET || '').trim();
  const isTestnet = (process.env.DEMO_MODE || 'true').toLowerCase() === 'true';

  const cacheKey = `${isTestnet ? 'demo' : 'live'}:${days}`;
  const cached = closedTradesCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 20_000) {
    return {
      ok: cached.payload.ok,
      source: cached.payload.source as 'exchange+bot' | 'bot_only' | 'error',
      trades: cached.payload.trades,
      error: cached.payload.error,
    };
  }

  const overallEndTime = Date.now();
  const overallStartTime = overallEndTime - days * 86_400_000;
  // Binance Futures restricts startTime..endTime spans on /fapi/v1/income and /fapi/v1/userTrades to <= 7 days.
  // Omitting endTime silently returns only [startTime, startTime + 7d], losing recent trades when days > 7.
  const MAX_CHUNK_MS = 6 * 86_400_000 + 23 * 3600_000;

  async function fetchBinanceWindowedList<T>(
    endpointPath: string,
    baseParams: Record<string, string | number>,
    limit: number,
    dedupeKey: (row: T) => string
  ): Promise<{ ok: boolean; rows: T[]; error?: string }> {
    const collected: T[] = [];
    const seen = new Set<string>();
    let cursorEnd = overallEndTime;

    while (cursorEnd > overallStartTime) {
      const chunkStart = Math.max(overallStartTime, cursorEnd - MAX_CHUNK_MS);
      const res = await fetchSignedBinanceEndpoint(apiKey, apiSecret, isTestnet, endpointPath, {
        ...baseParams,
        startTime: chunkStart,
        endTime: cursorEnd,
        limit,
      });

      if (!res.ok || !Array.isArray(res.data)) {
        if (collected.length === 0) {
          return { ok: false, rows: [], error: res.error };
        }
        break;
      }

      for (const row of res.data as T[]) {
        const key = dedupeKey(row);
        if (!seen.has(key)) {
          seen.add(key);
          collected.push(row);
        }
      }

      if (chunkStart <= overallStartTime) break;
      cursorEnd = chunkStart - 1;
    }

    return { ok: true, rows: collected };
  }

  interface IncomeRowRaw {
    symbol?: string;
    incomeType?: string;
    income?: string | number;
    asset?: string;
    time?: number;
    tranId?: number | string;
    tradeId?: number | string;
  }

  const incomeKey = (r: IncomeRowRaw) =>
    r.tranId !== undefined && r.tranId !== null && String(r.tranId) !== ''
      ? String(r.tranId)
      : `${r.symbol || ''}-${r.incomeType || ''}-${r.time || 0}-${r.income || 0}`;

  const [pnlIncomeRes, commIncomeRes] = await Promise.all([
    fetchBinanceWindowedList<IncomeRowRaw>(
      '/fapi/v1/income',
      { incomeType: 'REALIZED_PNL' },
      1000,
      incomeKey
    ),
    fetchBinanceWindowedList<IncomeRowRaw>(
      '/fapi/v1/income',
      { incomeType: 'COMMISSION' },
      1000,
      incomeKey
    ),
  ]);

  if (!pnlIncomeRes.ok) {
    const failPayload = {
      ok: false,
      source: 'bot_only' as const,
      trades: [] as ServerClosedTradeRow[],
      error: pnlIncomeRes.error || '未能拉取币安账户已实现盈亏流水',
    };
    closedTradesCache.set(cacheKey, { fetchedAt: Date.now(), payload: failPayload });
    return failPayload;
  }

  const pnlRows = pnlIncomeRes.rows.filter(
    (r) => Number.isFinite(Number(r?.income)) && Math.abs(Number(r?.income)) > 1e-8
  );
  const commRows = commIncomeRes.ok
    ? commIncomeRes.rows.filter((r) => Number.isFinite(Number(r?.income)))
    : [];

  const realizedSymbols = Array.from(
    new Set(
      pnlRows
        .map((r) => (typeof r.symbol === 'string' ? r.symbol.trim().toUpperCase() : ''))
        .filter((s) => SYMBOL_PATTERN.test(s))
    )
  ).slice(0, 12);

  const exchangeTrades: ServerClosedTradeRow[] = [];
  const symbolsCoveredByUserTrades = new Set<string>();

  interface UserTradeRaw {
    id?: number | string;
    orderId?: number | string;
    symbol?: string;
    side?: string;
    price?: string | number;
    qty?: string | number;
    realizedPnl?: string | number;
    commission?: string | number;
    commissionAsset?: string;
    time?: number;
  }

  for (const sym of realizedSymbols) {
    const utRes = await fetchBinanceWindowedList<UserTradeRaw>(
      '/fapi/v1/userTrades',
      { symbol: sym },
      1000,
      (t) =>
        t.id !== undefined && t.id !== null && String(t.id) !== ''
          ? String(t.id)
          : `${t.orderId || ''}-${t.time || 0}-${t.qty || 0}-${t.price || 0}`
    );
    if (!utRes.ok) continue;

    symbolsCoveredByUserTrades.add(sym);
    const closingFills = utRes.rows
      .filter((t) => Number.isFinite(Number(t?.realizedPnl)) && Math.abs(Number(t?.realizedPnl)) > 1e-8)
      .sort((a, b) => Number(a.time || 0) - Number(b.time || 0));

    // Group adjacent partial closing fills within 4 seconds on the same symbol & side
    const clusters: UserTradeRaw[][] = [];
    for (const fill of closingFills) {
      const prev = clusters[clusters.length - 1];
      const fillTs = Number(fill.time || 0);
      const fillSide = String(fill.side || '').toUpperCase();
      if (
        prev &&
        Math.abs(fillTs - Number(prev[prev.length - 1].time || 0)) <= 4000 &&
        String(prev[0].side || '').toUpperCase() === fillSide
      ) {
        prev.push(fill);
      } else {
        clusters.push([fill]);
      }
    }

    // Estimate average open commission overhead from commission income rows if available
    const symCommIncomeTotal = commRows
      .filter((c) => String(c.symbol || '').toUpperCase() === sym && String(c.asset || 'USDT').toUpperCase() === 'USDT')
      .reduce((acc, c) => acc + Math.abs(Number(c.income || 0)), 0);
    const utCloseCommTotal = closingFills.reduce((acc, f) => acc + Math.abs(Number(f.commission || 0)), 0);
    const extraOpenCommPerTrade =
      clusters.length > 0 && symCommIncomeTotal > utCloseCommTotal
        ? (symCommIncomeTotal - utCloseCommTotal) / clusters.length
        : 0;

    for (const cluster of clusters) {
      let totalQty = 0;
      let weightedExitPx = 0;
      let realized = 0;
      let closeFee = 0;
      for (const f of cluster) {
        const q = Math.abs(Number(f.qty || 0));
        const px = Number(f.price || 0);
        totalQty += q;
        weightedExitPx += px * q;
        realized += Number(f.realizedPnl || 0);
        closeFee += Math.abs(Number(f.commission || 0));
      }
      const avgExitPx = totalQty > 0 ? weightedExitPx / totalQty : Number(cluster[0].price || 0);
      const totalFee = closeFee + extraOpenCommPerTrade;
      const netPnl = realized - totalFee;
      const closeSide = String(cluster[0].side || '').toUpperCase();
      // Closing a LONG position executes a SELL fill; closing SHORT executes a BUY fill
      const direction: 'LONG' | 'SHORT' | 'UNKNOWN' =
        closeSide === 'SELL' ? 'LONG' : closeSide === 'BUY' ? 'SHORT' : 'UNKNOWN';
      const closedAt = Number(cluster[cluster.length - 1].time || Date.now());
      const firstId = String(cluster[0].orderId || cluster[0].id || closedAt);

      exchangeTrades.push({
        id: `ex-${sym}-${firstId}-${closedAt}`,
        symbol: sym,
        direction,
        entryPrice: null,
        exitPrice: Number.isFinite(avgExitPx) && avgExitPx > 0 ? avgExitPx : null,
        contracts: totalQty > 0 ? totalQty : null,
        realizedPnl: realized,
        fee: totalFee,
        netPnl,
        pnlR: null,
        exitReason: 'CLOSED',
        closedAt,
        source: 'exchange',
      });
    }
  }

  // Fallback for any symbol whose userTrades query failed: reconstruct from income rows
  const fallbackPnlRows = pnlRows.filter((r) => {
    const sym = String(r.symbol || '').trim().toUpperCase();
    return SYMBOL_PATTERN.test(sym) && !symbolsCoveredByUserTrades.has(sym);
  });
  const incomeClusters = new Map<string, { symbol: string; realized: number; fee: number; closedAt: number }>();
  for (const r of fallbackPnlRows) {
    const sym = String(r.symbol || '').trim().toUpperCase();
    const ts = Number(r.time || Date.now());
    const bucket = `${sym}-${Math.floor(ts / 5000)}`;
    const prev = incomeClusters.get(bucket) || { symbol: sym, realized: 0, fee: 0, closedAt: ts };
    prev.realized += Number(r.income || 0);
    prev.closedAt = Math.max(prev.closedAt, ts);
    incomeClusters.set(bucket, prev);
  }
  for (const c of commRows) {
    const sym = String(c.symbol || '').trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(sym) || symbolsCoveredByUserTrades.has(sym)) continue;
    const ts = Number(c.time || Date.now());
    const bucket = `${sym}-${Math.floor(ts / 5000)}`;
    const existing = incomeClusters.get(bucket);
    if (existing) {
      existing.fee += Math.abs(Number(c.income || 0));
    }
  }
  for (const [key, item] of incomeClusters.entries()) {
    exchangeTrades.push({
      id: `inc-${key}`,
      symbol: item.symbol,
      direction: 'UNKNOWN',
      entryPrice: null,
      exitPrice: null,
      contracts: null,
      realizedPnl: item.realized,
      fee: item.fee,
      netPnl: item.realized - item.fee,
      pnlR: null,
      exitReason: 'CLOSED',
      closedAt: item.closedAt,
      source: 'exchange',
    });
  }

  exchangeTrades.sort((a, b) => b.closedAt - a.closedAt);

  const okPayload = {
    ok: true,
    source: 'exchange+bot' as const,
    trades: exchangeTrades,
  };
  closedTradesCache.set(cacheKey, { fetchedAt: Date.now(), payload: okPayload });
  return okPayload;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  connectBinanceWebSocket();
  ensureBotStateWatcher();
  startLogRotationScheduler(path.resolve(__dirname, 'logs'));

  // 仅返回服务端是否已配置密钥的布尔状态、多币种列表与真实 WS 吞吐状态，绝不向前台暴露任何密钥
  app.get('/api/status', (_req: Request, res: Response) => {
    const { configured, isTestnet } = getServerCredentialState();
    const { telegramConfigured, telegramBound } = getTelegramState();
    const deepseekConfigured = Boolean((process.env.DEEPSEEK_API_KEY || '').trim());
    const deepseekModel = (process.env.DEEPSEEK_MODEL || 'deepseek-chat').trim();
    const deepseekAutoOptimize = (process.env.DEEPSEEK_AUTO_OPTIMIZE_ENABLED || 'true').toLowerCase() === 'true';

    res.json({
      configured,
      isTestnet,
      symbol: monitoredSymbols[0] || 'XAUUSDT',
      symbols: monitoredSymbols,
      maxConcurrentPositions: Math.max(1, monitoredSymbols.length),
      interval: INTERVAL,
      telegramConfigured,
      telegramBound,
      deepseekConfigured,
      deepseekModel,
      deepseekAutoOptimize,
      ...getWsTelemetrySnapshot(),
    });
  });

  // 动态调整服务端同时监控的交易对列表（如 XAUUSDT, BTCUSDT, ETHUSDT, SOLUSDT）
  app.post('/api/market/symbols', (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const sanitized = sanitizeSymbolList(body.symbols);
    if (sanitized.length === 0) {
      res.status(400).json({
        ok: false,
        symbols: monitoredSymbols,
        error: '请至少保留一个有效的币安 USDT 永续合约交易对（例如 XAUUSDT、BTCUSDT、ETHUSDT）。',
      });
      return;
    }

    monitoredSymbols = sanitized;
    persistMonitoredSymbols(monitoredSymbols);
    connectBinanceWebSocket(true);
    broadcastSse('telemetry', getWsTelemetrySnapshot());
    res.json({
      ok: true,
      symbols: monitoredSymbols,
      maxConcurrentPositions: Math.max(1, monitoredSymbols.length),
    });
  });

  // 返回 Python 实盘守护进程 (xau-bot) 的实时状态快照、各币种决策、真实持仓与信号开仓战报流水
  app.get('/api/bot/state', (_req: Request, res: Response) => {
    res.json(readBotStateFromDisk());
  });

  // 服务端拉取币安账户真实已实现盈亏 & 手续费记录（配合 xau-bot 平仓事件进行盈利归因诊断）
  app.get('/api/bot/closed-trades', async (req: Request, res: Response) => {
    const { configured, isTestnet } = getServerCredentialState();
    const rawDays = Number(req.query.days);
    const days = Number.isFinite(rawDays) ? Math.min(30, Math.max(1, Math.floor(rawDays))) : 7;

    if (!configured) {
      res.json({
        ok: false,
        configured: false,
        isTestnet,
        source: 'unconfigured',
        days,
        updatedAt: Date.now(),
        trades: [],
        error: '服务端尚未配置币安 API 密钥，无法查询账户已实现盈亏与手续费流水。',
      });
      return;
    }

    const result = await fetchExchangeClosedTrades(days);
    res.json({
      ok: result.ok,
      configured: true,
      isTestnet,
      source: result.source,
      days,
      updatedAt: Date.now(),
      trades: result.trades,
      error: result.error,
    });
  });

  // DeepSeek AI 策略自适应状态与最新报告
  app.get('/api/bot/deepseek/status', (_req: Request, res: Response) => {
    const configured = Boolean((process.env.DEEPSEEK_API_KEY || '').trim());
    const model = (process.env.DEEPSEEK_MODEL || 'deepseek-chat').trim();
    const baseUrl = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').trim();
    const autoOptimize = (process.env.DEEPSEEK_AUTO_OPTIMIZE_ENABLED || 'true').toLowerCase() === 'true';
    const targetUrl = (process.env.DEEPSEEK_TARGET_URL || 'http://127.0.0.1:3000').trim();

    let latestReport = null;
    if (fs.existsSync(DEEPSEEK_LATEST_REPORT_PATH)) {
      try {
        latestReport = JSON.parse(fs.readFileSync(DEEPSEEK_LATEST_REPORT_PATH, 'utf-8'));
      } catch {
        // ignore
      }
    }

    let overrides = null;
    if (fs.existsSync(DEEPSEEK_OVERRIDES_PATH)) {
      try {
        overrides = JSON.parse(fs.readFileSync(DEEPSEEK_OVERRIDES_PATH, 'utf-8'));
      } catch {
        // ignore
      }
    }

    res.json({
      configured,
      model,
      baseUrl,
      autoOptimize,
      targetUrl,
      latestReport,
      overrides,
      safetyBounds: DEEPSEEK_SAFETY_BOUNDS,
    });
  });

  // 执行立即 DeepSeek 智能诊断与参数调优
  app.post('/api/bot/deepseek/analyze', (req: Request, res: Response) => {
    const apiKey = (process.env.DEEPSEEK_API_KEY || '').trim();
    if (!apiKey) {
      res.status(400).json({
        ok: false,
        error: '服务端 .env 尚未配置 DEEPSEEK_API_KEY。请在服务器 .env 中填入您的 DeepSeek API 密钥后重启。',
      });
      return;
    }

    const rawDays = Number(req.body?.days);
    const days = Number.isFinite(rawDays) ? Math.min(30, Math.max(1, Math.floor(rawDays))) : 7;
    const autoApply = Boolean(req.body?.autoApply);

    const pythonBin = fs.existsSync(path.resolve(__dirname, 'venv/bin/python'))
      ? path.resolve(__dirname, 'venv/bin/python')
      : 'python3';

    const args = ['auto_deepseek_optimizer.py', '--days', String(days), '--json'];
    if (autoApply) {
      args.push('--apply');
    }

    execFile(
      pythonBin,
      args,
      {
        cwd: __dirname,
        timeout: 90000,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (fs.existsSync(DEEPSEEK_LATEST_REPORT_PATH)) {
            try {
              const rep = JSON.parse(fs.readFileSync(DEEPSEEK_LATEST_REPORT_PATH, 'utf-8'));
              if (rep?.error) {
                res.status(500).json({ ok: false, error: rep.error, report: rep });
                return;
              }
            } catch {
              // ignore
            }
          }
          res.status(500).json({
            ok: false,
            error: `DeepSeek 分析执行失败: ${error.message} ${stderr ? `(${stderr.slice(0, 200)})` : ''}`,
          });
          return;
        }

        try {
          let parsed = null;
          const trimmed = stdout.trim();
          const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            parsed = JSON.parse(jsonMatch[0]);
          } else if (fs.existsSync(DEEPSEEK_LATEST_REPORT_PATH)) {
            parsed = JSON.parse(fs.readFileSync(DEEPSEEK_LATEST_REPORT_PATH, 'utf-8'));
          }

          if (parsed && parsed.success) {
            broadcastSse('bot_event', {
              symbol: monitoredSymbols[0] || 'XAUUSDT',
              eventType: 'deepseek_diagnosis',
              title: `DeepSeek 诊断完成 · 评分 ${parsed.healthScore || 75}`,
              detail: parsed.summary || 'DeepSeek 已完成每日量化策略诊断',
              timestamp: Date.now(),
            });
            res.json({ ok: true, report: parsed });
          } else {
            res.status(502).json({
              ok: false,
              error: parsed?.error || '未能生成有效的 DeepSeek 诊断报告',
              report: parsed,
            });
          }
        } catch (parseErr) {
          res.status(500).json({
            ok: false,
            error: `解析 DeepSeek 返回结果异常: ${String(parseErr)}`,
            rawOutput: stdout.slice(0, 500),
          });
        }
      }
    );
  });

  // 安全应用 DeepSeek 推荐参数到实盘运行中
  app.post('/api/bot/deepseek/apply', (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawParams = (body.parameters && typeof body.parameters === 'object' ? body.parameters : {}) as Record<string, unknown>;
    const rawEngines = (body.engines && typeof body.engines === 'object' ? body.engines : {}) as Record<string, unknown>;

    const validatedParams: Record<string, number> = {};
    const warnings: string[] = [];

    for (const [k, [minV, maxV, desc]] of Object.entries(DEEPSEEK_SAFETY_BOUNDS)) {
      if (k in rawParams) {
        const val = Number(rawParams[k]);
        if (Number.isFinite(val)) {
          if (val < minV) {
            warnings.push(`${desc} (${k}) 设定值 ${val} 低于安全下限 ${minV}，已自动兜底为 ${minV}`);
            validatedParams[k] = minV;
          } else if (val > maxV) {
            warnings.push(`${desc} (${k}) 设定值 ${val} 高于安全上限 ${maxV}，已自动兜底为 ${maxV}`);
            validatedParams[k] = maxV;
          } else {
            validatedParams[k] = k === 'min_sl_pct' ? Math.round(val * 100000) / 100000 : Math.round(val * 1000) / 1000;
          }
        }
      }
    }

    const validatedEngines: Record<string, boolean> = {};
    for (const k of ['enable_fib_engine', 'enable_squeeze_engine', 'enable_sweep_engine', 'trailing_stop_enabled']) {
      if (k in rawEngines) {
        validatedEngines[k] = Boolean(rawEngines[k]);
      }
    }

    if (Object.keys(validatedParams).length === 0 && Object.keys(validatedEngines).length === 0) {
      res.status(400).json({ ok: false, error: '未提供任何有效的安全参数更新。' });
      return;
    }

    const overridesPayload = {
      updatedAt: Date.now(),
      updatedAtIso: new Date().toISOString(),
      appliedBy: 'web_console_user',
      healthScore: Number(body.healthScore) || 80,
      summary: typeof body.summary === 'string' ? body.summary.slice(0, 200) : '用户在控制台手动安全应用 DeepSeek 优化参数',
      parameters: validatedParams,
      engines: validatedEngines,
    };

    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DEEPSEEK_OVERRIDES_PATH, JSON.stringify(overridesPayload, null, 2), 'utf-8');

    broadcastSse('bot_event', {
      symbol: monitoredSymbols[0] || 'XAUUSDT',
      eventType: 'deepseek_applied',
      title: '已安全应用 DeepSeek 策略优化参数',
      detail: Object.entries(validatedParams).map(([k, v]) => `${k}=${v}`).join(', '),
      timestamp: Date.now(),
    });

    res.json({
      ok: true,
      overrides: overridesPayload,
      warnings,
      message: '已成功将优化参数安全写入策略配置，Python 实盘机器人与前端引擎将自动热更新生效。',
    });
  });

  // 恢复策略基准默认参数
  app.post('/api/bot/deepseek/revert', (_req: Request, res: Response) => {
    if (fs.existsSync(DEEPSEEK_OVERRIDES_PATH)) {
      try {
        fs.unlinkSync(DEEPSEEK_OVERRIDES_PATH);
      } catch {
        fs.writeFileSync(DEEPSEEK_OVERRIDES_PATH, JSON.stringify({ updatedAt: Date.now(), parameters: {}, engines: {} }), 'utf-8');
      }
    }

    broadcastSse('bot_event', {
      symbol: monitoredSymbols[0] || 'XAUUSDT',
      eventType: 'deepseek_reverted',
      title: '已恢复策略默认基准参数',
      detail: '已清除 DeepSeek 微调参数覆盖，回到 v7 官方基准配置',
      timestamp: Date.now(),
    });

    res.json({ ok: true, message: '已成功清除 DeepSeek 微调覆盖，恢复官方默认基准策略参数。' });
  });

  // 获取历史 DeepSeek 诊断报告列表
  app.get('/api/bot/deepseek/reports', (_req: Request, res: Response) => {
    if (!fs.existsSync(DEEPSEEK_REPORTS_DIR)) {
      res.json({ ok: true, reports: [] });
      return;
    }

    try {
      const files = fs.readdirSync(DEEPSEEK_REPORTS_DIR).filter((f) => f.endsWith('.json'));
      const reports = [];
      for (const f of files) {
        try {
          const content = JSON.parse(fs.readFileSync(path.join(DEEPSEEK_REPORTS_DIR, f), 'utf-8'));
          reports.push({
            filename: f,
            generatedAt: content.generatedAt || 0,
            generatedAtIso: content.generatedAtIso || '',
            healthScore: content.healthScore || 0,
            summary: content.summary || '',
            autoApplied: Boolean(content.autoApplied),
          });
        } catch {
          // ignore corrupted files
        }
      }
      reports.sort((a, b) => b.generatedAt - a.generatedAt);
      res.json({ ok: true, reports: reports.slice(0, 30) });
    } catch (e) {
      res.status(500).json({ ok: false, error: `读取历史报告失败: ${String(e)}` });
    }
  });


  // 服务端代理执行 Telegram 测试推送与自动绑定（Token 仅从服务端 .env 读取，绝不经过浏览器）
  app.post('/api/bot/telegram-test', async (_req: Request, res: Response) => {
    const { token, chatId: initialChatId } = getTelegramState();
    if (!token) {
      res.status(400).json({
        ok: false,
        error: '服务端 .env 尚未配置 TELEGRAM_BOT_TOKEN，请先在服务器 .env 中配置后重启 xau-web 与 xau-bot。',
      });
      return;
    }

    let chatId = initialChatId;
    if (!chatId) {
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 8000);
        const updatesRes = await fetch(`https://api.telegram.org/bot${token}/getUpdates?limit=20`, {
          signal: controller.signal,
        });
        clearTimeout(tid);
        if (updatesRes.ok) {
          const updatesData = (await updatesRes.json()) as {
            ok?: boolean;
            result?: Array<{ message?: { chat?: { id?: number | string } }; channel_post?: { chat?: { id?: number | string } } }>;
          };
          const items = Array.isArray(updatesData.result) ? updatesData.result : [];
          for (let i = items.length - 1; i >= 0; i--) {
            const msg = items[i]?.message || items[i]?.channel_post;
            const foundId = msg?.chat?.id;
            if (foundId !== undefined && foundId !== null) {
              chatId = String(foundId);
              fs.mkdirSync(DATA_DIR, { recursive: true });
              fs.writeFileSync(TELEGRAM_CHAT_CACHE, chatId, 'utf-8');
              break;
            }
          }
        }
      } catch {
        // ignore and check below
      }
    }

    if (!chatId) {
      res.status(400).json({
        ok: false,
        error: '已配置 Token，但尚未绑定接收人。请先在 Telegram 中打开您的机器人并发送一条 /start 消息，然后再点击测试。',
      });
      return;
    }

    const botState = readBotStateFromDisk();
    const modeLabel = botState.mode === 'live' ? '真实实盘 (Live)' : '模拟盘 (Demo)';
    const symbolListText = monitoredSymbols.join(' / ');
    const priceLines: string[] = [];
    for (const sym of monitoredSymbols) {
      const cache = marketCaches.get(sym);
      const p = cache?.lastPrice || 0;
      if (p > 0) priceLines.push(`${sym}: $${formatPriceServer(p)}`);
    }

    const decisionLine =
      botState.lastBar && typeof (botState.lastBar as { decisionSummary?: unknown }).decisionSummary === 'string'
        ? `\n最新5m扫描: ${(botState.lastBar as { decisionSummary: string }).decisionSummary}`
        : '';

    const messageText =
      `🔔 <b>[多币种量化控制台] Telegram 推送测试成功！</b>\n` +
      `监控标的: ${symbolListText}\n` +
      `当前模式: ${modeLabel}\n` +
      `最新行情: ${priceLines.length > 0 ? priceLines.join(' | ') : botState.lastPrice > 0 ? `$${formatPriceServer(Number(botState.lastPrice))}` : '等待行情首包'}` +
      `${decisionLine}`;

    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 8000);
      const sendRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: messageText,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });
      clearTimeout(tid);

      if (!sendRes.ok) {
        res.status(502).json({
          ok: false,
          error: `Telegram 接口返回异常状态 (${sendRes.status})，请检查服务端 TELEGRAM_BOT_TOKEN 是否正确或机器人是否被停用。`,
        });
        return;
      }

      broadcastSse('bot_state', readBotStateFromDisk());
      res.json({
        ok: true,
        telegramBound: true,
        message: '测试通知已发送到您的 Telegram 机器人！后续任意监控币种的开仓信号、AI 拦截与成交都会实时推送。',
      });
    } catch {
      res.status(502).json({
        ok: false,
        error: '服务端请求 Telegram 接口超时或网络不可达，请确认服务器所在网络可访问 api.telegram.org。',
      });
    }
  });

  const notifiedSignalIds = new Set<string>();
  const escapeTelegramHtml = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // 服务端代理推送开仓/平仓信号至 Telegram（校验字段、防重复轰炸、Token 永不暴露到前台）
  app.post('/api/bot/telegram-notify', async (req: Request, res: Response) => {
    const { token, chatId: initialChatId } = getTelegramState();
    if (!token) {
      res.status(400).json({
        ok: false,
        error: '服务端 .env 尚未配置 TELEGRAM_BOT_TOKEN，暂无法推送 Telegram 通知。',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawSymCandidate = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
    const rawSymbol = SYMBOL_PATTERN.test(rawSymCandidate) ? rawSymCandidate : monitoredSymbols[0] || 'XAUUSDT';
    const assetUnit = rawSymbol.endsWith('USDT') ? rawSymbol.slice(0, -4) : rawSymbol;
    const rawAction = body.action === 'CLOSE' ? 'CLOSE' : body.action === 'SIGNAL' ? 'SIGNAL' : 'OPEN';
    const rawDirection = body.direction === 'SHORT' ? 'SHORT' : 'LONG';
    const entryPrice = Number(body.entryPrice);
    const signalId = typeof body.signalId === 'string' ? body.signalId.trim().slice(0, 120) : '';

    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      res.status(400).json({
        ok: false,
        error: '无效的入场价格参数，已取消推送。',
      });
      return;
    }

    if (signalId && notifiedSignalIds.has(signalId)) {
      res.json({ ok: true, deduplicated: true, message: '该信号已推送，跳过重复通知。' });
      return;
    }

    let chatId = initialChatId;
    if (!chatId) {
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 8000);
        const updatesRes = await fetch(`https://api.telegram.org/bot${token}/getUpdates?limit=20`, {
          signal: controller.signal,
        });
        clearTimeout(tid);
        if (updatesRes.ok) {
          const updatesData = (await updatesRes.json()) as {
            result?: Array<{ message?: { chat?: { id?: number | string } }; channel_post?: { chat?: { id?: number | string } } }>;
          };
          const items = Array.isArray(updatesData.result) ? updatesData.result : [];
          for (let i = items.length - 1; i >= 0; i--) {
            const foundId = (items[i]?.message || items[i]?.channel_post)?.chat?.id;
            if (foundId !== undefined && foundId !== null) {
              chatId = String(foundId);
              fs.mkdirSync(DATA_DIR, { recursive: true });
              fs.writeFileSync(TELEGRAM_CHAT_CACHE, chatId, 'utf-8');
              break;
            }
          }
        }
      } catch {
        // ignore lookup failure
      }
    }

    if (!chatId) {
      res.status(400).json({
        ok: false,
        error: '尚未绑定 Telegram 接收人，请先给机器人发送 /start。',
      });
      return;
    }

    const botState = readBotStateFromDisk();
    const modeLabel = botState.mode === 'live' ? '真实实盘 (Live)' : '模拟盘 (Demo)';
    const actionLabel = rawAction === 'CLOSE' ? '平仓信号' : rawAction === 'SIGNAL' ? '触发开仓信号' : '开仓成交信号';
    const dirLabel = rawDirection === 'LONG' ? '做多 (LONG)' : '做空 (SHORT)';

    const lines: string[] = [
      `${rawAction === 'CLOSE' ? '🏁' : '🚀'} <b>[${escapeTelegramHtml(rawSymbol)} ${modeLabel}] ${actionLabel}</b>`,
      `交易对: <b>${escapeTelegramHtml(rawSymbol)}</b>`,
      `开仓方向: <b>${dirLabel}</b>`,
      `入场价格: <b>$${formatPriceServer(entryPrice)}</b>`,
    ];

    const exitPrice = Number(body.exitPrice);
    if (rawAction === 'CLOSE' && Number.isFinite(exitPrice) && exitPrice > 0) {
      lines.push(`平仓价格: <b>$${formatPriceServer(exitPrice)}</b>`);
    }

    const slPrice = Number(body.slPrice);
    const tpPrice = Number(body.tpPrice);
    if (Number.isFinite(slPrice) && slPrice > 0 && Number.isFinite(tpPrice) && tpPrice > 0) {
      lines.push(`止盈 / 止损: <b>$${formatPriceServer(tpPrice)}</b> / <b>$${formatPriceServer(slPrice)}</b>`);
    }

    const contracts = Number(body.contracts);
    if (Number.isFinite(contracts) && contracts > 0) {
      lines.push(`仓位数量: ${contracts.toFixed(3)} ${escapeTelegramHtml(assetUnit)}`);
    }

    const accountPnl = Number(body.accountPnl);
    const accountPnlPct = Number(body.accountPnlPct);
    const accountEquity = Number(body.accountEquity);
    const symStateMap = botState.symbolStates as Record<string, { position?: { hasPos?: boolean; pnl?: number } }> | undefined;
    const livePos = symStateMap?.[rawSymbol]?.position ?? (botState.position as { hasPos?: boolean; pnl?: number } | undefined);
    const effectivePnl =
      Number.isFinite(accountPnl)
        ? accountPnl
        : livePos?.hasPos && typeof livePos.pnl === 'number'
          ? livePos.pnl
          : 0;
    const pnlSign = effectivePnl >= 0 ? '+' : '';
    const pctSuffix = Number.isFinite(accountPnlPct)
      ? ` (${accountPnlPct >= 0 ? '+' : ''}${accountPnlPct.toFixed(2)}%)`
      : '';
    const eqSuffix = Number.isFinite(accountEquity) && accountEquity > 0
      ? ` | 净值 $${accountEquity.toFixed(2)}`
      : '';
    lines.push(`账户盈利状况: <b>${pnlSign}${effectivePnl.toFixed(2)} USDT${pctSuffix}</b>${eqSuffix}`);

    const mlProb = Number(body.mlProbability);
    if (Number.isFinite(mlProb) && mlProb > 0) {
      lines.push(`AI 胜率评估: ${(mlProb * 100).toFixed(1)}%`);
    }
    if (typeof body.reason === 'string' && body.reason.trim()) {
      lines.push(`说明: ${escapeTelegramHtml(body.reason.trim().slice(0, 140))}`);
    }

    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 8000);
      const sendRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: lines.join('\n'),
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });
      clearTimeout(tid);

      if (!sendRes.ok) {
        res.status(502).json({
          ok: false,
          error: `Telegram 推送失败 (${sendRes.status})。`,
        });
        return;
      }

      if (signalId) {
        notifiedSignalIds.add(signalId);
        if (notifiedSignalIds.size > 500) {
          const oldest = notifiedSignalIds.values().next().value;
          if (oldest) notifiedSignalIds.delete(oldest);
        }
      }

      res.json({ ok: true, message: '信号已成功推送至 Telegram 机器人。' });
    } catch {
      res.status(502).json({
        ok: false,
        error: '服务端请求 Telegram 接口超时或网络不可达。',
      });
    }
  });

  // 初始批量历史 K 线：支持按 ?symbol=BTCUSDT&limit=4500 拉取并缓存，其余由组合 WebSocket 实时维护
  app.get('/api/market/klines', async (req: Request, res: Response) => {
    const { isTestnet, configured } = getServerCredentialState();

    const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : monitoredSymbols[0] || 'XAUUSDT';
    if (!SYMBOL_PATTERN.test(rawSym)) {
      res.status(400).json({
        source: 'error',
        isTestnet,
        symbol: rawSym,
        candles: [],
        error: '无效的交易对格式，仅支持币安 USDT 永续合约（例如 XAUUSDT、BTCUSDT、ETHUSDT）。',
      });
      return;
    }

    if (!configured) {
      res.json({
        source: 'unconfigured',
        isTestnet,
        symbol: rawSym,
        candles: [],
        error: '服务端尚未配置币安 API 密钥。出于安全规范，API 密钥仅允许在服务端 .env 或环境变量中维护，前台不提供密钥输入与展示。',
      });
      return;
    }

    if (!monitoredSymbols.includes(rawSym) && monitoredSymbols.length < MAX_MONITORED_SYMBOLS) {
      monitoredSymbols = [...monitoredSymbols, rawSym];
      persistMonitoredSymbols(monitoredSymbols);
      connectBinanceWebSocket(true);
    } else {
      connectBinanceWebSocket();
    }

    const rawLimit = Number(req.query.limit);
    const totalLimit = Number.isFinite(rawLimit)
      ? Math.min(MAX_CANDLES, Math.max(50, Math.floor(rawLimit)))
      : MAX_CANDLES;

    const result = await seedHistoricalCandlesIfNeeded(rawSym, totalLimit);
    if (!result.ok) {
      res.json({
        source: 'error',
        isTestnet,
        symbol: rawSym,
        candles: [],
        error: result.error,
      });
      return;
    }

    const cache = getOrCreateCache(rawSym);
    res.json({
      source: 'live',
      isTestnet,
      symbol: rawSym,
      candles: cache.cachedCandles.slice(-totalLimit),
    });
  });

  // 服务端向浏览器推送组合 WebSocket 实时多币种行情流与实盘战报流 (SSE)
  app.get('/api/market/stream', (req: Request, res: Response) => {
    const { configured } = getServerCredentialState();
    if (!configured) {
      res.status(403).end();
      return;
    }

    connectBinanceWebSocket();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(`event: connected\ndata: ${JSON.stringify(getWsTelemetrySnapshot())}\n\n`);
    res.write(`event: bot_state\ndata: ${JSON.stringify(readBotStateFromDisk())}\n\n`);

    for (const sym of monitoredSymbols) {
      const cache = marketCaches.get(sym);
      if (cache?.formingCandle) {
        res.write(
          `event: kline\ndata: ${JSON.stringify({ symbol: sym, isFinal: false, candle: cache.formingCandle })}\n\n`
        );
      }
    }

    const heartbeat = setInterval(() => {
      try {
        res.write(`event: telemetry\ndata: ${JSON.stringify(getWsTelemetrySnapshot())}\n\n`);
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, SSE_HEARTBEAT_MS);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[Server] 多币种量化控制台服务端已监听 http://0.0.0.0:${PORT} (监控标的: ${monitoredSymbols.join(', ')})`
    );
  });
}

startServer();

