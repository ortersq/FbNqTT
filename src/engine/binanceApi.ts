import { BinanceApiConfig, Candle } from '../types/trading';

export interface FetchResult {
  candles: Candle[];
  source: 'live' | 'unconfigured' | 'error';
  error?: string;
  accountEquity?: number;
}

export const STORAGE_KEY_BINANCE_API = 'binance_api_config_v1';

export function loadSavedApiConfig(): BinanceApiConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_BINANCE_API);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.apiKey === 'string') {
        return parsed;
      }
    }
  } catch {
    //
  }
  return {
    apiKey: '',
    apiSecret: '',
    isTestnet: false,
    configured: false,
  };
}

export function saveApiConfig(config: BinanceApiConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY_BINANCE_API, JSON.stringify(config));
  } catch {
    //
  }
}

export function clearApiConfig(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_BINANCE_API);
  } catch {
    //
  }
}

/**
 * 仅在用户维护了币安 API Key 以后才拉取与展示真实数据。
 * 未配置时不展示假数据，直接返回未配置状态。
 */
export async function fetchBinanceXauKlines(
  apiConfig: BinanceApiConfig,
  limit = 1500
): Promise<FetchResult> {
  if (!apiConfig.configured || !apiConfig.apiKey.trim()) {
    return {
      candles: [],
      source: 'unconfigured',
      error: '尚未维护币安 API Key。系统已严格按照要求关闭模拟假数据展示，请在右上角【API 密钥配置】中输入您的币安 API Key 与 Secret 以获取真实实盘行情。',
    };
  }

  // 币安 USDS-M 永续合约接口
  const host = apiConfig.isTestnet
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

  const endpoints = [
    `/api/binance/fapi/v1/klines?symbol=XAUUSDT&interval=5m&limit=${limit}`,
    `${host}/fapi/v1/klines?symbol=XAUUSDT&interval=5m&limit=${limit}`,
  ];

  let lastError = '';

  for (const url of endpoints) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      const headers: Record<string, string> = {
        'X-MBX-APIKEY': apiConfig.apiKey.trim(),
      };

      const res = await fetch(url, {
        headers,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          const candles: Candle[] = data.map((item: any[]) => {
            const open = parseFloat(item[1]);
            const high = parseFloat(item[2]);
            const low = parseFloat(item[3]);
            const close = parseFloat(item[4]);
            const volume = parseFloat(item[5]);
            const takerBuyBase = parseFloat(item[9] || '0');
            const takerBuyRatio = volume > 0 ? Math.min(1, Math.max(0, takerBuyBase / volume)) : 0.5;

            return {
              timestamp: Number(item[0]),
              open,
              high,
              low,
              close,
              volume,
              takerBuyRatio,
            };
          });

          // 剔除尚未走完的最后一根K线
          const now = Date.now();
          const cleanCandles = candles.filter(c => c.timestamp + 5 * 60 * 1000 <= now + 10000);

          return {
            candles: cleanCandles.length > 20 ? cleanCandles : candles,
            source: 'live',
          };
        }
      } else {
        const errorText = await res.text();
        lastError = `币安接口响应错误 (${res.status}): ${errorText}`;
      }
    } catch (e: any) {
      lastError = e?.message || '网络连接超时或跨域限制';
    }
  }

  return {
    candles: [],
    source: 'error',
    error: lastError || '无法连接币安接口，请检查 API Key 权限或服务器网络连通性。',
  };
}
