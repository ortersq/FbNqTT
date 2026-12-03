import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSignalDecisionFlow, buildTriEngineOverview } from './decisionFlow.ts';
import { adaptThresholdForRegime, evaluateMlSignalApproval } from './mlEvolver.ts';
import { AdaptiveActiveParams, CandleFeatures, DEFAULT_CONFIG, ZigZagWave } from '../types/trading.ts';

const baseParams: AdaptiveActiveParams = {
  microRevAtr: 1.6,
  microMinWaveAtr: 2.8,
  fibMin: 0.48,
  fibMax: 0.786,
  slFibLevel: 1.05,
  slAtrBuffer: 0.75,
  tpFibExt: 0.50,
  minRrr: 1.75,
  minSlPct: 0.0045,
};

const baseFeature: CandleFeatures = {
  fibRatio: 0.56,
  minFibDist: 0.05,
  waveHeightAtr: 3.1,
  waveDir: 1,
  mesoFibRatio: 0.5,
  mesoWaveDir: 1,
  fibAligned: 1,
  bodyRatio: 0.2,
  upperWick: 0.1,
  lowerWick: 0.46,
  candleSizeAtr: 1.1,
  prevBodyRatio: -0.1,
  volRatio: 1.3,
  takerBuyRatio: 0.55,
  atrPct: 0.002,
  ema50Dist: 0.5,
  ema200Dist: 1.2,
  ema600Dist: 1.5,
  ema50Gt200: 1,
  ema50SlopeAtr: 0.08,
  rsi: 52.4,
  adx: 24.5,
  hourSin: 0,
  hourCos: 1,
  isWeekend: 0,
  rrr: 1.5,
  regime: 'BALANCED',
};

const bullWave: ZigZagWave = {
  direction: 1,
  startIdx: 10,
  endIdx: 25,
  startPrice: 100,
  endPrice: 110,
  height: 10,
  heightAtr: 3.1,
};

test('adaptThresholdForRegime tightens mildly on chop/negative EV and clamps to [0.36, 0.60]', () => {
  // High vol chop + negative EV: +0.03 + 0.02 = +0.05
  assert.equal(adaptThresholdForRegime(0.50, 'HIGH_VOL_CHOP', -0.05), 0.55);
  // Trend expansion + positive EV: -0.02
  assert.equal(adaptThresholdForRegime(0.50, 'TREND_EXPANSION', 0.18), 0.48);
  // Trend expansion + negative EV: +0.02 (no loosening when EV <= 0)
  assert.equal(adaptThresholdForRegime(0.50, 'TREND_EXPANSION', -0.02), 0.52);
  // Quiet range + positive EV: -0.01
  assert.equal(adaptThresholdForRegime(0.50, 'QUIET_RANGE', 0.10), 0.49);
  // Hard clamps prevent starvation or over-loosening
  assert.equal(adaptThresholdForRegime(0.32, 'TREND_EXPANSION', 0.25), 0.36);
  assert.equal(adaptThresholdForRegime(0.58, 'HIGH_VOL_CHOP', -0.10), 0.60);
});

test('evaluateMlSignalApproval supports EV override only with RRR >= 2.0 outside chop regimes and blocks low-RRR/negative EV', () => {
  // High-RRR (>= 2.00) positive EV setup slightly below threshold is approved in BALANCED/TREND_EXPANSION
  const evOverrideOk = evaluateMlSignalApproval(0.46, 2.25, 0.50, 'BALANCED');
  assert.equal(evOverrideOk.approved, true);
  assert.ok(evOverrideOk.evR >= 0.20);

  // Moderate RRR (1.55) below threshold no longer passes EV override
  const moderateRrrRejected = evaluateMlSignalApproval(0.46, 1.55, 0.50, 'BALANCED');
  assert.equal(moderateRrrRejected.approved, false);

  // High-RRR setup is still blocked during HIGH_VOL_CHOP
  const chopBlocked = evaluateMlSignalApproval(0.46, 2.25, 0.50, 'HIGH_VOL_CHOP');
  assert.equal(chopBlocked.approved, false);

  // Even above threshold, low-RRR / negative EV setup is rejected
  const negEvBlocked = evaluateMlSignalApproval(0.38, 1.08, 0.36, 'BALANCED');
  assert.equal(negEvBlocked.approved, false);
  assert.ok(negEvBlocked.evR < -0.02);
});

test('decisionFlow flags counter-trend ema200Dist at step 03 when wave and fib pass', () => {
  const flow = buildSignalDecisionFlow({
    symbol: 'BTCUSDT',
    latestPrice: 104.4,
    latestCandleTimestamp: 1700000000000,
    latestFeature: { ...baseFeature, ema200Dist: -0.85, ema50Gt200: 0 },
    activeWave: bullWave,
    activeParams: baseParams,
    estRrr: 1.45,
    estSlPrice: 99.5,
    mlProbability: null,
    mlApproved: false,
    baseThreshold: 0.50,
    effectiveThreshold: 0.50,
    valExpectancyR: 0.12,
    regimeLabel: '均衡震荡',
    livePosition: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
  });

  assert.equal(flow.blockingStepId, 'trend_adx');
  assert.equal(flow.steps[0].status, 'passed');
  assert.equal(flow.steps[1].status, 'passed');
  assert.equal(flow.steps[2].status, 'blocked');
  assert.equal(flow.steps[3].status, 'pending');
  assert.equal(
    flow.featureDiagnostics.find((f) => f.key === 'ema200Dist')?.status,
    'fail'
  );
  assert.equal(
    flow.featureDiagnostics.find((f) => f.key === 'fibAligned')?.status,
    'ok'
  );
});

test('decisionFlow requires strict positive ema200Dist and blocks AI in HIGH_VOL_CHOP when below threshold', () => {
  const counterEmaFlow = buildSignalDecisionFlow({
    symbol: 'XAUUSDT',
    latestPrice: 104.4,
    latestCandleTimestamp: 1700000000000,
    latestFeature: { ...baseFeature, ema200Dist: -0.35, ema50Gt200: 1, regime: 'HIGH_VOL_CHOP' },
    activeWave: bullWave,
    activeParams: baseParams,
    estRrr: 1.95,
    estSlPrice: 98.5,
    mlProbability: 0.51,
    mlApproved: false,
    baseThreshold: 0.50,
    effectiveThreshold: 0.55,
    valExpectancyR: 0.08,
    regimeLabel: '高波防扫损',
    livePosition: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
  });
  assert.equal(counterEmaFlow.blockingStepId, 'trend_adx');

  const flow = buildSignalDecisionFlow({
    symbol: 'XAUUSDT',
    latestPrice: 104.4,
    latestCandleTimestamp: 1700000000000,
    latestFeature: { ...baseFeature, ema200Dist: 0.45, ema50Gt200: 1, regime: 'HIGH_VOL_CHOP' },
    activeWave: bullWave,
    activeParams: baseParams,
    estRrr: 1.95,
    estSlPrice: 98.5,
    mlProbability: 0.51,
    mlApproved: false,
    baseThreshold: 0.50,
    effectiveThreshold: 0.55,
    valExpectancyR: 0.08,
    regimeLabel: '高波防扫损',
    livePosition: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
  });

  assert.equal(flow.blockingStepId, 'ai_gate');
  assert.equal(flow.steps[2].status, 'passed');
  assert.equal(flow.steps[4].status, 'passed');
  assert.equal(flow.steps[5].status, 'blocked');
  assert.match(flow.steps[5].detail, /51\.0% < 动态门槛 55\.0%/);
});

test('decisionFlow passes step 06 via positive-EV override when RRR >= 2.00 outside chop', () => {
  const flow = buildSignalDecisionFlow({
    symbol: 'XAUUSDT',
    latestPrice: 104.4,
    latestCandleTimestamp: 1700000000000,
    latestFeature: { ...baseFeature, regime: 'BALANCED' },
    activeWave: bullWave,
    activeParams: baseParams,
    estRrr: 2.25,
    estSlPrice: 98.5,
    mlProbability: 0.46,
    mlApproved: false,
    baseThreshold: 0.50,
    effectiveThreshold: 0.50,
    valExpectancyR: 0.20,
    regimeLabel: '均衡震荡',
    livePosition: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
  });

  assert.equal(flow.blockingStepId, null);
  assert.equal(flow.steps[5].status, 'passed');
  assert.match(flow.steps[5].detail, /高盈亏比正期望放行/);
});

test('decisionFlow merges recent Python botLastBar diagnostics cleanly', () => {
  const ts = 1700000000000;
  const flow = buildSignalDecisionFlow({
    symbol: 'ETHUSDT',
    latestPrice: 2000,
    latestCandleTimestamp: ts,
    latestFeature: baseFeature,
    activeWave: bullWave,
    activeParams: baseParams,
    estRrr: 1.5,
    estSlPrice: 1980,
    mlProbability: 0.48,
    mlApproved: false,
    baseThreshold: 0.50,
    effectiveThreshold: 0.50,
    valExpectancyR: 0.1,
    regimeLabel: '均衡震荡',
    livePosition: { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 },
    botLastBar: {
      timestamp: ts - 60_000,
      close: 2000,
      volume: 100,
      takerBuyRatio: 0.44,
      waveDir: 1,
      waveLabel: '多头回踩',
      fibRatio: 0.28, // shallower than 0.382 in live bot
      candSignal: 0,
      mlProbability: null,
      mlApproved: false,
      baseThreshold: 0.52,
      effectiveThreshold: 0.57,
      valExpectancyR: -0.03,
      fibAligned: 0,
      waveHeightAtr: 2.9,
      rsi: 41.2,
      adx: 21.0,
      ema200Dist: 0.6,
      lowerWick: 0.2,
      upperWick: 0.1,
      bodyRatio: 0.1,
      prevBodyRatio: 0.1,
      slPrice: null,
      tpPrice: null,
      rrr: null,
      decisionSummary: '回撤过浅',
    },
  });

  assert.equal(flow.blockingStepId, 'fib_zone');
  assert.equal(flow.effectiveThreshold, 0.57);
  assert.equal(
    flow.featureDiagnostics.find((f) => f.key === 'rsi')?.currentValue,
    '41.2'
  );
  assert.equal(
    flow.featureDiagnostics.find((f) => f.key === 'fibAligned')?.currentValue,
    '0 (单周期)'
  );
});

test('buildTriEngineOverview surfaces active Squeeze/Sweep/Fib engine status and 15m HTF bias', () => {
  const overview = buildTriEngineOverview({
    latestFeature: {
      ...baseFeature,
      htfTrendDir: 1,
      squeezeOn: 1,
      squeezeBreakoutDir: 1,
      sweepDir: 0,
    },
    activeWave: bullWave,
    activeParams: baseParams,
    config: {
      ...DEFAULT_CONFIG,
      enableFibEngine: true,
      enableSqueezeEngine: true,
      enableSweepEngine: false,
      trailingStopEnabled: true,
    },
  });

  assert.equal(overview.htfBias, 1);
  assert.equal(overview.htfBiasLabel, '15m 多头顺风');
  assert.equal(overview.trailingStopEnabled, true);
  assert.equal(overview.cards.length, 3);
  assert.equal(overview.cards[0].status, 'triggered');
  assert.equal(overview.cards[1].status, 'triggered');
  assert.equal(overview.cards[2].status, 'disabled');
});

