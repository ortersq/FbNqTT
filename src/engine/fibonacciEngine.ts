import { Candle, CandleFeatures, FibLevels, Signal, StrategyConfig, ZigZagWave } from '../types/trading';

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
  if (direction === 1) {
    // Bullish impulse from startPrice (low) to endPrice (high)
    // Retracement is measured downward from endPrice
    return {
      level0: endPrice,
      level236: Math.round((endPrice - 0.236 * range) * 100) / 100,
      level382: Math.round((endPrice - 0.382 * range) * 100) / 100,
      level500: Math.round((endPrice - 0.500 * range) * 100) / 100,
      level618: Math.round((endPrice - 0.618 * range) * 100) / 100,
      level786: Math.round((endPrice - 0.786 * range) * 100) / 100,
      level886: Math.round((endPrice - 0.886 * range) * 100) / 100,
      level1000: startPrice,
      ext1272: Math.round((endPrice + 0.272 * range) * 100) / 100,
      ext1618: Math.round((endPrice + 0.618 * range) * 100) / 100,
    };
  } else {
    // Bearish impulse from startPrice (high) to endPrice (low)
    // Retracement is measured upward from endPrice
    return {
      level0: endPrice,
      level236: Math.round((endPrice + 0.236 * range) * 100) / 100,
      level382: Math.round((endPrice + 0.382 * range) * 100) / 100,
      level500: Math.round((endPrice + 0.500 * range) * 100) / 100,
      level618: Math.round((endPrice + 0.618 * range) * 100) / 100,
      level786: Math.round((endPrice + 0.786 * range) * 100) / 100,
      level886: Math.round((endPrice + 0.886 * range) * 100) / 100,
      level1000: startPrice,
      ext1272: Math.round((endPrice - 0.272 * range) * 100) / 100,
      ext1618: Math.round((endPrice - 0.618 * range) * 100) / 100,
    };
  }
}

export function extractFeatures(
  candles: Candle[],
  config: StrategyConfig = {
    microRevAtr: 1.5,
    microMinWaveAtr: 3.0,
    mesoRevAtr: 3.2,
    mesoMinWaveAtr: 6.0,
    fibMin: 0.35,
    fibMax: 0.78,
    slFibLevel: 0.886,
    tpFibExt: 0.0,
    minRrr: 1.5,
    minSlPct: 0.002,
    maxHoldBars: 72,
    makerFee: 0.0002,
    takerFee: 0.0005,
    slippage: 0.0001,
    riskPerTrade: 0.01,
    maxLeverage: 5.0,
    useMakerEntry: true,
    initialCapital: 10000,
  }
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
  const closes = candles.map(c => c.close);
  const volumes = candles.map(c => c.volume);

  const atr = calculateAtr(candles, 14);
  const ema50 = calculateEma(closes, 50);
  const ema200 = calculateEma(closes, 200);
  const ema600 = calculateEma(closes, 600);
  const rsi = calculateRsi(closes, 14);
  const adx = calculateAdx(candles, atr, 14);

  const microZz = calculateCausalZigZag(candles, atr, config.microRevAtr, config.microMinWaveAtr);
  const mesoZz = calculateCausalZigZag(candles, atr, config.mesoRevAtr, config.mesoMinWaveAtr);

  // Rolling 20 volume average
  const volAvg20 = new Array(n).fill(1);
  let volSum = 0;
  for (let i = 0; i < n; i++) {
    volSum += volumes[i];
    if (i >= 20) volSum -= volumes[i - 20];
    volAvg20[i] = volSum / Math.min(i + 1, 20);
  }

  const keyFibLevels = [0.382, 0.500, 0.618, 0.786];
  const features: CandleFeatures[] = [];

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const curAtr = atr[i] + 1e-12;
    const cLen = Math.max(c.high - c.low, 1e-12);
    const body = (c.close - c.open) / cLen;
    const upperWick = (c.high - Math.max(c.open, c.close)) / cLen;
    const lowerWick = (Math.min(c.open, c.close) - c.low) / cLen;
    const prevBody = i > 0 ? (candles[i - 1].close - candles[i - 1].open) / Math.max(candles[i - 1].high - candles[i - 1].low, 1e-12) : 0;

    const fibR = microZz.fibRatios[i];
    let minFibDist = 1.0;
    if (!isNaN(fibR)) {
      minFibDist = Math.min(...keyFibLevels.map(lvl => Math.abs(fibR - lvl)));
    }

    const date = new Date(c.timestamp);
    const hour = date.getUTCHours();
    const day = date.getUTCDay();

    // RRR estimate based on fib position
    let estRrr = 1.5;
    if (!isNaN(fibR) && fibR < 0.886) {
      const riskRatio = config.slFibLevel - fibR;
      const rewardRatio = fibR - config.tpFibExt;
      if (riskRatio > 0 && rewardRatio > 0) {
        estRrr = rewardRatio / riskRatio;
      }
    }

    features.push({
      fibRatio: isNaN(fibR) ? 0.5 : fibR,
      minFibDist,
      waveHeightAtr: isNaN(microZz.waveHeightsAtr[i]) ? 0 : microZz.waveHeightsAtr[i],
      waveDir: microZz.waveDirs[i],
      mesoFibRatio: isNaN(mesoZz.fibRatios[i]) ? 0.5 : mesoZz.fibRatios[i],
      fibAligned: microZz.waveDirs[i] === mesoZz.waveDirs[i] && microZz.waveDirs[i] !== 0 ? 1 : 0,
      bodyRatio: body,
      upperWick,
      lowerWick,
      candleSizeAtr: (c.high - c.low) / curAtr,
      prevBodyRatio: prevBody,
      volRatio: c.volume / (volAvg20[i] + 1e-12),
      takerBuyRatio: c.takerBuyRatio ?? 0.5,
      atrPct: curAtr / c.close,
      ema50Dist: (c.close - ema50[i]) / curAtr,
      ema200Dist: (c.close - ema200[i]) / curAtr,
      ema600Dist: (c.close - ema600[i]) / curAtr,
      rsi: rsi[i],
      adx: adx[i],
      hourSin: Math.sin((2 * Math.PI * hour) / 24),
      hourCos: Math.cos((2 * Math.PI * hour) / 24),
      isWeekend: day === 0 || day === 6 ? 1 : 0,
      rrr: estRrr,
    });
  }

  return {
    features,
    atr,
    microZz,
    mesoZz,
    ema50,
    ema200,
    ema600,
    rsi,
    adx,
  };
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

  for (let i = 20; i < endIdx; i++) {
    const feat = features[i];
    const wDir = microZz.waveDirs[i];
    if (wDir === 0) continue;

    const inFib = feat.fibRatio >= config.fibMin && feat.fibRatio <= config.fibMax;
    if (!inFib) continue;

    // Candlestick pattern filters
    const bullCandle =
      feat.lowerWick > 0.38 ||
      feat.bodyRatio > 0.45 ||
      (feat.bodyRatio > 0.25 && feat.prevBodyRatio < -0.25);

    const bearCandle =
      feat.upperWick > 0.38 ||
      feat.bodyRatio < -0.45 ||
      (feat.bodyRatio < -0.25 && feat.prevBodyRatio > 0.25);

    let signalDir: 1 | -1 | 0 = 0;
    if (wDir === 1 && bullCandle && feat.ema200Dist > -1.0 && feat.adx > 12) {
      signalDir = 1;
    } else if (wDir === -1 && bearCandle && feat.ema200Dist < 1.0 && feat.adx > 12) {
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

    if (signalDir === 1) {
      sl = we - config.slFibLevel * waveRange - 0.15 * atr[i];
      tp = we + config.tpFibExt * waveRange;
      risk = refEntry - sl;
      reward = tp - refEntry;
    } else {
      sl = we + config.slFibLevel * waveRange + 0.15 * atr[i];
      tp = we - config.tpFibExt * waveRange;
      risk = sl - refEntry;
      reward = refEntry - tp;
    }

    if (risk <= 0 || reward <= 0) continue;
    if (risk / refEntry < config.minSlPct) continue; // Minimum stop loss distance
    const rrr = reward / risk;
    if (rrr < config.minRrr) continue; // Must satisfy minimum structural RRR

    const slPrice = Math.round(sl * 100) / 100;
    const tpPrice = Math.round(tp * 100) / 100;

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
      entryPrice: Math.round(refEntry * 100) / 100,
      slPrice,
      tpPrice,
      rrr: Math.round(rrr * 100) / 100,
      fibRatio: Math.round(feat.fibRatio * 1000) / 1000,
      mlProbability: 0.5,
      threshold: 0.42,
      mlApproved: true,
      waveStart: Math.round(ws * 100) / 100,
      waveEnd: Math.round(we * 100) / 100,
      exitPrice: exitPrice ? Math.round(exitPrice * 100) / 100 : undefined,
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
