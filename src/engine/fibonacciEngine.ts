import {
  Candle,
  CandleFeatures,
  DEFAULT_CONFIG,
  FibLevels,
  MarketRegime,
  Signal,
  StrategyConfig,
  ZigZagWave,
} from '../types/trading';
import { roundSymbolPrice } from './symbolUtils';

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
      fibMin: roundDec(Math.max(baseConfig.fibMin, 0.45), 3),
      slFibLevel: roundDec(Math.max(baseConfig.slFibLevel, 1.08), 3),
      slAtrBuffer: roundDec(Math.max(baseSlBuf, 0.75), 2),
      tpFibExt: roundDec(Math.min(baseConfig.tpFibExt, 0.12), 3),
      minRrr: roundDec(Math.min(1.50, baseConfig.minRrr + 0.10), 2),
      minSlPct: roundDec(Math.max(baseConfig.minSlPct, 0.0024), 5),
    };
  }
  if (regime === 'TREND_EXPANSION') {
    return {
      ...baseConfig,
      microMinWaveAtr: roundDec(Math.max(2.4, baseConfig.microMinWaveAtr * 0.95), 2),
      fibMin: roundDec(Math.max(0.32, baseConfig.fibMin - 0.05), 3),
      fibMax: roundDec(Math.min(0.76, baseConfig.fibMax), 3),
      slAtrBuffer: baseSlBuf,
      tpFibExt: roundDec(Math.max(baseConfig.tpFibExt, 0.25), 3),
      minRrr: roundDec(Math.max(1.08, baseConfig.minRrr), 2),
    };
  }
  if (regime === 'QUIET_RANGE') {
    return {
      ...baseConfig,
      microMinWaveAtr: roundDec(Math.max(2.2, baseConfig.microMinWaveAtr * 0.82), 2),
      slFibLevel: roundDec(Math.max(1.00, baseConfig.slFibLevel), 3),
      slAtrBuffer: roundDec(Math.max(0.45, baseSlBuf * 0.80), 2),
      tpFibExt: roundDec(Math.min(baseConfig.tpFibExt, 0.10), 3),
      minRrr: roundDec(Math.max(1.02, baseConfig.minRrr - 0.06), 2),
      minSlPct: roundDec(Math.max(0.0014, baseConfig.minSlPct * 0.80), 5),
    };
  }
  return { ...baseConfig, slAtrBuffer: baseSlBuf };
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
  ema50: number[];
  ema200: number[];
  ema600: number[];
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
  const ema50 = calculateEma(closes, 50);
  const ema200 = calculateEma(closes, 200);
  const ema600 = calculateEma(closes, 600);
  const rsi = calculateRsi(closes, 14);
  const adxRaw = calculateAdx(candles, atr, 14);
  const mesoZz = calculateCausalZigZag(candles, atr, mesoRevAtr, mesoMinWaveAtr);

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

  // Rolling 20 volume average + candle geometry
  const volAvg20 = new Array<number>(n).fill(1);
  const bodyRatios = new Array<number>(n).fill(0);
  const upperWicks = new Array<number>(n).fill(0);
  const lowerWicks = new Array<number>(n).fill(0);
  const prevBodyRatios = new Array<number>(n).fill(0);
  const hours = new Array<number>(n).fill(0);
  const isWeekends = new Array<number>(n).fill(0);

  let volSum = 0;
  for (let i = 0; i < n; i++) {
    volSum += volumes[i];
    if (i >= 20) volSum -= volumes[i - 20];
    volAvg20[i] = volSum / Math.min(i + 1, 20);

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

  return {
    atr,
    ema50,
    ema200,
    ema600,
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
} {
  const base = prepareBaseIndicators(candles, config.mesoRevAtr, config.mesoMinWaveAtr);
  return extractFeaturesWithBase(candles, base, config);
}

export function generateCandidateSignals(
  candles: Candle[],
  features: CandleFeatures[],
  atr: number[],
  microZz: CausalZigZagResult,
  config: StrategyConfig,
  forLive = false
): Signal[] {
  const n = candles.length;
  const signals: Signal[] = [];
  const endIdx = forLive ? n : n - config.maxHoldBars - 1;

  const regimeConfigs: Record<MarketRegime, StrategyConfig> = {
    BALANCED: config.adaptiveEnabled ? adaptConfigForRegime(config, 'BALANCED') : config,
    QUIET_RANGE: config.adaptiveEnabled ? adaptConfigForRegime(config, 'QUIET_RANGE') : config,
    TREND_EXPANSION: config.adaptiveEnabled ? adaptConfigForRegime(config, 'TREND_EXPANSION') : config,
    HIGH_VOL_CHOP: config.adaptiveEnabled ? adaptConfigForRegime(config, 'HIGH_VOL_CHOP') : config,
  };

  for (let i = 20; i < endIdx; i++) {
    const feat = features[i];
    const wDir = microZz.waveDirs[i];
    if (wDir === 0) continue;

    const barCfg = config.adaptiveEnabled
      ? regimeConfigs[feat.regime ?? 'BALANCED']
      : config;

    if (feat.waveHeightAtr < barCfg.microMinWaveAtr) continue;

    const inFib = feat.fibRatio >= barCfg.fibMin && feat.fibRatio <= barCfg.fibMax;
    if (!inFib) continue;

    // Candlestick pattern filters (refined for pullback absorption without weak opposing bodies)
    const bullCandle =
      (feat.lowerWick > 0.34 && feat.bodyRatio > -0.15) ||
      feat.bodyRatio > 0.38 ||
      (feat.bodyRatio > 0.20 && feat.prevBodyRatio < -0.20);

    const bearCandle =
      (feat.upperWick > 0.34 && feat.bodyRatio < 0.15) ||
      feat.bodyRatio < -0.38 ||
      (feat.bodyRatio < -0.20 && feat.prevBodyRatio > 0.20);

    const ema50Gt200 = feat.ema50Gt200 ?? (feat.ema50Dist < feat.ema200Dist ? 1 : 0);
    const bullTrend = feat.ema200Dist > 0 || (ema50Gt200 === 1 && feat.ema200Dist > -0.55);
    const bearTrend = feat.ema200Dist < 0 || (ema50Gt200 === 0 && feat.ema200Dist < 0.55);

    let signalDir: 1 | -1 | 0 = 0;
    if (wDir === 1 && bullCandle && bullTrend && feat.adx > 16) {
      signalDir = 1;
    } else if (wDir === -1 && bearCandle && bearTrend && feat.adx > 16) {
      signalDir = -1;
    }

    if (signalDir === 0) continue;

    const c = candles[i];
    const refEntry = forLive || i + 1 >= n ? c.close : candles[i + 1].open;
    const ws = microZz.waveStarts[i];
    const we = microZz.waveEnds[i];
    const waveRange = Math.abs(we - ws);
    if (waveRange <= 0 || isNaN(waveRange)) continue;

    let sl = 0;
    let tp = 0;
    let risk = 0;
    let reward = 0;
    const slBuf = barCfg.slAtrBuffer ?? DEFAULT_CONFIG.slAtrBuffer;

    if (signalDir === 1) {
      sl = we - barCfg.slFibLevel * waveRange - slBuf * atr[i];
      tp = we + barCfg.tpFibExt * waveRange;
      risk = refEntry - sl;
      reward = tp - refEntry;
    } else {
      sl = we + barCfg.slFibLevel * waveRange + slBuf * atr[i];
      tp = we - barCfg.tpFibExt * waveRange;
      risk = sl - refEntry;
      reward = refEntry - tp;
    }

    if (risk <= 0 || reward <= 0) continue;
    if (risk / refEntry < barCfg.minSlPct) continue; // Minimum stop loss distance
    const rrr = reward / risk;
    if (rrr < barCfg.minRrr) continue; // Must satisfy minimum structural RRR

    const slPrice = roundSymbolPrice(sl, refEntry);
    const tpPrice = roundSymbolPrice(tp, refEntry);

    // Simulate forward outcome if not strictly forLive evaluation
    let exitPrice: number | undefined;
    let exitTimestamp: number | undefined;
    let exitReason: 'TP' | 'SL' | 'TIMEOUT' | undefined;
    let pnl: number | undefined;
    let pnlR: number | undefined;
    let pnlPercent: number | undefined;
    let holdingBars: number | undefined;

    if (!forLive && i + 1 < n) {
      const maxForward = Math.min(n, i + 1 + config.maxHoldBars);
      for (let j = i + 1; j < maxForward; j++) {
        const bar = candles[j];
        if (signalDir === 1) {
          if (bar.low <= slPrice) {
            exitPrice = slPrice * (1 - config.slippage);
            exitReason = 'SL';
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
        } else {
          if (bar.high >= slPrice) {
            exitPrice = slPrice * (1 + config.slippage);
            exitReason = 'SL';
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
        }
      }

      // If neither TP nor SL was hit before maxHoldBars, exit at close of timeout bar
      if (!exitReason && maxForward > i + 1) {
        const lastBar = candles[maxForward - 1];
        exitPrice = signalDir === 1 ? lastBar.close * (1 - config.slippage) : lastBar.close * (1 + config.slippage);
        exitReason = 'TIMEOUT';
        exitTimestamp = lastBar.timestamp;
        holdingBars = maxForward - 1 - i;
      }

      if (exitPrice !== undefined) {
        const rawPnl = signalDir * (exitPrice - refEntry);
        pnlR = rawPnl / risk;
        pnlPercent = (signalDir * (exitPrice - refEntry)) / refEntry;
        // Standardized 1% equity risk ($100 on $10k account) dollar PnL
        pnl = Math.round(pnlR * (config.initialCapital * config.riskPerTrade) * 100) / 100;
      }
    }

    signals.push({
      id: `sig_${c.timestamp}_${signalDir > 0 ? 'L' : 'S'}`,
      idx: i,
      timestamp: c.timestamp,
      direction: signalDir,
      entryPrice: roundSymbolPrice(refEntry, refEntry),
      slPrice,
      tpPrice,
      rrr: Math.round(rrr * 100) / 100,
      fibRatio: Math.round(feat.fibRatio * 1000) / 1000,
      mlProbability: 0.5,
      threshold: 0.42,
      mlApproved: true,
      waveStart: roundSymbolPrice(ws, refEntry),
      waveEnd: roundSymbolPrice(we, refEntry),
      exitPrice: exitPrice !== undefined ? roundSymbolPrice(exitPrice, refEntry) : undefined,
      exitTimestamp,
      exitReason,
      pnl,
      pnlR: pnlR ? Math.round(pnlR * 100) / 100 : undefined,
      pnlPercent: pnlPercent ? Math.round(pnlPercent * 10000) / 100 : undefined,
      holdingBars,
    });
  }

  return signals;
}
