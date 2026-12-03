import {
  AdaptiveActiveParams,
  AdaptiveParamsSnapshot,
  BacktestSummary,
  Candle,
  CandleFeatures,
  MarketRegime,
  Signal,
  StrategyConfig,
  WalkForwardSlice,
} from '../types/trading';
import {
  adaptConfigForRegime,
  extractFeaturesWithBase,
  generateCandidateSignals,
  getRegimeLabel,
  prepareBaseIndicators,
} from './fibonacciEngine';

export const FEATURE_NAMES = [
  'fibRatio',
  'minFibDist',
  'waveHeightAtr',
  'fibAligned',
  'mesoWaveDir',
  'bodyRatio',
  'upperWick',
  'lowerWick',
  'volRatio',
  'takerBuyRatio',
  'ema50Dist',
  'ema200Dist',
  'ema600Dist',
  'ema50Gt200',
  'ema50SlopeAtr',
  'rsi',
  'adx',
  'hourSin',
  'hourCos',
  'isWeekend',
  'rrr',
  'htfTrendDir',
  'squeezeOn',
  'sweepScore',
  'engineId',
];

export function featureVectorFromCandle(feat: CandleFeatures): number[] {
  const ema50Gt200 = feat.ema50Gt200 ?? (feat.ema50Dist < feat.ema200Dist ? 1 : 0);
  return [
    feat.fibRatio,
    feat.minFibDist,
    feat.waveHeightAtr,
    feat.fibAligned,
    feat.mesoWaveDir ?? 0,
    feat.bodyRatio,
    feat.upperWick,
    feat.lowerWick,
    feat.volRatio,
    feat.takerBuyRatio,
    feat.ema50Dist,
    feat.ema200Dist,
    feat.ema600Dist,
    ema50Gt200,
    feat.ema50SlopeAtr ?? 0,
    feat.rsi / 100, // normalized
    feat.adx / 100,
    feat.hourSin,
    feat.hourCos,
    feat.isWeekend,
    feat.rrr,
    feat.htfTrendDir ?? 0,
    feat.squeezeOn ?? 0,
    feat.sweepDir ?? 0,
    (feat.engineId ?? 1) / 3,
  ];
}

/**
 * Regularized Logistic Gradient Classifier with adaptive momentum and L2 penalty.
 * Fast, deterministic, and ideal for financial time-series probability calibration.
 */
export class FinancialGradientClassifier {
  private weights: number[] = [];
  private bias = 0;
  private means: number[] = [];
  private stds: number[] = [];
  private nFeatures = 0;

  fit(X: number[][], y: number[], epochs = 120, lr = 0.04, l2 = 0.02): void {
    if (X.length === 0 || X[0].length === 0) return;

    this.nFeatures = X[0].length;
    const n = X.length;

    // Feature standardization
    this.means = new Array(this.nFeatures).fill(0);
    this.stds = new Array(this.nFeatures).fill(1);

    for (let j = 0; j < this.nFeatures; j++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += X[i][j];
      this.means[j] = sum / n;

      let varSum = 0;
      for (let i = 0; i < n; i++) {
        const diff = X[i][j] - this.means[j];
        varSum += diff * diff;
      }
      this.stds[j] = Math.sqrt(varSum / n) || 1;
    }

    // Initialize weights
    this.weights = new Array(this.nFeatures).fill(0);
    this.bias = 0;

    // Unweighted regularized gradient descent to preserve true posterior probability calibration (aligned with LightGBM)
    for (let epoch = 0; epoch < epochs; epoch++) {
      const gradW = new Array(this.nFeatures).fill(0);
      let gradB = 0;

      for (let i = 0; i < n; i++) {
        // Standardize row
        let z = this.bias;
        for (let j = 0; j < this.nFeatures; j++) {
          const normX = (X[i][j] - this.means[j]) / this.stds[j];
          z += this.weights[j] * normX;
        }

        const p = 1 / (1 + Math.exp(-Math.max(-15, Math.min(15, z))));
        const err = p - y[i];

        gradB += err;
        for (let j = 0; j < this.nFeatures; j++) {
          const normX = (X[i][j] - this.means[j]) / this.stds[j];
          gradW[j] += err * normX;
        }
      }

      // Weight update with L2 regularization
      this.bias -= (lr * gradB) / n;
      for (let j = 0; j < this.nFeatures; j++) {
        const reg = l2 * this.weights[j];
        this.weights[j] -= lr * (gradW[j] / n + reg);
      }
    }
  }

  predictProba(X: number[][]): number[] {
    const results: number[] = [];
    for (let i = 0; i < X.length; i++) {
      let z = this.bias;
      for (let j = 0; j < this.nFeatures; j++) {
        const normX = (X[i][j] - this.means[j]) / this.stds[j];
        z += this.weights[j] * normX;
      }
      const p = 1 / (1 + Math.exp(-Math.max(-15, Math.min(15, z))));
      results.push(p);
    }
    return results;
  }

  getFeatureImportances(): { name: string; weight: number }[] {
    const importances = FEATURE_NAMES.map((name, idx) => ({
      name,
      weight: Math.abs(this.weights[idx] || 0),
    }));

    const maxWeight = Math.max(...importances.map(item => item.weight), 1e-4);
    return importances
      .map(item => ({
        name: item.name,
        weight: Math.round((item.weight / maxWeight) * 100),
      }))
      .sort((a, b) => b.weight - a.weight);
  }
}

export function adaptThresholdForRegime(
  baseThreshold: number,
  regime: MarketRegime = 'BALANCED',
  valExpectancyR = 0
): number {
  let th = baseThreshold;
  if (valExpectancyR <= 0) {
    th += 0.02;
  }

  if (regime === 'HIGH_VOL_CHOP') {
    th += 0.03;
  } else if (regime === 'TREND_EXPANSION') {
    th -= valExpectancyR > 0 ? 0.02 : 0.0;
  } else if (regime === 'QUIET_RANGE') {
    th -= valExpectancyR > 0 ? 0.01 : 0.0;
  }

  return Math.round(Math.min(0.60, Math.max(0.36, th)) * 100) / 100;
}

export function evaluateMlSignalApproval(
  mlProb: number,
  rrr: number | null | undefined,
  effectiveThreshold: number,
  regime: MarketRegime = 'BALANCED'
): { approved: boolean; evR: number } {
  const effRrr = typeof rrr === 'number' && Number.isFinite(rrr) && rrr > 0 ? rrr : 1.0;
  const evR = mlProb * effRrr - (1 - mlProb) - 0.12;
  const stdPass = mlProb >= effectiveThreshold && effRrr >= 1.65 && evR >= 0.14;
  const evOverride =
    regime !== 'HIGH_VOL_CHOP' &&
    effRrr >= 2.10 &&
    mlProb >= Math.max(0.38, effectiveThreshold - 0.04) &&
    evR >= 0.24;
  return {
    approved: stdPass || evOverride,
    evR: Math.round(evR * 1000) / 1000,
  };
}

export function selectOptimalThreshold(
  probs: number[],
  labels: number[],
  rrrs: number[],
  netRs?: number[]
): { bestThreshold: number; bestExpectancy: number } {
  if (probs.length === 0) {
    return { bestThreshold: 0.50, bestExpectancy: 0 };
  }

  const candidateThresholds = [0.36, 0.38, 0.40, 0.42, 0.45, 0.48, 0.50, 0.52, 0.55, 0.58, 0.60];
  const minSelected = Math.min(probs.length, Math.max(3, Math.floor(probs.length * 0.10)));

  let bestPosThreshold: number | null = null;
  let bestPosScore = -1e9;
  let bestPosExpectancy = 0;

  let fallbackStrictTh = 0.52;
  let fallbackStrictScore = -1e9;
  let fallbackStrictExp = 0;

  for (const th of candidateThresholds) {
    let winCount = 0;
    let totalSelected = 0;
    let rrrSum = 0;
    let netRSum = 0;

    for (let i = 0; i < probs.length; i++) {
      if (probs[i] >= th) {
        totalSelected++;
        rrrSum += rrrs[i];
        if (labels[i] === 1) winCount++;
        if (netRs && Number.isFinite(netRs[i])) netRSum += netRs[i];
      }
    }

    if (totalSelected < minSelected) continue;

    const winRate = winCount / totalSelected;
    const avgRrr = rrrSum / totalSelected;
    const expR = netRs
      ? netRSum / totalSelected
      : winRate * avgRrr - (1 - winRate) * 1.0 - 0.12;

    if (expR > 0) {
      const score = expR * Math.sqrt(Math.min(totalSelected, 60));
      if (score > bestPosScore) {
        bestPosScore = score;
        bestPosExpectancy = expR;
        bestPosThreshold = th;
      }
    } else {
      const strictScore = expR + 0.08 * th;
      if (strictScore > fallbackStrictScore) {
        fallbackStrictScore = strictScore;
        fallbackStrictExp = expR;
        fallbackStrictTh = th;
      }
    }
  }

  if (bestPosThreshold !== null) {
    return { bestThreshold: bestPosThreshold, bestExpectancy: bestPosExpectancy };
  }
  if (fallbackStrictScore > -1e8) {
    return { bestThreshold: Math.min(0.58, Math.max(0.50, fallbackStrictTh)), bestExpectancy: fallbackStrictExp };
  }
  return { bestThreshold: 0.50, bestExpectancy: 0 };
}

export function runWalkForwardEvolution(
  candles: { timestamp: number }[],
  features: CandleFeatures[],
  signals: Signal[],
  config: StrategyConfig,
  trainWindowBars = 1200,
  stepWindowBars = 350,
  embargoBars = 72
): {
  evolvedSignals: Signal[];
  slices: WalkForwardSlice[];
  finalModel: FinancialGradientClassifier;
  currentThreshold: number;
  baseThreshold: number;
  valExpectancyR: number;
} {
  const n = features.length;
  const signalMap = new Map<number, Signal>();
  signals.forEach(s => signalMap.set(s.idx, s));

  const evolvedSignals: Signal[] = signals.map(s => ({
    ...s,
    mlProbability: 0.46,
    threshold: 0.46,
    mlApproved: false,
  }));

  const slices: WalkForwardSlice[] = [];
  let latestModel = new FinancialGradientClassifier();
  let latestThreshold = 0.46;
  let latestValExp = 0;

  // Walk-forward rolling windows
  for (let startTest = trainWindowBars; startTest < n; startTest += stepWindowBars) {
    const endTest = Math.min(startTest + stepWindowBars, n);
    const trainEnd = Math.max(0, startTest - embargoBars);
    const trainStart = Math.max(0, trainEnd - trainWindowBars);

    // Collect training signals
    const trainSignals = signals.filter(
      s => s.idx >= trainStart && s.idx < trainEnd && s.exitReason !== undefined
    );

    if (trainSignals.length < 2) continue;

    const computeSignalNetR = (s: Signal): number => {
      const slPctReal = Math.max(1e-4, Math.abs(s.entryPrice - s.slPrice) / Math.max(1e-6, s.entryPrice));
      const entryFee = config.useMakerEntry ? config.makerFee : config.takerFee;
      const exitFee = s.exitReason === 'TP' ? config.makerFee : config.takerFee;
      const feeR = (entryFee + exitFee) / slPctReal;
      const rawR = s.pnlR ?? (s.exitReason === 'TP' ? s.rrr : -1);
      return rawR - feeR;
    };

    const X_train = trainSignals.map(s => featureVectorFromCandle(features[s.idx]));
    const netR_train = trainSignals.map(computeSignalNetR);
    const y_train = trainSignals.map((s, idx) =>
      s.exitReason === 'TP' || netR_train[idx] >= 0.25 ? 1 : 0
    );
    const rrr_train = trainSignals.map(s => s.rrr);

    // Time-series split for internal validation threshold selection
    const valSplit = Math.max(1, Math.floor(trainSignals.length * 0.7));
    const X_subTr = X_train.slice(0, valSplit);
    const y_subTr = y_train.slice(0, valSplit);
    const X_subVal = X_train.slice(valSplit);
    const y_subVal = y_train.slice(valSplit);
    const rrr_subVal = rrr_train.slice(valSplit);
    const netR_subVal = netR_train.slice(valSplit);

    let chosenTh = 0.50;
    let valExp = 0;

    if (X_subVal.length >= 1 && y_subTr.length >= 1) {
      const valModel = new FinancialGradientClassifier();
      valModel.fit(X_subTr, y_subTr);
      const valProbs = valModel.predictProba(X_subVal);
      const opt = selectOptimalThreshold(valProbs, y_subVal, rrr_subVal, netR_subVal);
      chosenTh = opt.bestThreshold;
      valExp = opt.bestExpectancy;
    }

    // Retrain on full train window
    const sliceModel = new FinancialGradientClassifier();
    sliceModel.fit(X_train, y_train);
    latestModel = sliceModel;
    latestThreshold = chosenTh;
    latestValExp = valExp;

    // Evaluate on out-of-sample test window
    const testSignals = evolvedSignals.filter(s => s.idx >= startTest && s.idx < endTest);

    let oosWins = 0;
    let oosTotal = 0;
    let oosGrossWin = 0;
    let oosGrossLoss = 0;
    let oosReturn = 0;

    if (testSignals.length > 0) {
      const X_test = testSignals.map(s => featureVectorFromCandle(features[s.idx]));
      const probs = sliceModel.predictProba(X_test);

      testSignals.forEach((sig, idx) => {
        const barRegime = features[sig.idx]?.regime ?? 'BALANCED';
        const effectiveSliceTh = config.adaptiveEnabled
          ? adaptThresholdForRegime(chosenTh, barRegime, valExp)
          : chosenTh;
        sig.mlProbability = Math.round(probs[idx] * 1000) / 1000;
        sig.threshold = effectiveSliceTh;
        sig.mlApproved = evaluateMlSignalApproval(
          probs[idx],
          sig.rrr,
          effectiveSliceTh,
          barRegime
        ).approved;

        if (sig.mlApproved && sig.exitReason) {
          oosTotal++;
          const isWinOutcome =
            sig.exitReason === 'TP' || (sig.exitReason === 'TRAIL' && (sig.pnlR ?? 0) > 0);
          if (isWinOutcome) {
            oosWins++;
            const rVal = Math.max(0.05, sig.pnlR ?? sig.rrr ?? 1.5);
            oosGrossWin += rVal;
            oosReturn += rVal;
          } else {
            const lossR = sig.pnlR !== undefined ? Math.abs(Math.min(0, sig.pnlR)) : 1.0;
            oosGrossLoss += lossR;
            oosReturn -= lossR;
          }
        }
      });
    }

    const oosWinRate = oosTotal > 0 ? oosWins / oosTotal : 0;
    const oosProfitFactor = oosGrossLoss > 0 ? oosGrossWin / oosGrossLoss : oosGrossWin > 0 ? 3.0 : 1.0;

    const trainStartTs = candles[trainStart]?.timestamp || Date.now();
    const trainEndTs = candles[trainEnd - 1]?.timestamp || Date.now();
    const testStartTs = candles[startTest]?.timestamp || Date.now();
    const testEndTs = candles[endTest - 1]?.timestamp || Date.now();

    slices.push({
      sliceIndex: slices.length + 1,
      trainRange: [
        new Date(trainStartTs).toLocaleDateString([], { month: '2-digit', day: '2-digit' }),
        new Date(trainEndTs).toLocaleDateString([], { month: '2-digit', day: '2-digit' }),
      ],
      testRange: [
        new Date(testStartTs).toLocaleDateString([], { month: '2-digit', day: '2-digit' }),
        new Date(testEndTs).toLocaleDateString([], { month: '2-digit', day: '2-digit' }),
      ],
      trainSamples: trainSignals.length,
      testSamples: oosTotal,
      optimalThreshold: chosenTh,
      valExpectancyR: Math.round(valExp * 100) / 100,
      outOfSampleWinRate: Math.round(oosWinRate * 1000) / 10,
      outOfSampleProfitFactor: Math.round(oosProfitFactor * 100) / 100,
      outOfSampleReturn: Math.round(oosReturn * 100) / 100,
      topFeatures: sliceModel.getFeatureImportances().slice(0, 5),
    });
  }

  // Also predict the recent unclosed / live bars using latest model + regime threshold
  const latestRegime = n > 0 ? (features[n - 1]?.regime ?? 'BALANCED') : 'BALANCED';
  const liveThreshold = config.adaptiveEnabled
    ? adaptThresholdForRegime(latestThreshold, latestRegime, latestValExp)
    : latestThreshold;

  const liveSignals = evolvedSignals.filter(s => s.idx >= n - stepWindowBars);
  if (liveSignals.length > 0) {
    const X_live = liveSignals.map(s => featureVectorFromCandle(features[s.idx]));
    const liveProbs = latestModel.predictProba(X_live);
    liveSignals.forEach((s, idx) => {
      const sigRegime = features[s.idx]?.regime ?? latestRegime;
      const sigTh = config.adaptiveEnabled
        ? adaptThresholdForRegime(latestThreshold, sigRegime, latestValExp)
        : latestThreshold;
      s.mlProbability = Math.round(liveProbs[idx] * 1000) / 1000;
      s.threshold = sigTh;
      s.mlApproved = evaluateMlSignalApproval(liveProbs[idx], s.rrr, sigTh, sigRegime).approved;
    });
  }

  return {
    evolvedSignals,
    slices,
    finalModel: latestModel,
    currentThreshold: liveThreshold,
    baseThreshold: latestThreshold,
    valExpectancyR: Math.round(latestValExp * 100) / 100,
  };
}

export function simulatePortfolio(
  signals: Signal[],
  config: StrategyConfig,
  filterWithMl: boolean,
  name: string
): BacktestSummary {
  let equity = config.initialCapital;
  const equityCurve: { timestamp: number; equity: number }[] = [];
  const executedTrades: Signal[] = [];

  let tpCount = 0;
  let slCount = 0;
  let timeoutCount = 0;
  let totalFeesPaid = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let totalR = 0;
  let maxEquity = equity;
  let maxDrawdownPct = 0;

  // Single active position tracking
  let inPositionUntil = 0;

  const validSignals = signals
    .filter(s => (filterWithMl ? s.mlApproved : true) && s.exitPrice !== undefined)
    .sort((a, b) => a.timestamp - b.timestamp);

  for (const sig of validSignals) {
    // Prevent overlapping trades
    if (sig.timestamp < inPositionUntil) continue;

    const rawEntryPrice = sig.entryPrice;
    const entryPrice = config.useMakerEntry
      ? rawEntryPrice
      : sig.direction === 1
        ? rawEntryPrice * (1 + config.slippage)
        : rawEntryPrice * (1 - config.slippage);
    const exitPrice = sig.exitPrice!;
    const riskDist = Math.abs(entryPrice - sig.slPrice);
    if (riskDist <= 0) continue;

    // Position sizing: Risk 1% of current equity, bounded by 5x leverage
    const riskUsdt = equity * config.riskPerTrade;
    const rawQty = riskUsdt / riskDist;
    const maxQty = (equity * config.maxLeverage) / entryPrice;
    const qty = Math.floor(Math.min(rawQty, maxQty) * 1000) / 1000;

    if (qty * entryPrice < 5.0) continue; // Minimum notional filter

    // Fees
    const entryFee = entryPrice * qty * (config.useMakerEntry ? config.makerFee : config.takerFee);
    const exitFeeRate = sig.exitReason === 'TP' ? config.makerFee : config.takerFee;
    const exitFee = exitPrice * qty * exitFeeRate;
    const tradeFee = entryFee + exitFee;
    totalFeesPaid += tradeFee;

    const rawPnl = sig.direction * (exitPrice - entryPrice) * qty;
    const netPnl = rawPnl - tradeFee;

    equity += netPnl;
    if (equity > maxEquity) maxEquity = equity;
    const curDd = (maxEquity - equity) / maxEquity;
    if (curDd > maxDrawdownPct) maxDrawdownPct = curDd;

    const pnlR = (netPnl) / (riskUsdt || 1);
    totalR += pnlR;

    if (netPnl > 0) {
      grossWin += netPnl;
    } else {
      grossLoss += Math.abs(netPnl);
    }

    if (sig.exitReason === 'TP' || (sig.exitReason === 'TRAIL' && netPnl > 0)) tpCount++;
    else if (sig.exitReason === 'SL' || (sig.exitReason === 'TRAIL' && netPnl <= 0)) slCount++;
    else timeoutCount++;

    const enrichedTrade: Signal = {
      ...sig,
      pnl: Math.round(netPnl * 100) / 100,
      pnlR: Math.round(pnlR * 100) / 100,
      pnlPercent: Math.round(((netPnl) / (entryPrice * qty)) * 10000) / 100,
    };
    executedTrades.push(enrichedTrade);

    equityCurve.push({
      timestamp: sig.exitTimestamp || sig.timestamp,
      equity: Math.round(equity * 100) / 100,
    });

    inPositionUntil = sig.exitTimestamp || sig.timestamp + (sig.holdingBars || 1) * 5 * 60 * 1000;
  }

  const netReturnPct = ((equity - config.initialCapital) / config.initialCapital) * 100;
  const totalTrades = executedTrades.length;
  const winRatePct = totalTrades > 0 ? (tpCount / totalTrades) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 5.0 : 1.0;
  const avgR = totalTrades > 0 ? totalR / totalTrades : 0;

  // Approximate annualized Sharpe ratio
  const returns = executedTrades.map(t => (t.pnl ?? 0) / config.initialCapital);
  const meanRet = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
  const varSum = returns.reduce((acc, r) => acc + Math.pow(r - meanRet, 2), 0);
  const stdRet = returns.length > 1 ? Math.sqrt(varSum / (returns.length - 1)) : 0.01;
  const annualizedSharpe = stdRet > 0 ? (meanRet / stdRet) * Math.sqrt(365 * 288 / (returns.length || 1)) : 0;

  return {
    name,
    initialCapital: config.initialCapital,
    finalEquity: Math.round(equity * 100) / 100,
    netReturnPct: Math.round(netReturnPct * 100) / 100,
    maxDrawdownPct: Math.round(maxDrawdownPct * 10000) / 100,
    annualizedSharpe: Math.round(Math.min(10, Math.max(-5, annualizedSharpe)) * 100) / 100,
    totalTrades,
    winRatePct: Math.round(winRatePct * 10) / 10,
    profitFactor: Math.round(profitFactor * 100) / 100,
    avgR: Math.round(avgR * 100) / 100,
    totalFeesPaid: Math.round(totalFeesPaid * 100) / 100,
    tpCount,
    slCount,
    timeoutCount,
    equityCurve,
    trades: executedTrades,
  };
}

function pickActiveParams(cfg: StrategyConfig): AdaptiveActiveParams {
  return {
    microRevAtr: cfg.microRevAtr,
    microMinWaveAtr: cfg.microMinWaveAtr,
    fibMin: cfg.fibMin,
    fibMax: cfg.fibMax,
    slFibLevel: cfg.slFibLevel,
    slAtrBuffer: cfg.slAtrBuffer,
    tpFibExt: cfg.tpFibExt,
    minRrr: cfg.minRrr,
    minSlPct: cfg.minSlPct,
  };
}

/**
 * 双层参数自适应寻优 (Layer 2 Walk-Forward + Layer 1 实时市场状态微调):
 * 1) 基于样本尾段（样本外验证窗口）评估多种 ZigZag 灵敏度与斐波那契止盈/盈亏比组合的扣费净期望；
 * 2) 结合最新一根 K 线所处的因果市场状态 (单边趋势 / 窄幅低波 / 高波防扫损 / 均衡震荡) 输出最终生效参数。
 */
export function optimizeSignalParameters(
  candles: Candle[],
  baseConfig: StrategyConfig
): {
  optimizedConfig: StrategyConfig;
  snapshot: AdaptiveParamsSnapshot;
} {
  if (candles.length < 60) {
    const emptySnapshot: AdaptiveParamsSnapshot = {
      enabled: baseConfig.adaptiveEnabled,
      regime: 'BALANCED',
      regimeLabel: getRegimeLabel('BALANCED'),
      atrRatio: 1.0,
      effRatio: 0.25,
      candidatesEvaluated: 0,
      baseConfig: pickActiveParams(baseConfig),
      activeConfig: pickActiveParams(baseConfig),
      validationStats: {
        valTrades: 0,
        valTradesPerDay: 0,
        valWinRate: 0,
        valPf: 1.0,
        valNetR: 0,
      },
    };
    return { optimizedConfig: baseConfig, snapshot: emptySnapshot };
  }

  const baseInd = prepareBaseIndicators(candles, baseConfig.mesoRevAtr, baseConfig.mesoMinWaveAtr);
  const lastIdx = candles.length - 1;
  const latestRegime = baseInd.regimes[lastIdx] ?? 'BALANCED';
  const latestAtrRatio = Math.round((baseInd.atrRatio[lastIdx] ?? 1) * 100) / 100;
  const latestEffRatio = Math.round((baseInd.effRatio[lastIdx] ?? 0.25) * 100) / 100;

  if (!baseConfig.adaptiveEnabled || candles.length < 300) {
    const activeCfg = baseConfig.adaptiveEnabled
      ? adaptConfigForRegime(baseConfig, latestRegime)
      : baseConfig;
    return {
      optimizedConfig: baseConfig,
      snapshot: {
        enabled: baseConfig.adaptiveEnabled,
        regime: latestRegime,
        regimeLabel: getRegimeLabel(latestRegime),
        atrRatio: latestAtrRatio,
        effRatio: latestEffRatio,
        candidatesEvaluated: 0,
        baseConfig: pickActiveParams(baseConfig),
        activeConfig: pickActiveParams(activeCfg),
        validationStats: {
          valTrades: 0,
          valTradesPerDay: 0,
          valWinRate: 0,
          valPf: 1.0,
          valNetR: 0,
        },
      },
    };
  }

  const valStartIdx = Math.floor(candles.length * 0.58);
  const valDays = Math.max(0.5, (candles.length - valStartIdx) / 288);

  const zzProfiles: [number, number][] = [
    [1.4, 2.4],
    [1.5, 2.6],
    [1.6, 2.8],
    [1.7, 3.0],
    [1.8, 3.4],
  ];
  const exitProfiles: [number, number, number, number][] = [
    [0.420, 1.65, 0.48, 0.75],
    [0.500, 1.75, 0.48, 0.75],
    [0.500, 1.85, 0.50, 0.80],
    [0.618, 1.75, 0.48, 0.75],
    [0.618, 1.90, 0.50, 0.85],
    [0.750, 2.05, 0.50, 0.90],
  ];

  let bestBaseConfig: StrategyConfig = { ...baseConfig };
  let bestScore = -1e9;
  let bestStats = {
    valTrades: 0,
    valTradesPerDay: 0,
    valWinRate: 0,
    valPf: 1.0,
    valNetR: 0,
  };
  let evaluated = 0;

  for (const [revAtr, minWaveAtr] of zzProfiles) {
    const zzProbeCfg: StrategyConfig = {
      ...baseConfig,
      microRevAtr: revAtr,
      microMinWaveAtr: minWaveAtr,
    };
    const { features, atr, microZz } = extractFeaturesWithBase(candles, baseInd, zzProbeCfg);

    for (const [tpExt, minRrr, fibMin, slAtrBuffer] of exitProfiles) {
      evaluated++;
      const candCfg: StrategyConfig = {
        ...zzProbeCfg,
        tpFibExt: tpExt,
        minRrr,
        fibMin,
        slAtrBuffer,
      };
      const rawSignals = generateCandidateSignals(candles, features, atr, microZz, candCfg, false, baseInd);
      const valTrades = rawSignals.filter(
        s => s.idx >= valStartIdx && s.exitReason !== undefined
      );
      if (valTrades.length < 3) continue;

      let netR = 0;
      let grossWin = 0;
      let grossLoss = 0;
      let wins = 0;

      for (const t of valTrades) {
        const slPctReal = Math.max(1e-4, Math.abs(t.entryPrice - t.slPrice) / Math.max(1e-6, t.entryPrice));
        const entryFee = baseConfig.useMakerEntry ? baseConfig.makerFee : baseConfig.takerFee;
        const exitFee = t.exitReason === 'TP' ? baseConfig.makerFee : baseConfig.takerFee;
        const feeR = (entryFee + exitFee) / slPctReal;
        const rAfterCost = (t.pnlR ?? (t.exitReason === 'TP' ? t.rrr : -1.0)) - feeR;
        if (rAfterCost > 0) {
          wins++;
          grossWin += rAfterCost;
        } else {
          grossLoss += Math.abs(rAfterCost);
        }
        netR += rAfterCost;
      }

      const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 1.0;
      const winRate = (wins / valTrades.length) * 100;
      const tradesPerDay = valTrades.length / valDays;

      let cadencePenalty = 0;
      if (tradesPerDay < 0.25) cadencePenalty = (0.25 - tradesPerDay) * 2.5;
      else if (tradesPerDay > 8.0) cadencePenalty = (tradesPerDay - 8.0) * 1.2;

      const score = netR * Math.min(2.6, Math.max(0.4, pf)) - cadencePenalty;
      if (score > bestScore) {
        bestScore = score;
        bestBaseConfig = candCfg;
        bestStats = {
          valTrades: valTrades.length,
          valTradesPerDay: Math.round(tradesPerDay * 100) / 100,
          valWinRate: Math.round(winRate * 10) / 10,
          valPf: Math.round(pf * 100) / 100,
          valNetR: Math.round(netR * 100) / 100,
        };
      }
    }
  }

  const activeCfg = adaptConfigForRegime(bestBaseConfig, latestRegime);
  return {
    optimizedConfig: bestBaseConfig,
    snapshot: {
      enabled: true,
      regime: latestRegime,
      regimeLabel: getRegimeLabel(latestRegime),
      atrRatio: latestAtrRatio,
      effRatio: latestEffRatio,
      candidatesEvaluated: evaluated,
      baseConfig: pickActiveParams(bestBaseConfig),
      activeConfig: pickActiveParams(activeCfg),
      validationStats: bestStats,
    },
  };
}
