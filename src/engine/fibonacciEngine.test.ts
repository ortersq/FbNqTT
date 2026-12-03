import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRealisticXauData } from './sampleData';
import {
  adaptConfigForRegime,
  calculateAtr,
  calculateCausalHtfTrend,
  calculateDynamicOrderPlan,
  calculateEma,
  calculateCausalZigZag,
  classifyMarketRegime,
  computeFibLevels,
  extractFeatures,
  generateCandidateSignals,
  resample5mTo15m,
  resolveMaxConcurrentPositions,
} from './fibonacciEngine';
import {
  FEATURE_NAMES,
  featureVectorFromCandle,
  FinancialGradientClassifier,
  optimizeSignalParameters,
  selectOptimalThreshold,
  simulatePortfolio,
  runWalkForwardEvolution,
} from './mlEvolver';
import { DEFAULT_CONFIG } from '../types/trading';

test('calculateAtr computes non-negative smooth true range', () => {
  const sample = generateRealisticXauData(100);
  const atr = calculateAtr(sample, 14);
  assert.equal(atr.length, 100);
  assert.ok(atr[14] > 0, 'ATR at bar 14 must be positive');
  assert.ok(atr[99] > 0, 'ATR at bar 99 must be positive');
});

test('calculateEma tracks trends accurately', () => {
  const values = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
  const ema = calculateEma(values, 5);
  assert.equal(ema.length, values.length);
  assert.ok(ema[ema.length - 1] > ema[0], 'EMA of uptrend should increase');
});

test('computeFibLevels returns ordered retracements and extensions', () => {
  // Bullish wave from 2600 to 2700
  const bullFib = computeFibLevels(2600, 2700, 1);
  assert.equal(bullFib.level0, 2700);
  assert.equal(bullFib.level500, 2650);
  assert.equal(bullFib.level618, 2638.2);
  assert.equal(bullFib.level1000, 2600);
  assert.ok(bullFib.ext1272 > bullFib.level0, 'Extension 1.272 should exceed swing high');

  // Bearish wave from 2700 to 2600
  const bearFib = computeFibLevels(2700, 2600, -1);
  assert.equal(bearFib.level0, 2600);
  assert.equal(bearFib.level500, 2650);
  assert.equal(bearFib.level618, 2661.8);
  assert.equal(bearFib.level1000, 2700);
  assert.ok(bearFib.ext1272 < bearFib.level0, 'Extension 1.272 should be below swing low');
});

test('calculateCausalZigZag detects waves without lookahead', () => {
  const sample = generateRealisticXauData(300);
  const atr = calculateAtr(sample, 14);
  const zz = calculateCausalZigZag(sample, atr, 1.5, 3.0);
  assert.equal(zz.waveDirs.length, 300);

  // Check that wave heights are valid positive numbers when active
  for (let i = 0; i < 300; i++) {
    if (zz.waveDirs[i] !== 0) {
      assert.ok(!isNaN(zz.fibRatios[i]), `Fib ratio at bar ${i} should not be NaN`);
      assert.ok(zz.waveHeightsAtr[i] > 0, 'Wave height in ATR should be positive');
    }
  }
});

test('extractFeatures and generateCandidateSignals enforce structural RRR and anti-sweep SL buffer', () => {
  const sample = generateRealisticXauData(500);
  const fixedConfig = { ...DEFAULT_CONFIG, adaptiveEnabled: false };
  const { features, atr, microZz } = extractFeatures(sample, fixedConfig);
  assert.equal(features.length, 500);
  assert.equal(featureVectorFromCandle(features[50]).length, FEATURE_NAMES.length);

  const signals = generateCandidateSignals(sample, features, atr, microZz, fixedConfig);
  assert.ok(Array.isArray(signals));

  for (const sig of signals) {
    assert.ok(sig.rrr >= fixedConfig.minRrr, `Signal RRR ${sig.rrr} must be >= minRrr`);
    const slDistPct = Math.abs(sig.entryPrice - sig.slPrice) / sig.entryPrice;
    assert.ok(
      slDistPct >= fixedConfig.minSlPct - 0.0001,
      `SL distance ${slDistPct} must exceed minSlPct ${fixedConfig.minSlPct}`
    );
    if (sig.direction === 1) {
      assert.ok(sig.slPrice < sig.entryPrice, `Long SL ${sig.slPrice} must sit below entry ${sig.entryPrice}`);
      if (sig.strategyEngine === 'FIB_PULLBACK') {
        assert.ok(sig.slPrice < sig.waveStart, `Long anti-sweep SL ${sig.slPrice} must sit below wave origin ${sig.waveStart}`);
      }
    } else {
      assert.ok(sig.slPrice > sig.entryPrice, `Short SL ${sig.slPrice} must sit above entry ${sig.entryPrice}`);
      if (sig.strategyEngine === 'FIB_PULLBACK') {
        assert.ok(sig.slPrice > sig.waveStart, `Short anti-sweep SL ${sig.slPrice} must sit above wave origin ${sig.waveStart}`);
      }
    }
  }

  // Verify adaptive mode respects per-bar regime thresholds and fee safety floor
  const adaptFeatRes = extractFeatures(sample, DEFAULT_CONFIG);
  const adaptSignals = generateCandidateSignals(
    sample,
    adaptFeatRes.features,
    adaptFeatRes.atr,
    adaptFeatRes.microZz,
    DEFAULT_CONFIG
  );
  for (const sig of adaptSignals) {
    const barRegime = adaptFeatRes.features[sig.idx].regime ?? 'BALANCED';
    const expectedCfg = adaptConfigForRegime(DEFAULT_CONFIG, barRegime);
    assert.ok(
      sig.rrr >= expectedCfg.minRrr,
      `Adaptive signal RRR ${sig.rrr} must be >= regime minRrr ${expectedCfg.minRrr}`
    );
    const slDistPct = Math.abs(sig.entryPrice - sig.slPrice) / sig.entryPrice;
    assert.ok(slDistPct >= 0.0014, `Adaptive SL distance ${slDistPct} must honor updated fee breakeven floor`);
  }
});

test('FinancialGradientClassifier trains and predicts calibrated probabilities on 21-feature vectors', () => {
  const clf = new FinancialGradientClassifier();
  const X = [
    [0.618, 0.01, 4.0, 1, 1, 0.6, 0.1, 0.5, 1.5, 0.7, 0.3, 0.9, 1.2, 1, 0.12, 0.55, 0.28, 0.1, 0.9, 0, 2.2],
    [0.500, 0.02, 3.5, 1, 1, 0.5, 0.2, 0.4, 1.2, 0.6, 0.4, 0.8, 1.0, 1, 0.09, 0.52, 0.30, 0.2, 0.8, 0, 2.0],
    [0.900, 0.25, 1.2, 0, -1, -0.6, 0.4, 0.1, 0.4, 0.2, -0.5, -1.5, -1.8, 0, -0.10, 0.25, 0.10, 0.5, 0.5, 1, 1.0],
    [0.850, 0.20, 1.5, 0, -1, -0.5, 0.5, 0.1, 0.5, 0.3, -0.4, -1.2, -1.5, 0, -0.08, 0.30, 0.12, 0.6, 0.4, 1, 1.1],
  ];
  const y = [1, 1, 0, 0];

  clf.fit(X, y, 60, 0.05, 0.01);
  const probs = clf.predictProba(X);
  assert.equal(probs.length, 4);
  assert.ok(probs[0] > probs[2], 'High quality Fib pattern should have higher probability than degraded pattern');

  const importances = clf.getFeatureImportances();
  assert.equal(importances.length, FEATURE_NAMES.length);
  assert.ok(importances[0].weight >= importances[importances.length - 1].weight);
});

test('selectOptimalThreshold explores balanced threshold grid and returns reasonable threshold', () => {
  const probs = [0.36, 0.39, 0.42, 0.46, 0.51, 0.55, 0.58, 0.62];
  const labels = [0, 0, 1, 1, 1, 1, 1, 1];
  const rrrs = [1.2, 1.2, 1.4, 1.45, 1.5, 1.55, 1.6, 1.7];
  const { bestThreshold, bestExpectancy } = selectOptimalThreshold(probs, labels, rrrs);
  assert.ok(bestThreshold >= 0.34 && bestThreshold <= 0.60);
  assert.ok(bestExpectancy > 0);
});

test('runWalkForwardEvolution and simulatePortfolio produce valid backtest statistics', () => {
  const sample = generateRealisticXauData(600);
  const { features, atr, microZz } = extractFeatures(sample, DEFAULT_CONFIG);
  const signals = generateCandidateSignals(sample, features, atr, microZz, DEFAULT_CONFIG);

  const { evolvedSignals } = runWalkForwardEvolution(
    sample,
    features,
    signals,
    DEFAULT_CONFIG,
    200,
    80,
    30
  );

  const baselineResult = simulatePortfolio(signals, DEFAULT_CONFIG, false, 'Base Rules');
  const mlResult = simulatePortfolio(evolvedSignals, DEFAULT_CONFIG, true, 'Auto-Evolving ML');

  assert.ok(baselineResult.finalEquity > 0, 'Baseline equity must be positive');
  assert.ok(mlResult.finalEquity > 0, 'ML equity must be positive');
  assert.ok(Array.isArray(baselineResult.equityCurve));
  assert.ok(Array.isArray(mlResult.equityCurve));
});

test('classifyMarketRegime and adaptConfigForRegime dynamically scale SL buffers and thresholds safely', () => {
  assert.equal(classifyMarketRegime(1.55, 0.18, 0.5), 'HIGH_VOL_CHOP');
  assert.equal(classifyMarketRegime(1.10, 0.42, 1.5), 'TREND_EXPANSION');
  assert.equal(classifyMarketRegime(0.70, 0.22, 0.4), 'QUIET_RANGE');
  assert.equal(classifyMarketRegime(1.00, 0.25, 0.8), 'BALANCED');

  const chopCfg = adaptConfigForRegime(DEFAULT_CONFIG, 'HIGH_VOL_CHOP');
  assert.ok(chopCfg.microMinWaveAtr > DEFAULT_CONFIG.microMinWaveAtr, 'Chop widens wave threshold');
  assert.ok(chopCfg.minRrr > DEFAULT_CONFIG.minRrr, 'Chop tightens RRR filter');
  assert.ok(chopCfg.slFibLevel >= 1.08, 'Chop deepens Fib SL level against wicks');
  assert.ok(chopCfg.slAtrBuffer >= 0.75, 'Chop widens ATR anti-sweep SL buffer');

  const trendCfg = adaptConfigForRegime(DEFAULT_CONFIG, 'TREND_EXPANSION');
  assert.ok(trendCfg.tpFibExt >= 0.25, 'Trend expansion lets winners run past swing extreme');

  const quietCfg = adaptConfigForRegime(DEFAULT_CONFIG, 'QUIET_RANGE');
  assert.ok(quietCfg.microMinWaveAtr < DEFAULT_CONFIG.microMinWaveAtr, 'Quiet range lowers wave hurdle');
  assert.ok(quietCfg.slAtrBuffer >= 0.45, 'Quiet range retains baseline ATR SL buffer');
  assert.ok(quietCfg.minSlPct >= 0.0014, 'Quiet range honors updated fee breakeven floor');
});

test('optimizeSignalParameters evaluates candidates on tail validation and returns adaptive snapshot', () => {
  const sample = generateRealisticXauData(900);
  const { optimizedConfig, snapshot } = optimizeSignalParameters(sample, DEFAULT_CONFIG);

  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.candidatesEvaluated, 30);
  assert.ok(['BALANCED', 'QUIET_RANGE', 'TREND_EXPANSION', 'HIGH_VOL_CHOP'].includes(snapshot.regime));
  assert.ok(snapshot.regimeLabel.length > 0);
  assert.ok(optimizedConfig.minSlPct >= 0.0014);
  assert.ok(snapshot.activeConfig.minRrr >= 1.02);
  assert.ok((snapshot.activeConfig.slAtrBuffer ?? 0) >= 0.45);
});

test('resample5mTo15m and calculateCausalHtfTrend operate without future lookahead', () => {
  const baseTs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars = Array.from({ length: 18 }, (_, i) => ({
    timestamp: baseTs + i * 5 * 60 * 1000,
    open: 100 + i,
    high: 101 + i,
    low: 99 + i,
    close: 100.5 + i,
    volume: 10 + i,
    takerBuyRatio: 0.6,
  }));

  const resampled = resample5mTo15m(bars);
  assert.equal(resampled.length, 6);
  assert.equal(resampled[0].open, 100);
  assert.equal(resampled[0].high, 103);
  assert.equal(resampled[0].low, 99);
  assert.equal(resampled[0].close, 102.5);
  assert.equal(resampled[0].volume, 33);

  // Drop last 2 bars of final bucket -> incomplete 15m bucket should be excluded
  const partialResampled = resample5mTo15m(bars.slice(0, 16));
  assert.equal(partialResampled.length, 5);

  const htf = calculateCausalHtfTrend(bars);
  assert.equal(htf.length, 18);
  // First 4 15m buckets (bars 0..11) remain neutral until 4 closed 15m bars establish EMA bias
  assert.equal(htf[0], 0);
  assert.equal(htf[14], 1);
});

test('SQUEEZE_BREAKOUT and trailing breakeven/ATR lock profit on trend reversal', () => {
  const baseTs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const candles = [];
  // Build 120 bars: base oscillating near 114.2 -> tight low-vol squeeze box -> volume breakout (ema200Dist <= 2.60 ATR) -> +1.85R surge -> pullback into +0.45R trail lock
  for (let i = 0; i < 60; i++) {
    const p = 114.8 + i * 0.004 + Math.sin(i * 0.35) * 0.35;
    candles.push({
      timestamp: baseTs + i * 5 * 60 * 1000,
      open: p - 0.1,
      high: p + 0.45,
      low: p - 0.45,
      close: p + 0.1,
      volume: 100,
      takerBuyRatio: 0.56,
    });
  }
  // Tight 22-bar compression box around 115.0..115.3
  for (let i = 60; i < 82; i++) {
    const p = 115.0 + (i % 2 === 0 ? 0.12 : -0.08);
    candles.push({
      timestamp: baseTs + i * 5 * 60 * 1000,
      open: p,
      high: p + 0.12,
      low: p - 0.12,
      close: p + 0.02,
      volume: 85,
      takerBuyRatio: 0.52,
    });
  }
  // Bar 82: strong squeeze breakout above prior 20-bar high (within 2.60 ATR above EMA200)
  candles.push({
    timestamp: baseTs + 82 * 5 * 60 * 1000,
    open: 115.2,
    high: 116.1,
    low: 115.15,
    close: 115.95,
    volume: 260,
    takerBuyRatio: 0.72,
  });
  // Bar 83: entry open 116.00, rallies +1.85R (~118.45) without hitting +2.25R TP (~118.95), activating +1.75R trail lock
  candles.push({
    timestamp: baseTs + 83 * 5 * 60 * 1000,
    open: 116.0,
    high: 118.55,
    low: 115.9,
    close: 118.45,
    volume: 210,
    takerBuyRatio: 0.66,
  });
  // Bar 84..119: pulls back down through +0.45R trailing SL while staying above initial SL (~114.6)
  for (let i = 84; i < 120; i++) {
    const p = Math.max(115.5, 118.2 - (i - 83) * 0.45);
    candles.push({
      timestamp: baseTs + i * 5 * 60 * 1000,
      open: p + 0.1,
      high: p + 0.2,
      low: p - 0.35,
      close: p,
      volume: 110,
      takerBuyRatio: 0.45,
    });
  }

  const sqConfig = {
    ...DEFAULT_CONFIG,
    adaptiveEnabled: false,
    timeframeMode: '5m' as const,
    enableFibEngine: false,
    enableSqueezeEngine: true,
    enableSweepEngine: false,
    trailingStopEnabled: true,
    maxHoldBars: 25,
  };
  const { features, atr, microZz, base } = extractFeatures(candles, sqConfig);
  const sigs = generateCandidateSignals(candles, features, atr, microZz, sqConfig, false, base);
  const boSig = sigs.find(s => s.strategyEngine === 'SQUEEZE_BREAKOUT');
  assert.ok(boSig, 'Expected a SQUEEZE_BREAKOUT signal on volume breakout out of compression');
  assert.equal(boSig!.direction, 1);
  assert.equal(boSig!.beTriggered, true, 'Trailing stop should trigger breakeven/trail after +1.75R favorable move');
  assert.equal(boSig!.exitReason, 'TRAIL', 'Pullback after trail activation should exit as TRAIL');
  assert.ok((boSig!.pnlR ?? 0) > 0, `TRAIL exit should lock positive PnL, got ${boSig!.pnlR}`);
});

test('LIQUIDITY_SWEEP detects 24-bar false breakout sweep and reclaim', () => {
  const baseTs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const candles = [];
  for (let i = 0; i < 70; i++) {
    const p = 2000 + Math.sin(i * 0.25) * 4 + i * 0.3;
    candles.push({
      timestamp: baseTs + i * 5 * 60 * 1000,
      open: p - 0.5,
      high: p + 1.8,
      low: p - 1.8,
      close: p + 0.4,
      volume: 120,
      takerBuyRatio: 0.54,
    });
  }
  const priorLow24 = Math.min(...candles.slice(46, 70).map(c => c.low));
  // Bar 70: sweeps below 24-bar low and reclaims above with strong lower wick
  candles.push({
    timestamp: baseTs + 70 * 5 * 60 * 1000,
    open: priorLow24 + 1.2,
    high: priorLow24 + 3.2,
    low: priorLow24 - 4.5,
    close: priorLow24 + 2.5,
    volume: 240,
    takerBuyRatio: 0.65,
  });
  for (let i = 71; i < 110; i++) {
    const p = priorLow24 + 3 + (i - 70) * 1.15;
    candles.push({
      timestamp: baseTs + i * 5 * 60 * 1000,
      open: p - 0.3,
      high: p + 1.4,
      low: p - 0.5,
      close: p + 0.6,
      volume: 130,
      takerBuyRatio: 0.58,
    });
  }

  const swConfig = {
    ...DEFAULT_CONFIG,
    adaptiveEnabled: false,
    timeframeMode: '5m' as const,
    enableFibEngine: false,
    enableSqueezeEngine: false,
    enableSweepEngine: true,
    maxHoldBars: 24,
  };
  const { features, atr, microZz, base } = extractFeatures(candles, swConfig);
  const sigs = generateCandidateSignals(candles, features, atr, microZz, swConfig, false, base);
  const swSig = sigs.find(s => s.strategyEngine === 'LIQUIDITY_SWEEP');
  assert.ok(swSig, 'Expected a LIQUIDITY_SWEEP signal on 24-bar low sweep and reclaim');
  assert.equal(swSig!.direction, 1);
  assert.equal(swSig!.exitReason, 'TP');
});

test('calculateDynamicOrderPlan scales margin proportionally with total equity and protects concurrent slots', () => {
  // Tight 0.25% SL on $1,000 equity with 3 concurrent slots & 5x leverage:
  // Risk-only sizing would grab $800 margin (80% equity); dynamic slot cap must limit it to ~$283.33 (28.3%).
  const mediumPlan = calculateDynamicOrderPlan({
    accountEquity: 1000,
    freeMargin: 1000,
    entryPrice: 600,
    riskDistance: 1.5, // 0.25% SL
    riskPerTrade: 0.01,
    maxLeverage: 5,
    maxConcurrentPositions: 3,
    portfolioMarginUtilization: 0.85,
  });
  assert.equal(mediumPlan.clippedByBudget, true);
  assert.ok(mediumPlan.perTradeMarginCap > 280 && mediumPlan.perTradeMarginCap < 285);
  assert.ok(mediumPlan.marginRequired <= mediumPlan.perTradeMarginCap + 0.5);

  // Larger $10,000 equity scales slot margin up cleanly by 10x (~$2,833.33)
  const largePlan = calculateDynamicOrderPlan({
    accountEquity: 10000,
    freeMargin: 10000,
    entryPrice: 600,
    riskDistance: 1.5,
    riskPerTrade: 0.01,
    maxLeverage: 5,
    maxConcurrentPositions: 3,
    portfolioMarginUtilization: 0.85,
  });
  assert.ok(largePlan.perTradeMarginCap > 2830 && largePlan.perTradeMarginCap < 2835);
  assert.ok(largePlan.marginRequired > mediumPlan.marginRequired * 9);

  // Micro $12 account with 5 USDT min notional raises slot cap slightly if freeMargin allows clearing min notional
  const microPlan = calculateDynamicOrderPlan({
    accountEquity: 12,
    freeMargin: 12,
    entryPrice: 100,
    riskDistance: 0.25,
    riskPerTrade: 0.01,
    maxLeverage: 5,
    maxConcurrentPositions: 3,
    portfolioMarginUtilization: 0.85,
    minNotional: 20,
  });
  assert.equal(microPlan.marginInsufficient, false);
  assert.ok(microPlan.perTradeMarginCap >= 4.4);
});

test('resolveMaxConcurrentPositions adjusts max open trades directly with monitored symbols count', () => {
  assert.equal(resolveMaxConcurrentPositions(1), 1);
  assert.equal(resolveMaxConcurrentPositions(2), 2);
  assert.equal(resolveMaxConcurrentPositions(5), 5);
  assert.equal(resolveMaxConcurrentPositions(12), 8); // bounded at MAX_MONITORED_SYMBOLS
  assert.equal(resolveMaxConcurrentPositions(0), 1);
  assert.equal(
    resolveMaxConcurrentPositions(6, { autoSyncMaxPositions: true, maxConcurrentPositions: 3 }),
    6
  );
  assert.equal(
    resolveMaxConcurrentPositions(6, { autoSyncMaxPositions: false, maxConcurrentPositions: 3 }),
    3
  );
});

