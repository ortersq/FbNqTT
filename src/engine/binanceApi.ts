import { BotLiveState, Candle, ServerConnectionStatus, WsTelemetry } from '../types/trading';

export interface FetchResult {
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
      return {
        configured: Boolean(data.configured),
        isTestnet: Boolean(data.isTestnet),
        symbol: typeof data.symbol === 'string' ? data.symbol : 'XAUUSDT',
        interval: typeof data.interval === 'string' ? data.interval : '5m',
        wsConnected: Boolean(data.wsConnected),
        wsPacketCount: typeof data.wsPacketCount === 'number' ? data.wsPacketCount : 0,
        wsHeartbeatIntervalMs:
          typeof data.wsHeartbeatIntervalMs === 'number' ? data.wsHeartbeatIntervalMs : 25000,
        wsLastMessageAt:
          typeof data.wsLastMessageAt === 'number' ? data.wsLastMessageAt : null,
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
    symbol: 'XAUUSDT',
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
 * 从后端代理接口拉取币安真实 5m K线。
 * 密钥完全驻留在服务端 .env 中，未配置时服务端不会返回任何行情或模拟数据。
 */
export async function fetchBinanceXauKlines(limit = 4500): Promise<FetchResult> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(`/api/market/klines?limit=${limit}`, {
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      return {
        candles: [],
        source: 'error',
        error: `服务端接口异常 (${res.status})`,
      };
    }

    const data = await res.json();
    return {
      candles: Array.isArray(data.candles) ? data.candles : [],
      source: data.source === 'live' ? 'live' : data.source === 'unconfigured' ? 'unconfigured' : 'error',
      isTestnet: Boolean(data.isTestnet),
      error: typeof data.error === 'string' ? data.error : undefined,
    };
  } catch (e: any) {
    return {
      candles: [],
      source: 'error',
      error: e?.message || '无法连接后端行情接口',
    };
  }
}

export interface StreamKlineEvent {
  isFinal: boolean;
  candle: Candle;
}

/**
 * 订阅服务端转发的币安 WebSocket 实时 K线流、吞吐监控与实盘机器人战报流 (SSE)
 */
export function subscribeKlineStream(
  onKline: (event: StreamKlineEvent) => void,
  onConnectionChange?: (connected: boolean) => void,
  onTelemetry?: (telemetry: WsTelemetry) => void,
  onBotState?: (botState: BotLiveState) => void
): () => void {
  const es = new EventSource('/api/market/stream');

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
        onBotState?.(parsed);
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('kline', (ev: MessageEvent) => {
    try {
      const parsed = JSON.parse(ev.data) as StreamKlineEvent;
      if (parsed && parsed.candle && Number.isFinite(parsed.candle.close)) {
        onConnectionChange?.(true);
        onKline(parsed);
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

