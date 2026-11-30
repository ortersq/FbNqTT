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

function getServerCredentialState() {
  const apiKey = (process.env.BINANCE_API_KEY || '').trim();
  const apiSecret = (process.env.BINANCE_API_SECRET || '').trim();
  const isTestnet = (process.env.DEMO_MODE || 'true').toLowerCase() === 'true';
  const configured = apiKey.length > 0 && apiSecret.length > 0;
  return { apiKey, isTestnet, configured };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  // 仅返回服务端是否已配置密钥的布尔状态，绝不向前台暴露任何密钥或脱敏片段
  app.get('/api/status', (_req: Request, res: Response) => {
    const { configured, isTestnet } = getServerCredentialState();
    res.json({
      configured,
      isTestnet,
      symbol: SYMBOL,
      interval: INTERVAL,
    });
  });

  // 服务端代理拉取币安真实 5m K线数据：仅在后端 .env 维护了密钥后才执行请求
  app.get('/api/market/klines', async (req: Request, res: Response) => {
    const { apiKey, isTestnet, configured } = getServerCredentialState();

    if (!configured) {
      res.json({
        source: 'unconfigured',
        isTestnet,
        candles: [],
        error: '服务端尚未配置币安 API 密钥。出于安全规范，API 密钥仅允许在服务端 .env 或环境变量中维护，前台不提供密钥输入与展示。',
      });
      return;
    }

    const rawLimit = Number(req.query.limit);
    const totalLimit = Number.isFinite(rawLimit)
      ? Math.min(4500, Math.max(50, Math.floor(rawLimit)))
      : 4500;

    const host = isTestnet
      ? 'https://testnet.binancefuture.com'
      : 'https://fapi.binance.com';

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
          headers: {
            'X-MBX-APIKEY': apiKey,
          },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (!upstream.ok) {
          if (allRaw.length > 0) break;
          const statusCode = upstream.status;
          res.json({
            source: 'error',
            isTestnet,
            candles: [],
            error: `币安合约接口返回异常状态 (${statusCode})，请确认服务器所在网络节点及 API 密钥权限。`,
          });
          return;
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
        res.json({
          source: 'error',
          isTestnet,
          candles: [],
          error: '币安接口返回空数据集。',
        });
        return;
      }

      const seenTs = new Set<number>();
      const candles = allRaw
        .map((item) => {
          const open = Number(item[1]);
          const high = Number(item[2]);
          const low = Number(item[3]);
          const close = Number(item[4]);
          const volume = Number(item[5]);
          const takerBuyBase = Number(item[9] ?? 0);
          const takerBuyRatio =
            volume > 0 ? Math.min(1, Math.max(0, takerBuyBase / volume)) : 0.5;

          return {
            timestamp: Number(item[0]),
            open,
            high,
            low,
            close,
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

      const now = Date.now();
      const cleanCandles = candles.filter((c) => c.timestamp + 5 * 60 * 1000 <= now + 10000);

      res.json({
        source: 'live',
        isTestnet,
        candles: cleanCandles.length > 20 ? cleanCandles : candles,
      });
    } catch {
      res.json({
        source: 'error',
        isTestnet,
        candles: [],
        error: '服务端请求币安接口超时或受网络限制。新加坡部署节点可直接畅通访问。',
      });
    }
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
    console.log(`[Server] XAUUSDT 量化控制台服务端已监听 http://0.0.0.0:${PORT}`);
  });
}

startServer();
