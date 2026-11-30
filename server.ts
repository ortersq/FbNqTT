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

const DATA_DIR = path.resolve(__dirname, 'data');
const BOT_STATE_PATH = path.join(DATA_DIR, 'bot_live_state.json');
const TELEGRAM_CHAT_CACHE = path.join(DATA_DIR, 'telegram_chat_id.txt');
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
  const fallback = {
    updatedAt: null as number | null,
    mode: isTestnet ? 'demo' : 'live',
    symbol: SYMBOL,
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
  ensureBotStateWatcher();

  // 仅返回服务端是否已配置密钥的布尔状态与真实 WS 吞吐状态，绝不向前台暴露任何密钥
  app.get('/api/status', (_req: Request, res: Response) => {
    const { configured, isTestnet } = getServerCredentialState();
    const { telegramConfigured, telegramBound } = getTelegramState();
    res.json({
      configured,
      isTestnet,
      symbol: SYMBOL,
      interval: INTERVAL,
      telegramConfigured,
      telegramBound,
      ...getWsTelemetrySnapshot(),
    });
  });

  // 返回 Python 实盘守护进程 (xau-bot) 的实时状态快照、最新 5m 决策、真实持仓与信号开仓战报流水
  app.get('/api/bot/state', (_req: Request, res: Response) => {
    res.json(readBotStateFromDisk());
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
    const decisionLine =
      botState.lastBar && typeof (botState.lastBar as { decisionSummary?: unknown }).decisionSummary === 'string'
        ? `\n最新5m扫描: ${(botState.lastBar as { decisionSummary: string }).decisionSummary}`
        : '';

    const messageText =
      `🔔 <b>[XAUUSDT 控制台] Telegram 推送测试成功！</b>\n` +
      `当前模式: ${modeLabel}\n` +
      `当前最新价: ${botState.lastPrice > 0 ? `$${Number(botState.lastPrice).toFixed(2)}` : '等待行情首包'}` +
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
        message: '测试通知已发送到您的 Telegram 机器人！后续开仓信号、AI 拦截与成交都会实时推送。',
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
    const rawSymbol = typeof body.symbol === 'string' ? body.symbol.trim().slice(0, 24) : SYMBOL;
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
      `入场价格: <b>$${entryPrice.toFixed(2)}</b>`,
    ];

    const exitPrice = Number(body.exitPrice);
    if (rawAction === 'CLOSE' && Number.isFinite(exitPrice) && exitPrice > 0) {
      lines.push(`平仓价格: <b>$${exitPrice.toFixed(2)}</b>`);
    }

    const slPrice = Number(body.slPrice);
    const tpPrice = Number(body.tpPrice);
    if (Number.isFinite(slPrice) && slPrice > 0 && Number.isFinite(tpPrice) && tpPrice > 0) {
      lines.push(`止盈 / 止损: <b>$${tpPrice.toFixed(2)}</b> / <b>$${slPrice.toFixed(2)}</b>`);
    }

    const contracts = Number(body.contracts);
    if (Number.isFinite(contracts) && contracts > 0) {
      lines.push(`仓位数量: ${contracts.toFixed(3)} XAU`);
    }

    const accountPnl = Number(body.accountPnl);
    const accountPnlPct = Number(body.accountPnlPct);
    const accountEquity = Number(body.accountEquity);
    const livePos = botState.position as { hasPos?: boolean; pnl?: number } | undefined;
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

  // 服务端向浏览器推送 WebSocket 实时行情流与实盘战报流 (SSE)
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
    res.write(`event: bot_state\ndata: ${JSON.stringify(readBotStateFromDisk())}\n\n`);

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
