import { Candle, ServerConnectionStatus, WsTelemetry } from '../types/trading';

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
  };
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
 * 订阅服务端转发的币安 WebSocket 实时 K线流与真实吞吐监控 (SSE)
 */
export function subscribeKlineStream(
  onKline: (event: StreamKlineEvent) => void,
  onConnectionChange?: (connected: boolean) => void,
  onTelemetry?: (telemetry: WsTelemetry) => void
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

