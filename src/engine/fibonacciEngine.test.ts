import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRealisticXauData } from './sampleData';
import {
  calculateAtr,
  calculateEma,
  calculateCausalZigZag,
  computeFibLevels,
  extractFeatures,
  generateCandidateSignals,
} from './fibonacciEngine';
import {
  FinancialGradientClassifier,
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

test('extractFeatures and generateCandidateSignals enforce structural RRR and SL distance', () => {
  const sample = generateRealisticXauData(500);
  const { features, atr, microZz } = extractFeatures(sample, DEFAULT_CONFIG);
  assert.equal(features.length, 500);

  const signals = generateCandidateSignals(sample, features, atr, microZz, DEFAULT_CONFIG);
  assert.ok(Array.isArray(signals));

  for (const sig of signals) {
    assert.ok(sig.rrr >= DEFAULT_CONFIG.minRrr, `Signal RRR ${sig.rrr} must be >= minRrr`);
    const slDistPct = Math.abs(sig.entryPrice - sig.slPrice) / sig.entryPrice;
    assert.ok(
      slDistPct >= DEFAULT_CONFIG.minSlPct - 0.0001,
      `SL distance ${slDistPct} must exceed minSlPct ${DEFAULT_CONFIG.minSlPct}`
    );
  }
});

test('FinancialGradientClassifier trains and predicts calibrated probabilities', () => {
  const clf = new FinancialGradientClassifier();
  const X = [
    [0.618, 0.01, 4.0, 0.6, 0.1, 0.5, 1.5, 0.7, 0.5, 0.45, 0.25, 0.1, 0.9, 0, 2.2],
    [0.500, 0.02, 3.5, 0.5, 0.2, 0.4, 1.2, 0.6, 0.8, 0.52, 0.30, 0.2, 0.8, 0, 2.0],
    [0.900, 0.25, 1.2, -0.6, 0.4, 0.1, 0.4, 0.2, -1.5, 0.25, 0.10, 0.5, 0.5, 1, 1.0],
    [0.850, 0.20, 1.5, -0.5, 0.5, 0.1, 0.5, 0.3, -1.2, 0.30, 0.12, 0.6, 0.4, 1, 1.1],
  ];
  const y = [1, 1, 0, 0];

  clf.fit(X, y, 60, 0.05, 0.01);
  const probs = clf.predictProba(X);
  assert.equal(probs.length, 4);
  assert.ok(probs[0] > probs[2], 'High quality Fib pattern should have higher probability than degraded pattern');

  const importances = clf.getFeatureImportances();
  assert.ok(importances.length > 0, 'Feature importances must be non-empty');
  assert.ok(importances[0].weight >= importances[importances.length - 1].weight);
});

test('runWalkForwardEvolution and simulatePortfolio produce valid backtest statistics', () => {
  const sample = generateRealisticXauData(600);
  const { features, atr, microZz } = extractFeatures(sample, DEFAULT_CONFIG);
  const signals = generateCandidateSignals(sample, features, atr, microZz, DEFAULT_CONFIG);

  const { evolvedSignals, slices } = runWalkForwardEvolution(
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
