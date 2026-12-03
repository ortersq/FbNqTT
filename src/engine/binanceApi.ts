import {
  BotLiveState,
  Candle,
  LiveClosedTradesResponse,
  ServerConnectionStatus,
  SymbolTelemetryItem,
  TelegramNotificationPayload,
  WsTelemetry,
} from '../types/trading';
import { buildTelegramPayloadFromBotEvent } from './signalNotifier';
import { DEFAULT_MONITORED_SYMBOLS, normalizeSymbolList } from './symbolUtils';

export interface FetchResult {
  symbol: string;
  candles: Candle[];
  source: 'live' | 'unconfigured' | 'error';
  isTestnet?: boolean;
  error?: string;
}

/**
 * 查询后端环境变量配置状态（仅返回是否已配置、网络模式与真实 WS 吞吐状态，绝不返回任何密钥）
 */
export async function fetchServerStatus(): Promise<ServerConnectionStatus> {
  try {
    const res = await fetch('/api/status');
    if (res.ok) {
      const data = await res.json();
      const symbols = normalizeSymbolList(data.symbols);
      return {
        configured: Boolean(data.configured),
        isTestnet: Boolean(data.isTestnet),
        symbol: typeof data.symbol === 'string' ? data.symbol : symbols[0],
        symbols,
        interval: typeof data.interval === 'string' ? data.interval : '5m',
        wsConnected: Boolean(data.wsConnected),
        wsPacketCount: typeof data.wsPacketCount === 'number' ? data.wsPacketCount : 0,
        wsHeartbeatIntervalMs:
          typeof data.wsHeartbeatIntervalMs === 'number' ? data.wsHeartbeatIntervalMs : 25000,
        wsLastMessageAt:
          typeof data.wsLastMessageAt === 'number' ? data.wsLastMessageAt : null,
        symbolTelemetry:
          data.symbolTelemetry && typeof data.symbolTelemetry === 'object'
            ? (data.symbolTelemetry as Record<string, SymbolTelemetryItem>)
            : undefined,
        telegramConfigured: Boolean(data.telegramConfigured),
        telegramBound: Boolean(data.telegramBound),
      };
    }
  } catch {
    //
  }
  return {
    configured: false,
    isTestnet: true,
    symbol: DEFAULT_MONITORED_SYMBOLS[0],
    symbols: [...DEFAULT_MONITORED_SYMBOLS],
    interval: '5m',
    wsConnected: false,
    wsPacketCount: 0,
    wsHeartbeatIntervalMs: 25000,
    wsLastMessageAt: null,
    telegramConfigured: false,
    telegramBound: false,
  };
}

/**
 * 动态更新服务端同时监控的交易对列表（如 XAUUSDT, BTCUSDT, ETHUSDT, SOLUSDT）
 */
export async function updateMonitoredSymbols(symbols: string[]): Promise<{
  ok: boolean;
  symbols: string[];
  error?: string;
}> {
  try {
    const res = await fetch('/api/market/symbols', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbols }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok),
      symbols: normalizeSymbolList(data.symbols ?? symbols),
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      ok: false,
      symbols: normalizeSymbolList(symbols),
      error: e?.message || '更新监控币种失败',
    };
  }
}

/**
 * 获取 Python 实盘机器人 (xau-bot) 实时决策、持仓与战报流水
 */
export async function fetchBotState(): Promise<BotLiveState | null> {
  try {
    const res = await fetch('/api/bot/state');
    if (!res.ok) return null;
    return (await res.json()) as BotLiveState;
  } catch {
    return null;
  }
}

/**
 * 拉取币安账户真实已实现盈亏与手续费流水，供前端与机器人平仓事件联合诊断盈利结构
 */
export async function fetchLiveClosedTrades(days = 7): Promise<LiveClosedTradesResponse> {
  try {
    const res = await fetch(`/api/bot/closed-trades?days=${encodeURIComponent(String(days))}`);
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        isTestnet: true,
        source: 'error',
        days,
        updatedAt: Date.now(),
        trades: [],
        error: `服务端平仓归因接口返回异常 (${res.status})`,
      };
    }
    const data = (await res.json()) as LiveClosedTradesResponse;
    return {
      ok: Boolean(data.ok),
      configured: Boolean(data.configured),
      isTestnet: Boolean(data.isTestnet),
      source: data.source || 'bot_only',
      days: Number(data.days || days),
      updatedAt: Number(data.updatedAt || Date.now()),
      trades: Array.isArray(data.trades) ? data.trades : [],
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      ok: false,
      configured: true,
      isTestnet: true,
      source: 'error',
      days,
      updatedAt: Date.now(),
      trades: [],
      error: e?.message || '无法拉取实盘平仓盈亏记录',
    };
  }
}

/**
 * 触发服务端向 Telegram 发送一条测试消息（自动探测并绑定首次 /start 后的 chat_id）
 */
export async function sendTelegramTest(): Promise<{
  ok: boolean;
  message?: string;
  error?: string;
  telegramBound?: boolean;
}> {
  try {
    const res = await fetch('/api/bot/telegram-test', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok),
      message: typeof data.message === 'string' ? data.message : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
      telegramBound: Boolean(data.telegramBound),
    };
  } catch (e: any) {
    return {
      ok: false,
      error: e?.message || '无法连接服务端测试接口',
    };
  }
}

/**
 * 通过服务端安全代理将开仓/平仓信号详情推送至 Telegram 机器人
 * （包含交易对、开仓方向、入场价格与当前账户盈利状况；Token 仅在服务端 .env 维护）
 */
export async function sendTelegramNotification(
  payload: TelegramNotificationPayload
): Promise<{
  ok: boolean;
  deduplicated?: boolean;
  message?: string;
  error?: string;
}> {
  try {
    const res = await fetch('/api/bot/telegram-notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok),
      deduplicated: Boolean(data.deduplicated),
      message: typeof data.message === 'string' ? data.message : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      ok: false,
      error: e?.message || 'Telegram 信号推送请求失败',
    };
  }
}

/**
 * 从后端代理接口拉取指定标的真实 5m K线。
 * 密钥完全驻留在服务端 .env 中，未配置时服务端不会返回任何行情或模拟数据。
 */
export async function fetchBinanceKlines(
  symbol = 'XAUUSDT',
  limit = 4500
): Promise<FetchResult> {
  const normSymbol = symbol.trim().toUpperCase();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 14000);
    const res = await fetch(
      `/api/market/klines?symbol=${encodeURIComponent(normSymbol)}&limit=${limit}`,
      { signal: controller.signal }
    );
    clearTimeout(timeoutId);

    if (!res.ok) {
      return {
        symbol: normSymbol,
        candles: [],
        source: 'error',
        error: `服务端接口异常 (${res.status})`,
      };
    }

    const data = await res.json();
    return {
      symbol: typeof data.symbol === 'string' ? data.symbol : normSymbol,
      candles: Array.isArray(data.candles) ? data.candles : [],
      source: data.source === 'live' ? 'live' : data.source === 'unconfigured' ? 'unconfigured' : 'error',
      isTestnet: Boolean(data.isTestnet),
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      symbol: normSymbol,
      candles: [],
      source: 'error',
      error: e?.message || '无法连接后端行情接口',
    };
  }
}

export async function fetchBinanceXauKlines(limit = 4500): Promise<FetchResult> {
  return fetchBinanceKlines('XAUUSDT', limit);
}

export interface StreamKlineEvent {
  symbol: string;
  isFinal: boolean;
  candle: Candle;
}

/**
 * 订阅服务端转发的币安组合 WebSocket 实时多币种 K线流、吞吐监控与实盘机器人战报流 (SSE)
 */
export function subscribeKlineStream(
  onKline: (event: StreamKlineEvent) => void,
  onConnectionChange?: (connected: boolean) => void,
  onTelemetry?: (telemetry: WsTelemetry) => void,
  onBotState?: (botState: BotLiveState) => void
): () => void {
  const es = new EventSource('/api/market/stream');
  let botStateInitialized = false;
  const seenBotEventIds = new Set<string>();

  const emitTelemetry = (raw: string) => {
    try {
      const data = JSON.parse(raw) as Partial<WsTelemetry>;
      if (typeof data.wsPacketCount === 'number') {
        onTelemetry?.({
          wsConnected: Boolean(data.wsConnected),
          wsPacketCount: data.wsPacketCount,
          wsHeartbeatIntervalMs:
            typeof data.wsHeartbeatIntervalMs === 'number' ? data.wsHeartbeatIntervalMs : 25000,
          wsLastMessageAt:
            typeof data.wsLastMessageAt === 'number' ? data.wsLastMessageAt : null,
          symbolTelemetry:
            data.symbolTelemetry && typeof data.symbolTelemetry === 'object'
              ? data.symbolTelemetry
              : undefined,
        });
      }
    } catch {
      // ignore
    }
  };

  es.addEventListener('connected', (ev: MessageEvent) => {
    onConnectionChange?.(true);
    if (ev.data) emitTelemetry(ev.data);
  });

  es.addEventListener('telemetry', (ev: MessageEvent) => {
    onConnectionChange?.(true);
    if (ev.data) emitTelemetry(ev.data);
  });

  es.addEventListener('bot_state', (ev: MessageEvent) => {
    try {
      const parsed = JSON.parse(ev.data) as BotLiveState;
      if (parsed && typeof parsed === 'object') {
        const events = Array.isArray(parsed.recentEvents) ? parsed.recentEvents : [];
        if (!botStateInitialized) {
          botStateInitialized = true;
          for (const evt of events) {
            if (evt && evt.id) seenBotEventIds.add(evt.id);
          }
        } else {
          for (const evt of events) {
            if (!evt || !evt.id || seenBotEventIds.has(evt.id)) continue;
            seenBotEventIds.add(evt.id);
            const payload = buildTelegramPayloadFromBotEvent(evt, parsed);
            if (payload) {
              void sendTelegramNotification(payload);
            }
          }
        }
        onBotState?.(parsed);
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('kline', (ev: MessageEvent) => {
    try {
      const parsed = JSON.parse(ev.data) as Partial<StreamKlineEvent>;
      if (parsed && parsed.candle && Number.isFinite(parsed.candle.close)) {
        onConnectionChange?.(true);
        onKline({
          symbol: typeof parsed.symbol === 'string' ? parsed.symbol.toUpperCase() : 'XAUUSDT',
          isFinal: Boolean(parsed.isFinal),
          candle: parsed.candle,
        });
      }
    } catch {
      // ignore malformed SSE packet
    }
  });

  es.onerror = () => {
    onConnectionChange?.(false);
  };

  return () => {
    onConnectionChange?.(false);
    es.close();
  };
}

import type { DeepSeekReport, DeepSeekStatusResponse, DeepSeekOverrides } from '../types/trading';

/**
 * 获取 DeepSeek AI 策略优化器的配置状态、最新诊断报告及生效覆盖参数
 */
export async function fetchDeepSeekStatus(): Promise<DeepSeekStatusResponse | null> {
  try {
    const res = await fetch('/api/bot/deepseek/status');
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * 请求服务端立即执行 DeepSeek 智能诊断与参数寻优
 */
export async function triggerDeepSeekAnalysis(
  days = 7,
  autoApply = false
): Promise<{ ok: boolean; report?: DeepSeekReport; error?: string }> {
  try {
    const res = await fetch('/api/bot/deepseek/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days, autoApply }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok),
      report: data.report,
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      ok: false,
      error: e?.message || '请求 DeepSeek 分析接口超时或网络不可达',
    };
  }
}

/**
 * 手动将 DeepSeek 推荐参数或微调安全应用到实盘
 */
export async function applyDeepSeekOverrides(
  parameters: Record<string, number>,
  engines?: Record<string, boolean>,
  summary?: string
): Promise<{ ok: boolean; overrides?: DeepSeekOverrides; warnings?: string[]; error?: string }> {
  try {
    const res = await fetch('/api/bot/deepseek/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parameters, engines, summary }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok),
      overrides: data.overrides,
      warnings: Array.isArray(data.warnings) ? data.warnings : [],
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      ok: false,
      error: e?.message || '应用 DeepSeek 参数失败',
    };
  }
}

/**
 * 清除 DeepSeek 微调覆盖，恢复官方默认基准策略参数
 */
export async function revertDeepSeekOverrides(): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const res = await fetch('/api/bot/deepseek/revert', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok),
      message: typeof data.message === 'string' ? data.message : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      ok: false,
      error: e?.message || '恢复默认基准参数失败',
    };
  }
}

/**
 * 获取历史 DeepSeek 诊断报告列表
 */
export async function fetchDeepSeekReports(): Promise<Array<{
  filename: string;
  generatedAt: number;
  generatedAtIso: string;
  healthScore: number;
  summary: string;
  autoApplied: boolean;
}>> {
  try {
    const res = await fetch('/api/bot/deepseek/reports');
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.reports) ? data.reports : [];
  } catch {
    return [];
  }
}



