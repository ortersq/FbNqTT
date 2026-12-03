import {
  Candle,
  CandleFeatures,
  DEFAULT_CONFIG,
  FibLevels,
  MarketRegime,
  Signal,
  StrategyConfig,
  StrategyEngineId,
  ZigZagWave,
} from '../types/trading';
import { roundSymbolPrice } from './symbolUtils';

export const ENGINE_LABELS: Record<StrategyEngineId, string> = {
  FIB_PULLBACK: '黄金回踩 (Fib)',
  SQUEEZE_BREAKOUT: '挤压突破 (Squeeze)',
  LIQUIDITY_SWEEP: '扫损收回 (Sweep)',
};

export const ENGINE_SHORT_LABELS: Record<StrategyEngineId, string> = {
  FIB_PULLBACK: '回踩 Fib',
  SQUEEZE_BREAKOUT: '突破 Squeeze',
  LIQUIDITY_SWEEP: '扫损 Sweep',
};

export function getEngineLabel(engine?: StrategyEngineId | string): string {
  if (!engine) return ENGINE_LABELS.FIB_PULLBACK;
  return (ENGINE_LABELS as Record<string, string>)[engine] ?? String(engine);
}

export function getEngineShortLabel(engine?: StrategyEngineId | string): string {
  if (!engine) return ENGINE_SHORT_LABELS.FIB_PULLBACK;
  return (ENGINE_SHORT_LABELS as Record<string, string>)[engine] ?? String(engine);
}

/**
 * 严格无未来函数的 5m -> 15m 聚合：
 * 按 15 分钟整点桶分组；尾根未走完至少 2 根以上时仅保留已闭合或完整 15m K 线，避免部分桶污染结构。
 */
export function resample5mTo15m(candles: Candle[]): Candle[] {
  if (candles.length === 0) return [];
  const bucketMs = 15 * 60 * 1000;
  const buckets = new Map<number, { candle: Candle; count: number; lastTs: number }>();

  for (const c of candles) {
    const bStart = Math.floor(c.timestamp / bucketMs) * bucketMs;
    const existing = buckets.get(bStart);
    if (!existing) {
      buckets.set(bStart, {
        candle: {
          timestamp: bStart,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          takerBuyRatio: c.takerBuyRatio ?? 0.5,
        },
        count: 1,
        lastTs: c.timestamp,
      });
    } else {
      const totalVol = existing.candle.volume + c.volume;
      const prevBuyVol = existing.candle.volume * (existing.candle.takerBuyRatio ?? 0.5);
      const curBuyVol = c.volume * (c.takerBuyRatio ?? 0.5);
      existing.candle.high = Math.max(existing.candle.high, c.high);
      existing.candle.low = Math.min(existing.candle.low, c.low);
      existing.candle.close = c.close;
      existing.candle.volume = totalVol;
      existing.candle.takerBuyRatio = totalVol > 1e-12 ? (prevBuyVol + curBuyVol) / totalVol : 0.5;
      existing.count += 1;
      existing.lastTs = c.timestamp;
    }
  }

  const ordered = Array.from(buckets.values()).sort((a, b) => a.candle.timestamp - b.candle.timestamp);
  if (ordered.length <= 1) return ordered.map(item => item.candle);

  const last = ordered[ordered.length - 1];
  const isLastComplete = last.count >= 3 || last.lastTs - last.candle.timestamp >= 10 * 60 * 1000;
  return (isLastComplete ? ordered : ordered.slice(0, -1)).map(item => item.candle);
}

/**
 * 因果 15m 大周期趋势方向 (zero lookahead):
 * 仅在每个 15m 桶真正闭合后更新 15m EMA20 / EMA50，当前正在进行的 15m 桶绝不偷看未来收盘价。
 */
export function calculateCausalHtfTrend(candles: Candle[]): number[] {
  const n = candles.length;
  const htfTrendDir = new Array<number>(n).fill(0);
  if (n === 0) return htfTrendDir;

  const bucketMs = 15 * 60 * 1000;
  const k20 = 2 / (20 + 1);
  const k50 = 2 / (50 + 1);

  let curBucket = Math.floor(candles[0].timestamp / bucketMs) * bucketMs;
  let curClose = candles[0].close;
  let closedCount = 0;
  let ema20 = 0;
  let ema50 = 0;
  let lastClosedClose = candles[0].close;
  let lastBias = 0;

  for (let i = 0; i < n; i++) {
    const b = Math.floor(candles[i].timestamp / bucketMs) * bucketMs;
    if (b > curBucket) {
      // Previous 15m bucket closed at bar i - 1
      lastClosedClose = curClose;
      if (closedCount === 0) {
        ema20 = lastClosedClose;
        ema50 = lastClosedClose;
      } else {
        ema20 = lastClosedClose * k20 + ema20 * (1 - k20);
        ema50 = lastClosedClose * k50 + ema50 * (1 - k50);
      }
      closedCount++;
      if (closedCount >= 4) {
        if (ema20 > ema50 && lastClosedClose > ema50) lastBias = 1;
        else if (ema20 < ema50 && lastClosedClose < ema50) lastBias = -1;
        else lastBias = 0;
      }
      curBucket = b;
    }
    curClose = candles[i].close;
    htfTrendDir[i] = lastBias;
  }

  return htfTrendDir;
}

export const REGIME_LABELS: Record<MarketRegime, string> = {
  BALANCED: '均衡震荡',
  QUIET_RANGE: '窄幅低波',
  TREND_EXPANSION: '单边趋势',
  HIGH_VOL_CHOP: '高波防扫损',
};

export function getRegimeLabel(regime: MarketRegime | string | undefined): string {
  if (!regime) return REGIME_LABELS.BALANCED;
  return (REGIME_LABELS as Record<string, string>)[regime] ?? String(regime);
}

export function classifyMarketRegime(
  atrRatio: number,
  effRatio: number,
  emaGapAtr: number
): MarketRegime {
  if (atrRatio > 1.40 && effRatio < 0.25) {
    return 'HIGH_VOL_CHOP';
  }
  if (effRatio >= 0.34 && emaGapAtr >= 1.2) {
    return 'TREND_EXPANSION';
  }
  if (atrRatio < 0.82) {
    return 'QUIET_RANGE';
  }
  return 'BALANCED';
}

const roundDec = (v: number, digits: number): number => {
  const m = Math.pow(10, digits);
  return Math.round(v * m) / m;
};

export function adaptConfigForRegime(
  baseConfig: StrategyConfig,
  regime: MarketRegime
): StrategyConfig {
  const baseSlBuf = baseConfig.slAtrBuffer ?? DEFAULT_CONFIG.slAtrBuffer;
  if (regime === 'HIGH_VOL_CHOP') {
    return {
      ...baseConfig,
      microMinWaveAtr: roundDec(Math.min(4.5, Math.max(baseConfig.microMinWaveAtr, baseConfig.microMinWaveAtr * 1.25)), 2),
      fibMin: roundDec(Math.max(baseConfig.fibMin, 0.52), 3),
      slFibLevel: roundDec(Math.max(baseConfig.slFibLevel, 1.08), 3),
      slAtrBuffer: roundDec(Math.max(baseSlBuf, 0.90), 2),
      tpFibExt: roundDec(Math.max(0.42, Math.min(baseConfig.tpFibExt, 0.50)), 3),
      minRrr: roundDec(Math.max(1.85, baseConfig.minRrr + 0.10), 2),
      minSlPct: roundDec(Math.max(baseConfig.minSlPct, 0.0050), 5),
    };
  }
  if (regime === 'TREND_EXPANSION') {
    return {
      ...baseConfig,
      microMinWaveAtr: roundDec(Math.max(2.4, baseConfig.microMinWaveAtr * 0.95), 2),
      fibMin: roundDec(Math.max(0.44, baseConfig.fibMin - 0.04), 3),
      fibMax: roundDec(Math.min(0.76, baseConfig.fibMax), 3),
      slAtrBuffer: roundDec(Math.max(0.75, baseSlBuf), 2),
      tpFibExt: roundDec(Math.max(baseConfig.tpFibExt, 0.618), 3),
      minRrr: roundDec(Math.max(1.90, baseConfig.minRrr), 2),
      minSlPct: roundDec(Math.max(baseConfig.minSlPct, 0.0045), 5),
    };
  }
  if (regime === 'QUIET_RANGE') {
    return {
      ...baseConfig,
      microMinWaveAtr: roundDec(Math.max(2.2, baseConfig.microMinWaveAtr * 0.85), 2),
      fibMin: roundDec(Math.max(baseConfig.fibMin, 0.50), 3),
      slFibLevel: roundDec(Math.max(1.02, baseConfig.slFibLevel), 3),
      slAtrBuffer: roundDec(Math.max(0.65, baseSlBuf * 0.85), 2),
      tpFibExt: roundDec(Math.max(0.38, Math.min(baseConfig.tpFibExt, 0.45)), 3),
      minRrr: roundDec(Math.max(1.65, baseConfig.minRrr - 0.10), 2),
      minSlPct: roundDec(Math.max(0.0038, baseConfig.minSlPct * 0.85), 5),
    };
  }
  return { ...baseConfig, slAtrBuffer: roundDec(Math.max(0.75, baseSlBuf), 2) };
}

function causalRollingMedian(values: number[], windowSize = 864): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(0);
  if (n === 0) return out;
  const sorted: number[] = [];

  const insertVal = (v: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    sorted.splice(lo, 0, v);
  };

  const removeVal = (v: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo < sorted.length) sorted.splice(lo, 1);
  };

  for (let i = 0; i < n; i++) {
    insertVal(values[i]);
    if (i >= windowSize) {
      removeVal(values[i - windowSize]);
    }
    const len = sorted.length;
    const mid = len >> 1;
    out[i] = len % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
  }
  return out;
}

export function calculateAtr(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const atr: number[] = new Array(n).fill(0);
  if (n === 0) return atr;

  const tr: number[] = new Array(n).fill(0);
  tr[0] = candles[0].high - candles[0].low;

  for (let i = 1; i < n; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevC = candles[i - 1].close;
    tr[i] = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
  }

  let sum = 0;
  for (let i = 0; i < Math.min(period, n); i++) {
    sum += tr[i];
    atr[i] = sum / (i + 1);
  }

  for (let i = period; i < n; i++) {
    atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
  }

  return atr;
}

export function calculateEma(values: number[], span: number): number[] {
  const n = values.length;
  const ema: number[] = new Array(n).fill(0);
  if (n === 0) return ema;

  const k = 2 / (span + 1);
  ema[0] = values[0];

  for (let i = 1; i < n; i++) {
    ema[i] = values[i] * k + ema[i - 1] * (1 - k);
  }

  return ema;
}

export function calculateRsi(close: number[], period = 14): number[] {
  const n = close.length;
  const rsi: number[] = new Array(n).fill(50);
  if (n < period + 1) return rsi;

  let gainSum = 0;
  let lossSum = 0;

  for (let i = 1; i <= period; i++) {
    const diff = close[i] - close[i - 1];
    if (diff > 0) gainSum += diff;
    else lossSum -= diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / (avgLoss + 1e-12)));

  for (let i = period + 1; i < n; i++) {
    const diff = close[i] - close[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    rsi[i] = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / (avgLoss + 1e-12)));
  }

  return rsi;
}

export function calculateAdx(candles: Candle[], atr: number[], period = 14): number[] {
  const n = candles.length;
  const adx: number[] = new Array(n).fill(20);
  if (n < period * 2) return adx;

  const plusDm: number[] = new Array(n).fill(0);
  const minusDm: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const down = candles[i - 1].low - candles[i].low;
    plusDm[i] = up > down && up > 0 ? up : 0;
    minusDm[i] = down > up && down > 0 ? down : 0;
  }

  // Smooth DM and compute DX
  const smoothedPlusDm = calculateEma(plusDm, period);
  const smoothedMinusDm = calculateEma(minusDm, period);
  const dx: number[] = new Array(n).fill(0);

  for (let i = 0; i < n; i++) {
    const tr = atr[i] + 1e-12;
    const plusDi = (100 * smoothedPlusDm[i]) / tr;
    const minusDi = (100 * smoothedMinusDm[i]) / tr;
    const sum = plusDi + minusDi + 1e-12;
    dx[i] = (100 * Math.abs(plusDi - minusDi)) / sum;
  }

  return calculateEma(dx, period);
}

export interface CausalZigZagResult {
  fibRatios: number[];
  waveDirs: number[];
  waveHeightsAtr: number[];
  waveStarts: number[];
  waveEnds: number[];
  activeWaves: (ZigZagWave | null)[];
}

/**
 * Causal ZigZag without future lookahead:
 * Evaluates points in chronological sequence. Once price reverses by revMult * ATR,
 * a pivot point is locked into history and the active impulse wave is established.
 */
export function calculateCausalZigZag(
  candles: Candle[],
  atr: number[],
  revMult: number,
  minWaveMult: number
): CausalZigZagResult {
  const n = candles.length;
  const fibRatios = new Array(n).fill(NaN);
  const waveDirs = new Array(n).fill(0);
  const waveHeightsAtr = new Array(n).fill(NaN);
  const waveStarts = new Array(n).fill(NaN);
  const waveEnds = new Array(n).fill(NaN);
  const activeWaves: (ZigZagWave | null)[] = new Array(n).fill(null);

  if (n < 20) {
    return { fibRatios, waveDirs, waveHeightsAtr, waveStarts, waveEnds, activeWaves };
  }

  let zzDir = 1;
  let zzHigh = candles[0].high;
  let zzLow = candles[0].low;
  let lastSh = candles[0].high;
  let lastSl = candles[0].low;
  let lastShIdx = 0;
  let lastSlIdx = 0;

  let activeDir = 0; // 1 = up impulse, watching downward retracement; -1 = down impulse
  let activeWaveStart = NaN;
  let activeWaveEnd = NaN;
  let activeStartIdx = 0;
  let activeEndIdx = 0;

  for (let i = 20; i < n; i++) {
    const curAtr = atr[i];
    const thresh = revMult * curAtr;
    const high = candles[i].high;
    const low = candles[i].low;
    const close = candles[i].close;

    if (zzDir === 1) {
      if (high > zzHigh) {
        zzHigh = high;
        lastShIdx = i;
      }
      if (close < zzHigh - thresh) {
        lastSh = zzHigh;
        if (lastSh - lastSl >= minWaveMult * curAtr) {
          activeDir = 1; // Confirmed bullish impulse from lastSl to lastSh
          activeWaveStart = lastSl;
          activeWaveEnd = lastSh;
          activeStartIdx = lastSlIdx;
          activeEndIdx = lastShIdx;
        }
        zzDir = -1;
        zzLow = low;
        lastSlIdx = i;
      }
    } else {
      if (low < zzLow) {
        zzLow = low;
        lastSlIdx = i;
      }
      if (close > zzLow + thresh) {
        lastSl = zzLow;
        if (lastSh - lastSl >= minWaveMult * curAtr) {
          activeDir = -1; // Confirmed bearish impulse from lastSh to lastSl
          activeWaveStart = lastSh;
          activeWaveEnd = lastSl;
          activeStartIdx = lastShIdx;
          activeEndIdx = lastSlIdx;
        }
        zzDir = 1;
        zzHigh = high;
        lastShIdx = i;
      }
    }

    if (activeDir === 1 && activeWaveEnd - activeWaveStart > 0) {
      const r = (activeWaveEnd - close) / (activeWaveEnd - activeWaveStart);
      if (r >= -0.3 && r <= 1.05) {
        fibRatios[i] = r;
        waveDirs[i] = 1;
        waveHeightsAtr[i] = (activeWaveEnd - activeWaveStart) / (curAtr + 1e-12);
        waveStarts[i] = activeWaveStart;
        waveEnds[i] = activeWaveEnd;
        activeWaves[i] = {
          direction: 1,
          startIdx: activeStartIdx,
          endIdx: activeEndIdx,
          startPrice: activeWaveStart,
          endPrice: activeWaveEnd,
          height: activeWaveEnd - activeWaveStart,
          heightAtr: waveHeightsAtr[i],
        };
      }
    } else if (activeDir === -1 && activeWaveStart - activeWaveEnd > 0) {
      const r = (close - activeWaveEnd) / (activeWaveStart - activeWaveEnd);
      if (r >= -0.3 && r <= 1.05) {
        fibRatios[i] = r;
        waveDirs[i] = -1;
        waveHeightsAtr[i] = (activeWaveStart - activeWaveEnd) / (curAtr + 1e-12);
        waveStarts[i] = activeWaveStart;
        waveEnds[i] = activeWaveEnd;
        activeWaves[i] = {
          direction: -1,
          startIdx: activeStartIdx,
          endIdx: activeEndIdx,
          startPrice: activeWaveStart,
          endPrice: activeWaveEnd,
          height: activeWaveStart - activeWaveEnd,
          heightAtr: waveHeightsAtr[i],
        };
      }
    }
  }

  return { fibRatios, waveDirs, waveHeightsAtr, waveStarts, waveEnds, activeWaves };
}

export function computeFibLevels(startPrice: number, endPrice: number, direction: 1 | -1): FibLevels {
  const range = Math.abs(endPrice - startPrice);
  const ref = Math.max(Math.abs(startPrice), Math.abs(endPrice));
  if (direction === 1) {
    // Bullish impulse from startPrice (low) to endPrice (high)
    // Retracement is measured downward from endPrice
    return {
      level0: endPrice,
      level236: roundSymbolPrice(endPrice - 0.236 * range, ref),
      level382: roundSymbolPrice(endPrice - 0.382 * range, ref),
      level500: roundSymbolPrice(endPrice - 0.500 * range, ref),
      level618: roundSymbolPrice(endPrice - 0.618 * range, ref),
      level786: roundSymbolPrice(endPrice - 0.786 * range, ref),
      level886: roundSymbolPrice(endPrice - 0.886 * range, ref),
      level1000: startPrice,
      ext1272: roundSymbolPrice(endPrice + 0.272 * range, ref),
      ext1618: roundSymbolPrice(endPrice + 0.618 * range, ref),
    };
  } else {
    // Bearish impulse from startPrice (high) to endPrice (low)
    // Retracement is measured upward from endPrice
    return {
      level0: endPrice,
      level236: roundSymbolPrice(endPrice + 0.236 * range, ref),
      level382: roundSymbolPrice(endPrice + 0.382 * range, ref),
      level500: roundSymbolPrice(endPrice + 0.500 * range, ref),
      level618: roundSymbolPrice(endPrice + 0.618 * range, ref),
      level786: roundSymbolPrice(endPrice + 0.786 * range, ref),
      level886: roundSymbolPrice(endPrice + 0.886 * range, ref),
      level1000: startPrice,
      ext1272: roundSymbolPrice(endPrice - 0.272 * range, ref),
      ext1618: roundSymbolPrice(endPrice - 0.618 * range, ref),
    };
  }
}

export interface BaseIndicatorCache {
  atr: number[];
  ema20: number[];
  ema50: number[];
  ema200: number[];
  ema600: number[];
  sma20: number[];
  rsi: number[];
  adx: number[];
  atrRatio: number[];
  effRatio: number[];
  regimes: MarketRegime[];
  volAvg20: number[];
  mesoZz: CausalZigZagResult;
  bodyRatios: number[];
  upperWicks: number[];
  lowerWicks: number[];
  prevBodyRatios: number[];
  hours: number[];
  isWeekends: number[];
  htfTrendDir: number[];
  squeezeOn: number[];
  squeezeBreakoutDir: number[];
  sweepDir: number[];
  prevHigh20: number[];
  prevLow20: number[];
  prevHigh24: number[];
  prevLow24: number[];
}

export function prepareBaseIndicators(
  candles: Candle[],
  mesoRevAtr = DEFAULT_CONFIG.mesoRevAtr,
  mesoMinWaveAtr = DEFAULT_CONFIG.mesoMinWaveAtr
): BaseIndicatorCache {
  const n = candles.length;
  const closes = candles.map(c => c.close);
  const volumes = candles.map(c => c.volume);

  const atr = calculateAtr(candles, 14);
  const ema20 = calculateEma(closes, 20);
  const ema50 = calculateEma(closes, 50);
  const ema200 = calculateEma(closes, 200);
  const ema600 = calculateEma(closes, 600);
  const rsi = calculateRsi(closes, 14);
  const adxRaw = calculateAdx(candles, atr, 14);
  const mesoZz = calculateCausalZigZag(candles, atr, mesoRevAtr, mesoMinWaveAtr);
  const htfTrendDir = calculateCausalHtfTrend(candles);

  // Causal 3-day rolling median ATR baseline & 24-bar Kaufman Efficiency Ratio
  const atrBaseline = causalRollingMedian(atr, 864);
  const atrRatio = new Array<number>(n).fill(1);
  const effRatio = new Array<number>(n).fill(0.25);
  const adx = new Array<number>(n).fill(22);
  const regimes = new Array<MarketRegime>(n).fill('BALANCED');

  const absDiffs = new Array<number>(n).fill(0);
  let pathSum = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      absDiffs[i] = Math.abs(closes[i] - closes[i - 1]);
      pathSum += absDiffs[i];
      if (i > 24) {
        pathSum -= absDiffs[i - 24];
      }
    }
    const netMove = i >= 24 ? Math.abs(closes[i] - closes[i - 24]) : Math.abs(closes[i] - closes[0]);
    const er = pathSum > 1e-12 ? Math.min(1, Math.max(0, netMove / pathSum)) : 0.25;
    effRatio[i] = er;
    const ar = atr[i] / (atrBaseline[i] + 1e-12);
    atrRatio[i] = ar;
    const emaGapAtr = Math.abs(ema50[i] - ema200[i]) / (atr[i] + 1e-12);
    regimes[i] = classifyMarketRegime(ar, er, emaGapAtr);
    adx[i] = Math.max(adxRaw[i], 18.0 + er * 35.0);
  }

  // Rolling 20 volume average + candle geometry + Squeeze / Sweep causal primitives
  const volAvg20 = new Array<number>(n).fill(1);
  const bodyRatios = new Array<number>(n).fill(0);
  const upperWicks = new Array<number>(n).fill(0);
  const lowerWicks = new Array<number>(n).fill(0);
  const prevBodyRatios = new Array<number>(n).fill(0);
  const hours = new Array<number>(n).fill(0);
  const isWeekends = new Array<number>(n).fill(0);

  const sma20 = new Array<number>(n).fill(0);
  const bbWidthPct = new Array<number>(n).fill(0);
  const prevHigh20 = new Array<number>(n).fill(0);
  const prevLow20 = new Array<number>(n).fill(0);
  const prevHigh24 = new Array<number>(n).fill(0);
  const prevLow24 = new Array<number>(n).fill(0);

  let volSum = 0;
  let closeSum20 = 0;
  for (let i = 0; i < n; i++) {
    volSum += volumes[i];
    closeSum20 += closes[i];
    if (i >= 20) {
      volSum -= volumes[i - 20];
      closeSum20 -= closes[i - 20];
    }
    const winLen = Math.min(i + 1, 20);
    volAvg20[i] = volSum / winLen;
    sma20[i] = closeSum20 / winLen;

    let varSum = 0;
    for (let k = Math.max(0, i - 19); k <= i; k++) {
      const d = closes[k] - sma20[i];
      varSum += d * d;
    }
    const std20 = Math.sqrt(varSum / winLen);
    bbWidthPct[i] = (4.0 * std20) / (sma20[i] + 1e-12);

    // Strictly prior trailing highs/lows (excluding bar i itself)
    let hi20 = candles[Math.max(0, i - 1)].high;
    let lo20 = candles[Math.max(0, i - 1)].low;
    for (let k = Math.max(0, i - 20); k < i; k++) {
      if (candles[k].high > hi20) hi20 = candles[k].high;
      if (candles[k].low < lo20) lo20 = candles[k].low;
    }
    prevHigh20[i] = hi20;
    prevLow20[i] = lo20;

    let hi24 = candles[Math.max(0, i - 1)].high;
    let lo24 = candles[Math.max(0, i - 1)].low;
    for (let k = Math.max(0, i - 24); k < i; k++) {
      if (candles[k].high > hi24) hi24 = candles[k].high;
      if (candles[k].low < lo24) lo24 = candles[k].low;
    }
    prevHigh24[i] = hi24;
    prevLow24[i] = lo24;

    const c = candles[i];
    const cLen = Math.max(c.high - c.low, 1e-12);
    bodyRatios[i] = (c.close - c.open) / cLen;
    upperWicks[i] = (c.high - Math.max(c.open, c.close)) / cLen;
    lowerWicks[i] = (Math.min(c.open, c.close) - c.low) / cLen;
    prevBodyRatios[i] = i > 0 ? bodyRatios[i - 1] : 0;

    const date = new Date(c.timestamp);
    hours[i] = date.getUTCHours();
    const day = date.getUTCDay();
    isWeekends[i] = day === 0 || day === 6 ? 1 : 0;
  }

  const bbMedian = causalRollingMedian(bbWidthPct, 96);
  const squeezeOn = new Array<number>(n).fill(0);
  const squeezeBreakoutDir = new Array<number>(n).fill(0);
  const sweepDir = new Array<number>(n).fill(0);

  for (let i = 20; i < n; i++) {
    const halfBb = 0.5 * bbWidthPct[i] * sma20[i];
    const halfKc = 1.5 * atr[i];
    const bbInsideKc = halfBb > 0 && halfBb < halfKc;
    const isTightBand = bbMedian[i] > 0 && bbWidthPct[i] < bbMedian[i] * 0.85;
    squeezeOn[i] = bbInsideKc || isTightBand ? 1 : 0;
  }

  for (let i = 24; i < n; i++) {
    const c = candles[i];
    const curAtr = atr[i] + 1e-12;
    const volRatio = c.volume / (volAvg20[i] + 1e-12);
    const taker = c.takerBuyRatio ?? 0.5;
    const body = bodyRatios[i];

    // Check if squeeze compressed within prior 1..6 bars
    let hadSqueeze = false;
    for (let k = Math.max(20, i - 6); k < i; k++) {
      if (squeezeOn[k] === 1) {
        hadSqueeze = true;
        break;
      }
    }

    if (hadSqueeze) {
      if (c.close > prevHigh20[i] && body > 0.28 && volRatio >= 1.15 && taker >= 0.50) {
        squeezeBreakoutDir[i] = 1;
      } else if (c.close < prevLow20[i] && body < -0.28 && volRatio >= 1.15 && taker <= 0.50) {
        squeezeBreakoutDir[i] = -1;
      }
    }

    // 24-bar liquidity sweep & immediate reclaim inside prior extreme
    const sweepMinPoke = 0.08 * curAtr;
    if (
      c.low < prevLow24[i] - sweepMinPoke &&
      c.close > prevLow24[i] &&
      (lowerWicks[i] >= 0.34 || body >= 0.28) &&
      c.close >= c.open - 0.15 * (c.high - c.low)
    ) {
      sweepDir[i] = 1;
    } else if (
      c.high > prevHigh24[i] + sweepMinPoke &&
      c.close < prevHigh24[i] &&
      (upperWicks[i] >= 0.34 || body <= -0.28) &&
      c.close <= c.open + 0.15 * (c.high - c.low)
    ) {
      sweepDir[i] = -1;
    }
  }

  return {
    atr,
    ema20,
    ema50,
    ema200,
    ema600,
    sma20,
    rsi,
    adx,
    atrRatio,
    effRatio,
    regimes,
    volAvg20,
    mesoZz,
    bodyRatios,
    upperWicks,
    lowerWicks,
    prevBodyRatios,
    hours,
    isWeekends,
    htfTrendDir,
    squeezeOn,
    squeezeBreakoutDir,
    sweepDir,
    prevHigh20,
    prevLow20,
    prevHigh24,
    prevLow24,
  };
}

export function extractFeaturesWithBase(
  candles: Candle[],
  base: BaseIndicatorCache,
  config: StrategyConfig = DEFAULT_CONFIG
): {
  features: CandleFeatures[];
  atr: number[];
  microZz: CausalZigZagResult;
  mesoZz: CausalZigZagResult;
  ema50: number[];
  ema200: number[];
  ema600: number[];
  rsi: number[];
  adx: number[];
  base: BaseIndicatorCache;
} {
  const n = candles.length;
  const zzMinWave = config.adaptiveEnabled
    ? Math.max(1.8, config.microMinWaveAtr * 0.80)
    : config.microMinWaveAtr;
  const microZz = calculateCausalZigZag(candles, base.atr, config.microRevAtr, zzMinWave);

  const keyFibLevels = [0.382, 0.500, 0.618, 0.786];
  const features: CandleFeatures[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const curAtr = base.atr[i] + 1e-12;
    const fibR = microZz.fibRatios[i];
    let minFibDist = 1.0;
    if (!isNaN(fibR)) {
      minFibDist = Math.min(...keyFibLevels.map(lvl => Math.abs(fibR - lvl)));
    }

    const waveHeightAtr = isNaN(microZz.waveHeightsAtr[i]) ? 0 : microZz.waveHeightsAtr[i];
    const slBuf = config.slAtrBuffer ?? DEFAULT_CONFIG.slAtrBuffer;
    let estRrr = 1.5;
    if (!isNaN(fibR) && fibR < config.slFibLevel) {
      const atrRiskRatio = waveHeightAtr > 0 ? slBuf / waveHeightAtr : 0;
      const riskRatio = config.slFibLevel - fibR + atrRiskRatio;
      const rewardRatio = fibR + config.tpFibExt;
      if (riskRatio > 0 && rewardRatio > 0) {
        estRrr = rewardRatio / riskRatio;
      }
    }

    const sqDir = base.squeezeBreakoutDir[i] ?? 0;
    const swDir = base.sweepDir[i] ?? 0;
    const engineId = sqDir !== 0 ? 2 : swDir !== 0 ? 3 : microZz.waveDirs[i] !== 0 ? 1 : 0;

    const hour = base.hours[i];
    const ema50SlopeAtr = i >= 6 ? (base.ema50[i] - base.ema50[i - 6]) / curAtr : 0;
    features[i] = {
      fibRatio: isNaN(fibR) ? 0.5 : fibR,
      minFibDist,
      waveHeightAtr,
      waveDir: microZz.waveDirs[i],
      mesoFibRatio: isNaN(base.mesoZz.fibRatios[i]) ? 0.5 : base.mesoZz.fibRatios[i],
      mesoWaveDir: base.mesoZz.waveDirs[i],
      fibAligned: microZz.waveDirs[i] === base.mesoZz.waveDirs[i] && microZz.waveDirs[i] !== 0 ? 1 : 0,
      bodyRatio: base.bodyRatios[i],
      upperWick: base.upperWicks[i],
      lowerWick: base.lowerWicks[i],
      candleSizeAtr: (c.high - c.low) / curAtr,
      prevBodyRatio: base.prevBodyRatios[i],
      volRatio: c.volume / (base.volAvg20[i] + 1e-12),
      takerBuyRatio: c.takerBuyRatio ?? 0.5,
      atrPct: curAtr / c.close,
      ema50Dist: (c.close - base.ema50[i]) / curAtr,
      ema200Dist: (c.close - base.ema200[i]) / curAtr,
      ema600Dist: (c.close - base.ema600[i]) / curAtr,
      ema50Gt200: base.ema50[i] > base.ema200[i] ? 1 : 0,
      ema50SlopeAtr,
      rsi: base.rsi[i],
      adx: base.adx[i],
      hourSin: Math.sin((2 * Math.PI * hour) / 24),
      hourCos: Math.cos((2 * Math.PI * hour) / 24),
      isWeekend: base.isWeekends[i],
      rrr: estRrr,
      atrRatio: base.atrRatio[i],
      effRatio: base.effRatio[i],
      regime: base.regimes[i],
      htfTrendDir: base.htfTrendDir[i] ?? 0,
      squeezeOn: base.squeezeOn[i] ?? 0,
      squeezeBreakoutDir: sqDir,
      sweepDir: swDir,
      engineId,
    };
  }

  return {
    features,
    atr: base.atr,
    microZz,
    mesoZz: base.mesoZz,
    ema50: base.ema50,
    ema200: base.ema200,
    ema600: base.ema600,
    rsi: base.rsi,
    adx: base.adx,
    base,
  };
}

export function extractFeatures(
  candles: Candle[],
  config: StrategyConfig = DEFAULT_CONFIG
): {
  features: CandleFeatures[];
  atr: number[];
  microZz: CausalZigZagResult;
  mesoZz: CausalZigZagResult;
  ema50: number[];
  ema200: number[];
  ema600: number[];
  rsi: number[];
  adx: number[];
  base: BaseIndicatorCache;
} {
  const base = prepareBaseIndicators(candles, config.mesoRevAtr, config.mesoMinWaveAtr);
  return extractFeaturesWithBase(candles, base, config);
}

interface CandidateSetup {
  engine: StrategyEngineId;
  direction: 1 | -1;
  sl: number;
  tp: number;
  waveStart: number;
  waveEnd: number;
  fibRatio: number;
}

export function generateCandidateSignals(
  candles: Candle[],
  features: CandleFeatures[],
  atr: number[],
  microZz: CausalZigZagResult,
  config: StrategyConfig,
  forLive = false,
  baseCache?: BaseIndicatorCache
): Signal[] {
  const n = candles.length;
  const signals: Signal[] = [];
  const endIdx = forLive ? n : n - config.maxHoldBars - 1;
  const base = baseCache ?? prepareBaseIndicators(candles, config.mesoRevAtr, config.mesoMinWaveAtr);

  const enableFib = config.enableFibEngine ?? true;
  const enableSqueeze = config.enableSqueezeEngine ?? true;
  const enableSweep = config.enableSweepEngine ?? true;
  const trailingStopEnabled = config.trailingStopEnabled ?? true;
  const timeframeMode = config.timeframeMode ?? 'auto_mtf';
  const tfLabel = timeframeMode === '15m' ? '15m' : timeframeMode === 'auto_mtf' ? '15m+5m' : '5m';

  const regimeConfigs: Record<MarketRegime, StrategyConfig> = {
    BALANCED: config.adaptiveEnabled ? adaptConfigForRegime(config, 'BALANCED') : config,
    QUIET_RANGE: config.adaptiveEnabled ? adaptConfigForRegime(config, 'QUIET_RANGE') : config,
    TREND_EXPANSION: config.adaptiveEnabled ? adaptConfigForRegime(config, 'TREND_EXPANSION') : config,
    HIGH_VOL_CHOP: config.adaptiveEnabled ? adaptConfigForRegime(config, 'HIGH_VOL_CHOP') : config,
  };

  for (let i = 20; i < endIdx; i++) {
    const feat = features[i];
    const barCfg = config.adaptiveEnabled
      ? regimeConfigs[feat.regime ?? 'BALANCED']
      : config;
    const c = candles[i];
    const refEntry = forLive || i + 1 >= n ? c.close : candles[i + 1].open;
    const curAtr = atr[i] > 0 ? atr[i] : 1e-6;
    const slBuf = Math.max(0.75, barCfg.slAtrBuffer ?? DEFAULT_CONFIG.slAtrBuffer);
    const htfDir = feat.htfTrendDir ?? base.htfTrendDir[i] ?? 0;
    const curTaker = feat.takerBuyRatio ?? c.takerBuyRatio ?? 0.5;
    const curSlope = feat.ema50SlopeAtr ?? 0;

    const candidates: CandidateSetup[] = [];

    // Engine 1: FIB_PULLBACK (严格顺大势 + 趋势效率 ADX>=24 + 主动盘口一致)
    if (enableFib) {
      const wDir = microZz.waveDirs[i];
      if (wDir !== 0 && feat.waveHeightAtr >= barCfg.microMinWaveAtr) {
        const inFib = feat.fibRatio >= barCfg.fibMin && feat.fibRatio <= barCfg.fibMax;
        if (inFib && feat.adx >= 24) {
          const bullCandle =
            (feat.lowerWick > 0.34 && feat.bodyRatio > -0.15) ||
            feat.bodyRatio > 0.38 ||
            (feat.bodyRatio > 0.20 && feat.prevBodyRatio < -0.20);
          const bearCandle =
            (feat.upperWick > 0.34 && feat.bodyRatio < 0.15) ||
            feat.bodyRatio < -0.38 ||
            (feat.bodyRatio < -0.20 && feat.prevBodyRatio > 0.20);
          const ema200OkLong = feat.ema200Dist > 0;
          const ema200OkShort = feat.ema200Dist < 0;
          const htfAllowsLong =
            timeframeMode !== 'auto_mtf' ||
            htfDir === 1 ||
            (htfDir === 0 && feat.ema200Dist > 0.35);
          const htfAllowsShort =
            timeframeMode !== 'auto_mtf' ||
            htfDir === -1 ||
            (htfDir === 0 && feat.ema200Dist < -0.35);
          const takerAllowsLong = curTaker >= 0.50;
          const takerAllowsShort = curTaker <= 0.50;

          let signalDir: 1 | -1 | 0 = 0;
          if (wDir === 1 && bullCandle && ema200OkLong && htfAllowsLong && takerAllowsLong) {
            signalDir = 1;
          } else if (wDir === -1 && bearCandle && ema200OkShort && htfAllowsShort && takerAllowsShort) {
            signalDir = -1;
          }

          if (signalDir !== 0) {
            const ws = microZz.waveStarts[i];
            const we = microZz.waveEnds[i];
            const waveRange = Math.abs(we - ws);
            if (waveRange > 0 && !isNaN(waveRange)) {
              const sl =
                signalDir === 1
                  ? we - barCfg.slFibLevel * waveRange - slBuf * curAtr
                  : we + barCfg.slFibLevel * waveRange + slBuf * curAtr;
              const tp =
                signalDir === 1
                  ? we + barCfg.tpFibExt * waveRange
                  : we - barCfg.tpFibExt * waveRange;
              candidates.push({
                engine: 'FIB_PULLBACK',
                direction: signalDir,
                sl,
                tp,
                waveStart: ws,
                waveEnd: we,
                fibRatio: feat.fibRatio,
              });
            }
          }
        }
      }
    }

    // Engine 2: SQUEEZE_BREAKOUT (起步区 -0.25<dir*ema200<=2.60 + 15m不逆向 + 放量>=1.45 + 盘口一致)
    const sqDir = feat.squeezeBreakoutDir ?? base.squeezeBreakoutDir[i] ?? 0;
    if (enableSqueeze && i >= 24 && (sqDir === 1 || sqDir === -1)) {
      const sDir: 1 | -1 = sqDir === 1 ? 1 : -1;
      const dirEma200 = sDir * feat.ema200Dist;
      const emaOk = dirEma200 > -0.25 && dirEma200 <= 2.60;
      const htfOk = timeframeMode !== 'auto_mtf' || htfDir === 0 || htfDir === sDir;
      const volOk = feat.volRatio >= 1.45;
      const takerOk = sDir === 1 ? curTaker >= 0.52 : curTaker <= 0.48;

      if (emaOk && htfOk && volOk && takerOk && feat.adx >= 16) {
        const boxLow = base.prevLow20[i];
        const boxHigh = base.prevHigh20[i];
        const boxMid = 0.5 * (boxLow + boxHigh);
        const ws = sDir === 1 ? boxLow : boxHigh;
        const we = sDir === 1 ? boxHigh : boxLow;
        const sl =
          sDir === 1
            ? Math.min(boxMid, c.low) - slBuf * curAtr
            : Math.max(boxMid, c.high) + slBuf * curAtr;
        const riskEst = Math.abs(refEntry - sl);
        const targetMult = feat.regime === 'TREND_EXPANSION' ? 2.65 : 2.25;
        const tp =
          sDir === 1
            ? refEntry + Math.max(barCfg.minRrr + 0.35, targetMult) * riskEst
            : refEntry - Math.max(barCfg.minRrr + 0.35, targetMult) * riskEst;

        candidates.push({
          engine: 'SQUEEZE_BREAKOUT',
          direction: sDir,
          sl,
          tp,
          waveStart: ws,
          waveEnd: we,
          fibRatio: 0.0,
        });
      }
    }

    // Engine 3: LIQUIDITY_SWEEP (顺势回踩扫损收回，严禁逆势接飞刀)
    const swDir = feat.sweepDir ?? base.sweepDir[i] ?? 0;
    if (enableSweep && i >= 24 && (swDir === 1 || swDir === -1)) {
      const sDir: 1 | -1 = swDir === 1 ? 1 : -1;
      const dirSlope = sDir * curSlope;
      const dirEma200 = sDir * feat.ema200Dist;
      const trendOk = (htfDir === sDir && dirSlope > 0) || (dirEma200 > 0.20 && dirSlope > 0.10);
      const volOk = feat.volRatio >= 1.25;
      const takerOk = sDir === 1 ? curTaker >= 0.51 : curTaker <= 0.49;

      if (trendOk && volOk && takerOk) {
        const ws = sDir === 1 ? c.low : c.high;
        const we = sDir === 1 ? base.prevHigh24[i] : base.prevLow24[i];
        const sweepBuf = Math.max(0.80, slBuf * 0.90);
        const sl = sDir === 1 ? c.low - sweepBuf * curAtr : c.high + sweepBuf * curAtr;
        const riskEst = Math.abs(refEntry - sl);
        const minTarget = Math.max(barCfg.minRrr + 0.30, 2.15) * riskEst;
        const maxTarget = 3.00 * riskEst;
        const structDist = Math.abs(we - refEntry);
        const targetDist = Math.min(maxTarget, Math.max(minTarget, structDist * 0.90));
        const tp = sDir === 1 ? refEntry + targetDist : refEntry - targetDist;

        candidates.push({
          engine: 'LIQUIDITY_SWEEP',
          direction: sDir,
          sl,
          tp,
          waveStart: ws,
          waveEnd: we,
          fibRatio: Math.min(1.0, Math.max(0.0, feat.fibRatio)),
        });
      }
    }

    if (candidates.length === 0) continue;

    // Pick best valid candidate (priority: FIB_PULLBACK -> SQUEEZE_BREAKOUT -> LIQUIDITY_SWEEP after validation)
    let chosen: { cand: CandidateSetup; risk: number; reward: number; rrr: number } | null = null;
    for (const cand of candidates) {
      const risk = cand.direction === 1 ? refEntry - cand.sl : cand.sl - refEntry;
      const reward = cand.direction === 1 ? cand.tp - refEntry : refEntry - cand.tp;
      if (risk <= 0 || reward <= 0) continue;
      if (risk / refEntry < barCfg.minSlPct) continue;
      const rrr = reward / risk;
      if (rrr < barCfg.minRrr) continue;
      chosen = { cand, risk, reward, rrr };
      break;
    }

    if (!chosen) continue;

    const { cand, risk, rrr } = chosen;
    const signalDir = cand.direction;
    const slPrice = roundSymbolPrice(cand.sl, refEntry);
    const tpPrice = roundSymbolPrice(cand.tp, refEntry);

    // Simulate forward outcome (+1.75R profit-lock & +2.25R ATR runner trailing stop if enabled)
    let exitPrice: number | undefined;
    let exitTimestamp: number | undefined;
    let exitReason: 'TP' | 'TRAIL' | 'SL' | 'TIMEOUT' | undefined;
    let pnl: number | undefined;
    let pnlR: number | undefined;
    let pnlPercent: number | undefined;
    let holdingBars: number | undefined;
    let beTriggered = false;

    if (!forLive && i + 1 < n) {
      let activeSl = slPrice;
      const maxForward = Math.min(n, i + 1 + config.maxHoldBars);
      for (let j = i + 1; j < maxForward; j++) {
        const bar = candles[j];
        if (signalDir === 1) {
          if (bar.low <= activeSl) {
            exitPrice = activeSl * (1 - config.slippage);
            exitReason = beTriggered && activeSl >= refEntry ? 'TRAIL' : 'SL';
            exitTimestamp = bar.timestamp;
            holdingBars = j - i;
            break;
          }
          if (bar.high >= tpPrice) {
            exitPrice = tpPrice;
            exitReason = 'TP';
            exitTimestamp = bar.timestamp;
            holdingBars = j - i;
            break;
          }
          if (trailingStopEnabled) {
            const closeMove = bar.close - refEntry;
            if (closeMove >= 1.75 * risk) {
              beTriggered = true;
              const lockPrice = roundSymbolPrice(
                refEntry * (1 + config.takerFee * 2 + config.slippage) + 0.45 * risk,
                refEntry
              );
              if (lockPrice > activeSl) activeSl = lockPrice;
            }
            if (closeMove >= 2.25 * risk) {
              const barAtr = atr[j] > 0 ? atr[j] : curAtr;
              const trailCand = roundSymbolPrice(
                bar.close - Math.max(1.05 * barAtr, 0.75 * risk),
                refEntry
              );
              if (trailCand > activeSl) activeSl = trailCand;
            }
          }
        } else {
          if (bar.high >= activeSl) {
            exitPrice = activeSl * (1 + config.slippage);
            exitReason = beTriggered && activeSl <= refEntry ? 'TRAIL' : 'SL';
            exitTimestamp = bar.timestamp;
            holdingBars = j - i;
            break;
          }
          if (bar.low <= tpPrice) {
            exitPrice = tpPrice;
            exitReason = 'TP';
            exitTimestamp = bar.timestamp;
            holdingBars = j - i;
            break;
          }
          if (trailingStopEnabled) {
            const closeMove = refEntry - bar.close;
            if (closeMove >= 1.75 * risk) {
              beTriggered = true;
              const lockPrice = roundSymbolPrice(
                refEntry * (1 - (config.takerFee * 2 + config.slippage)) - 0.45 * risk,
                refEntry
              );
              if (lockPrice < activeSl) activeSl = lockPrice;
            }
            if (closeMove >= 2.25 * risk) {
              const barAtr = atr[j] > 0 ? atr[j] : curAtr;
              const trailCand = roundSymbolPrice(
                bar.close + Math.max(1.05 * barAtr, 0.75 * risk),
                refEntry
              );
              if (trailCand < activeSl) activeSl = trailCand;
            }
          }
        }
      }

      // If neither TP nor SL/TRAIL was hit before maxHoldBars, exit at close of timeout bar
      if (!exitReason && maxForward > i + 1) {
        const lastBar = candles[maxForward - 1];
        exitPrice =
          signalDir === 1
            ? lastBar.close * (1 - config.slippage)
            : lastBar.close * (1 + config.slippage);
        exitReason = 'TIMEOUT';
        exitTimestamp = lastBar.timestamp;
        holdingBars = maxForward - 1 - i;
      }

      if (exitPrice !== undefined) {
        const rawPnl = signalDir * (exitPrice - refEntry);
        pnlR = rawPnl / risk;
        pnlPercent = (signalDir * (exitPrice - refEntry)) / refEntry;
        // Standardized 1% equity risk dollar PnL
        pnl = Math.round(pnlR * (config.initialCapital * config.riskPerTrade) * 100) / 100;
      }
    }

    signals.push({
      id: `sig_${c.timestamp}_${cand.engine}_${signalDir > 0 ? 'L' : 'S'}`,
      idx: i,
      timestamp: c.timestamp,
      direction: signalDir,
      strategyEngine: cand.engine,
      engineLabel: getEngineLabel(cand.engine),
      timeframeLabel: tfLabel,
      entryPrice: roundSymbolPrice(refEntry, refEntry),
      slPrice,
      tpPrice,
      rrr: Math.round(rrr * 100) / 100,
      fibRatio: Math.round(cand.fibRatio * 1000) / 1000,
      mlProbability: 0.5,
      threshold: 0.42,
      mlApproved: true,
      waveStart: roundSymbolPrice(cand.waveStart, refEntry),
      waveEnd: roundSymbolPrice(cand.waveEnd, refEntry),
      beTriggered,
      exitPrice: exitPrice !== undefined ? roundSymbolPrice(exitPrice, refEntry) : undefined,
      exitTimestamp,
      exitReason,
      pnl,
      pnlR: pnlR !== undefined ? Math.round(pnlR * 100) / 100 : undefined,
      pnlPercent: pnlPercent !== undefined ? Math.round(pnlPercent * 10000) / 100 : undefined,
      holdingBars,
    });
  }

  return signals;
}

export interface DynamicOrderPlanInput {
  accountEquity: number;
  freeMargin?: number;
  entryPrice: number;
  riskDistance: number;
  riskPerTrade: number;
  maxLeverage: number;
  maxConcurrentPositions?: number;
  portfolioMarginUtilization?: number;
  minNotional?: number;
  marginSafetyRatio?: number;
}

export interface DynamicOrderPlanResult {
  suggestedQty: number;
  rawQty: number;
  marginRequired: number;
  perTradeMarginCap: number;
  clippedByBudget: boolean;
  clippedByMargin: boolean;
  marginInsufficient: boolean;
  effectiveEquity: number;
}

/**
 * 根据账户总金额、最大并发槽位与可用保证金，自动计算并缩放单笔开仓保证金上限与安全下单张数。
 * 保持与实盘机器人 step4_live_bot.py (`compute_safe_order_qty`) 完全一致。
 */
export function calculateDynamicOrderPlan(input: DynamicOrderPlanInput): DynamicOrderPlanResult {
  const equity = Math.max(0, Number.isFinite(input.accountEquity) ? input.accountEquity : 0);
  const entry = Number.isFinite(input.entryPrice) ? input.entryPrice : 0;
  const riskDist = Number.isFinite(input.riskDistance) ? input.riskDistance : 0;
  const riskPct = Math.max(0, Number.isFinite(input.riskPerTrade) ? input.riskPerTrade : 0.01);
  const leverage = Math.max(1, Number.isFinite(input.maxLeverage) ? input.maxLeverage : 5);
  const slots = Math.max(1, Math.round(input.maxConcurrentPositions ?? 3));
  const utilization = Math.min(0.95, Math.max(0.20, input.portfolioMarginUtilization ?? 0.85));
  const minNotional = Math.max(5, input.minNotional ?? 5);
  const safetyRatio = Math.min(0.98, Math.max(0.5, input.marginSafetyRatio ?? 0.88));
  const freeMargin =
    input.freeMargin !== undefined && Number.isFinite(input.freeMargin)
      ? Math.max(0, input.freeMargin)
      : equity;

  if (equity <= 0 || entry <= 0 || riskDist <= 0) {
    return {
      suggestedQty: 0,
      rawQty: 0,
      marginRequired: 0,
      perTradeMarginCap: 0,
      clippedByBudget: false,
      clippedByMargin: false,
      marginInsufficient: true,
      effectiveEquity: equity,
    };
  }

  const baseSlotMargin = (equity * utilization) / slots;
  const usableFree = Math.max(0, freeMargin * safetyRatio);
  const minMarginForExchange = (minNotional / leverage) * 1.12;

  let perTradeMarginCap = baseSlotMargin;
  if (baseSlotMargin < minMarginForExchange && usableFree >= minMarginForExchange) {
    perTradeMarginCap = Math.min(usableFree, minMarginForExchange * 1.05);
  } else if (usableFree > 0) {
    perTradeMarginCap = Math.min(baseSlotMargin, usableFree);
  }

  const qtyByRisk = (equity * riskPct) / riskDist;
  const qtyByEquity = (equity * leverage) / entry;
  const qtyByBudget = (perTradeMarginCap * leverage) / entry;
  const qtyByMargin = (usableFree * leverage) / entry;

  const rawQty = Math.max(0, Math.min(qtyByRisk, qtyByEquity, qtyByBudget, qtyByMargin));
  const suggestedQty = Math.floor(rawQty * 1000) / 1000;
  const marginRequired = (suggestedQty * entry) / leverage;
  const clippedByMargin = qtyByMargin < Math.min(qtyByRisk, qtyByEquity, qtyByBudget);
  const clippedByBudget = !clippedByMargin && qtyByBudget < Math.min(qtyByRisk, qtyByEquity);
  const marginInsufficient = usableFree * leverage < minNotional;

  return {
    suggestedQty,
    rawQty,
    marginRequired,
    perTradeMarginCap,
    clippedByBudget,
    clippedByMargin,
    marginInsufficient,
    effectiveEquity: equity,
  };
}

/**
 * 根据监控币种数量动态计算最大同时开仓上限；开启自动跟随（默认）时等于当前监控标的数 (1~8)。
 */
export function resolveMaxConcurrentPositions(
  monitoredCount: number,
  config?: Pick<StrategyConfig, 'autoSyncMaxPositions' | 'maxConcurrentPositions'>
): number {
  const clampedCount = Math.max(1, Math.min(8, Math.round(Number.isFinite(monitoredCount) ? monitoredCount : 1)));
  if (config?.autoSyncMaxPositions === false) {
    const manual = config.maxConcurrentPositions ?? clampedCount;
    return Math.max(1, Math.min(8, Math.round(Number.isFinite(manual) ? manual : clampedCount)));
  }
  return clampedCount;
}


