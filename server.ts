import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const SYMBOL = 'XAUUSDT';
const INTERVAL = '5m';
const MAX_CANDLES = 4500;
const WS_URL = `wss://fstream.binance.com/market/ws/${SYMBOL.toLowerCase()}@kline_${INTERVAL}`;

interface CandleItem {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyRatio: number;
}

function getServerCredentialState() {
  const apiKey = (process.env.BINANCE_API_KEY || '').trim();
  const apiSecret = (process.env.BINANCE_API_SECRET || '').trim();
  const isTestnet = (process.env.DEMO_MODE || 'true').toLowerCase() === 'true';
  const configured = apiKey.length > 0 && apiSecret.length > 0;
  return { isTestnet, configured };
}

const SSE_HEARTBEAT_MS = 25_000;

let cachedCandles: CandleItem[] = [];
let formingCandle: CandleItem | null = null;
let binanceBannedUntilMs = 0;
let lastRestFetchMs = 0;
let wsStarted = false;
let wsConnected = false;
let wsPacketCount = 0;
let wsLastMessageAt: number | null = null;
let lastTickBroadcastMs = 0;

function getWsTelemetrySnapshot() {
  return {
    wsConnected,
    wsPacketCount,
    wsHeartbeatIntervalMs: SSE_HEARTBEAT_MS,
    wsLastMessageAt,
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

function upsertClosedCandle(candle: CandleItem) {
  const len = cachedCandles.length;
  if (len > 0 && cachedCandles[len - 1].timestamp === candle.timestamp) {
    cachedCandles[len - 1] = candle;
  } else if (len === 0 || candle.timestamp > cachedCandles[len - 1].timestamp) {
    cachedCandles.push(candle);
    if (cachedCandles.length > MAX_CANDLES) {
      cachedCandles = cachedCandles.slice(cachedCandles.length - MAX_CANDLES);
    }
  } else {
    const idx = cachedCandles.findIndex((c) => c.timestamp === candle.timestamp);
    if (idx >= 0) {
      cachedCandles[idx] = candle;
    } else {
      cachedCandles.push(candle);
      cachedCandles.sort((a, b) => a.timestamp - b.timestamp);
      if (cachedCandles.length > MAX_CANDLES) {
        cachedCandles = cachedCandles.slice(cachedCandles.length - MAX_CANDLES);
      }
    }
  }
}

function ensureBinanceWebSocket() {
  if (wsStarted) return;
  const { configured } = getServerCredentialState();
  if (!configured) return;
  if (typeof globalThis.WebSocket === 'undefined') return;

  wsStarted = true;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    try {
      const ws = new globalThis.WebSocket(WS_URL);

      ws.addEventListener('open', () => {
        wsConnected = true;
        console.log(`[WS] 已连接币安行情流: ${WS_URL}`);
        broadcastSse('telemetry', getWsTelemetrySnapshot());
      });

      ws.addEventListener('message', (ev) => {
        try {
          const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
          const msg = JSON.parse(text);
          const payload = msg?.data ?? msg;
          const k = payload?.k;
          if (!k) return;

          wsPacketCount += 1;
          wsLastMessageAt = Date.now();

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

          const isFinal = Boolean(k.x);
          if (formingCandle && candle.timestamp > formingCandle.timestamp) {
            upsertClosedCandle(formingCandle);
            broadcastSse('kline', { isFinal: true, candle: formingCandle });
          }

          formingCandle = isFinal ? null : candle;

          if (isFinal) {
            upsertClosedCandle(candle);
            broadcastSse('kline', { isFinal: true, candle });
            broadcastSse('telemetry', getWsTelemetrySnapshot());
          } else {
            const now = Date.now();
            if (now - lastTickBroadcastMs >= 1000) {
              lastTickBroadcastMs = now;
              broadcastSse('kline', { isFinal: false, candle });
              broadcastSse('telemetry', getWsTelemetrySnapshot());
            }
          }
        } catch {
          // ignore malformed WS frames
        }
      });

      const scheduleReconnect = () => {
        wsConnected = false;
        broadcastSse('telemetry', getWsTelemetrySnapshot());
        if (reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, 5000);
      };

      ws.addEventListener('close', () => {
        scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        wsConnected = false;
        try {
          ws.close();
        } catch {
          // ignore
        }
        scheduleReconnect();
      });
    } catch {
      setTimeout(connect, 5000);
    }
  };

  connect();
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

async function seedHistoricalCandlesIfNeeded(totalLimit: number): Promise<{ ok: boolean; error?: string }> {
  const now = Date.now();
  const latestCachedTs = cachedCandles.length > 0 ? cachedCandles[cachedCandles.length - 1].timestamp : 0;
  const cacheFresh = cachedCandles.length >= Math.min(totalLimit, 200) && now - latestCachedTs < 10 * 60 * 1000;

  if (cacheFresh || (cachedCandles.length > 0 && now - lastRestFetchMs < 60_000)) {
    return { ok: true };
  }

  if (now < binanceBannedUntilMs) {
    if (cachedCandles.length > 0) {
      return { ok: true };
    }
    const waitSec = Math.ceil((binanceBannedUntilMs - now) / 1000);
    return {
      ok: false,
      error: `币安 REST 接口处于冷却期（约剩余 ${waitSec} 秒），WebSocket 正在后台待命接收新 K 线，请稍后自动刷新。`,
    };
  }

  lastRestFetchMs = now;
  const host = 'https://fapi.binance.com';

  try {
    const allRaw: (string | number)[][] = [];
    let endTime: number | undefined;
    const maxBatches = Math.ceil(totalLimit / 1500);

    for (let b = 0; b < maxBatches; b++) {
      const batchLimit = Math.min(1500, totalLimit - allRaw.length);
      if (batchLimit <= 0) break;

      const queryParams = new URLSearchParams({
        symbol: SYMBOL,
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
        if (cachedCandles.length > 0) return { ok: true };
        return {
          ok: false,
          error:
            banUntil > 0
              ? `币安接口频控 (${statusCode})，服务端已启动冷却保护并切换 WebSocket 接收后续推送，请稍候片刻再刷新。`
              : `币安合约接口返回异常状态 (${statusCode})，请确认服务器所在网络节点连通性。`,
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
      return cachedCandles.length > 0
        ? { ok: true }
        : { ok: false, error: '币安接口返回空数据集。' };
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
    cachedCandles = (closedOnly.length > 20 ? closedOnly : candles).slice(-MAX_CANDLES);
    return { ok: true };
  } catch {
    return cachedCandles.length > 0
      ? { ok: true }
      : { ok: false, error: '服务端请求币安接口超时或受网络限制。新加坡部署节点可直接畅通访问。' };
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  ensureBinanceWebSocket();

  // 仅返回服务端是否已配置密钥的布尔状态与真实 WS 吞吐状态，绝不向前台暴露任何密钥
  app.get('/api/status', (_req: Request, res: Response) => {
    const { configured, isTestnet } = getServerCredentialState();
    res.json({
      configured,
      isTestnet,
      symbol: SYMBOL,
      interval: INTERVAL,
      ...getWsTelemetrySnapshot(),
    });
  });

  // 初始批量历史 K 线：仅在缓存为空或过期时请求一次 REST，其余全由 WebSocket 维护
  app.get('/api/market/klines', async (req: Request, res: Response) => {
    const { isTestnet, configured } = getServerCredentialState();

    if (!configured) {
      res.json({
        source: 'unconfigured',
        isTestnet,
        candles: [],
        error: '服务端尚未配置币安 API 密钥。出于安全规范，API 密钥仅允许在服务端 .env 或环境变量中维护，前台不提供密钥输入与展示。',
      });
      return;
    }

    ensureBinanceWebSocket();

    const rawLimit = Number(req.query.limit);
    const totalLimit = Number.isFinite(rawLimit)
      ? Math.min(MAX_CANDLES, Math.max(50, Math.floor(rawLimit)))
      : MAX_CANDLES;

    const result = await seedHistoricalCandlesIfNeeded(totalLimit);
    if (!result.ok) {
      res.json({
        source: 'error',
        isTestnet,
        candles: [],
        error: result.error,
      });
      return;
    }

    res.json({
      source: 'live',
      isTestnet,
      candles: cachedCandles.slice(-totalLimit),
    });
  });

  // 服务端向浏览器推送 WebSocket 实时行情流 (SSE)
  app.get('/api/market/stream', (req: Request, res: Response) => {
    const { configured } = getServerCredentialState();
    if (!configured) {
      res.status(403).end();
      return;
    }

    ensureBinanceWebSocket();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(`event: connected\ndata: ${JSON.stringify(getWsTelemetrySnapshot())}\n\n`);

    if (formingCandle) {
      res.write(`event: kline\ndata: ${JSON.stringify({ isFinal: false, candle: formingCandle })}\n\n`);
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
    console.log(`[Server] XAUUSDT 量化控制台服务端已监听 http://0.0.0.0:${PORT} (WebSocket 实时流已启用)`);
  });
}

startServer();
