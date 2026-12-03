export type MarketRegime = 'BALANCED' | 'QUIET_RANGE' | 'TREND_EXPANSION' | 'HIGH_VOL_CHOP';
export type StrategyEngineId = 'FIB_PULLBACK' | 'SQUEEZE_BREAKOUT' | 'LIQUIDITY_SWEEP';
export type TimeframeMode = 'auto_mtf' | '15m' | '5m';

export interface AdaptiveActiveParams {
  microRevAtr: number;
  microMinWaveAtr: number;
  fibMin: number;
  fibMax: number;
  slFibLevel?: number;
  slAtrBuffer?: number;
  tpFibExt: number;
  minRrr: number;
  minSlPct: number;
}

export interface AdaptiveParamsSnapshot {
  enabled: boolean;
  regime: MarketRegime;
  regimeLabel: string;
  atrRatio: number;
  effRatio: number;
  candidatesEvaluated: number;
  baseConfig: AdaptiveActiveParams;
  activeConfig: AdaptiveActiveParams;
  baseThreshold?: number;
  effectiveThreshold?: number;
  valExpectancyR?: number;
  validationStats: {
    valTrades: number;
    valTradesPerDay: number;
    valWinRate: number;
    valPf: number;
    valNetR: number;
  };
}

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyRatio?: number;
}

export interface ZigZagWave {
  direction: 1 | -1; // 1 = Bullish impulse (up), watching pullbacks to go long; -1 = Bearish impulse (down)
  startIdx: number;
  endIdx: number;
  startPrice: number;
  endPrice: number;
  height: number;
  heightAtr: number;
}

export interface FibLevels {
  level0: number; // Swing high or low
  level236: number;
  level382: number;
  level500: number;
  level618: number;
  level786: number;
  level886: number;
  level1000: number; // Wave origin
  ext1272: number;
  ext1618: number;
}

export interface CandleFeatures {
  fibRatio: number;
  minFibDist: number;
  waveHeightAtr: number;
  waveDir: number;
  mesoFibRatio: number;
  mesoWaveDir?: number;
  fibAligned: number;
  bodyRatio: number;
  upperWick: number;
  lowerWick: number;
  candleSizeAtr: number;
  prevBodyRatio: number;
  volRatio: number;
  takerBuyRatio: number;
  atrPct: number;
  ema50Dist: number;
  ema200Dist: number;
  ema600Dist: number;
  ema50Gt200?: number;
  ema50SlopeAtr?: number;
  rsi: number;
  adx: number;
  hourSin: number;
  hourCos: number;
  isWeekend: number;
  rrr: number;
  atrRatio?: number;
  effRatio?: number;
  regime?: MarketRegime;
  htfTrendDir?: number;
  squeezeOn?: number;
  squeezeBreakoutDir?: number;
  sweepDir?: number;
  engineId?: number;
}

export interface Signal {
  id: string;
  idx: number;
  timestamp: number;
  direction: 1 | -1; // 1 for Long, -1 for Short
  strategyEngine?: StrategyEngineId;
  engineLabel?: string;
  timeframeLabel?: string;
  entryPrice: number;
  slPrice: number;
  tpPrice: number;
  rrr: number;
  fibRatio: number;
  mlProbability: number;
  threshold: number;
  mlApproved: boolean;
  waveStart: number;
  waveEnd: number;
  beTriggered?: boolean;
  exitPrice?: number;
  exitTimestamp?: number;
  exitReason?: 'TP' | 'TRAIL' | 'SL' | 'TIMEOUT';
  pnl?: number;
  pnlR?: number;
  pnlPercent?: number;
  holdingBars?: number;
}

export interface WalkForwardSlice {
  sliceIndex: number;
  trainRange: [string, string];
  testRange: [string, string];
  trainSamples: number;
  testSamples: number;
  optimalThreshold: number;
  valExpectancyR: number;
  outOfSampleWinRate: number;
  outOfSampleProfitFactor: number;
  outOfSampleReturn: number;
  topFeatures: { name: string; weight: number }[];
}

export interface StrategyConfig {
  adaptiveEnabled: boolean;
  timeframeMode: TimeframeMode;
  enableFibEngine: boolean;
  enableSqueezeEngine: boolean;
  enableSweepEngine: boolean;
  trailingStopEnabled: boolean;
  microRevAtr: number;
  microMinWaveAtr: number;
  mesoRevAtr: number;
  mesoMinWaveAtr: number;
  fibMin: number;
  fibMax: number;
  slFibLevel: number;
  slAtrBuffer: number;
  tpFibExt: number;
  minRrr: number;
  minSlPct: number;
  maxHoldBars: number;
  makerFee: number;
  takerFee: number;
  slippage: number;
  riskPerTrade: number;
  maxLeverage: number;
  autoSyncMaxPositions?: boolean;
  maxConcurrentPositions?: number;
  portfolioMarginUtilization?: number;
  useMakerEntry: boolean;
  initialCapital: number;
}

export const DEFAULT_CONFIG: StrategyConfig = {
  adaptiveEnabled: true,
  timeframeMode: 'auto_mtf',
  enableFibEngine: true,
  enableSqueezeEngine: true,
  enableSweepEngine: true,
  trailingStopEnabled: true,
  microRevAtr: 1.6,
  microMinWaveAtr: 2.8,
  mesoRevAtr: 3.2,
  mesoMinWaveAtr: 6.0,
  fibMin: 0.48,
  fibMax: 0.786,
  slFibLevel: 1.05,
  slAtrBuffer: 0.75,
  tpFibExt: 0.50,
  minRrr: 1.75,
  minSlPct: 0.0045, // 0.45% minimum stop distance (lowers Taker fee R drag & 5m wick hunts)
  maxHoldBars: 96, // 8 hours at 5m
  makerFee: 0.0002, // 0.02%
  takerFee: 0.0005, // 0.05%
  slippage: 0.0001, // 0.01%
  riskPerTrade: 0.01, // 1%
  maxLeverage: 5.0,
  autoSyncMaxPositions: true,
  maxConcurrentPositions: 3,
  portfolioMarginUtilization: 0.85,
  useMakerEntry: false,
  initialCapital: 10000.0,
};

export interface BacktestSummary {
  name: string;
  initialCapital: number;
  finalEquity: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  annualizedSharpe: number;
  totalTrades: number;
  winRatePct: number;
  profitFactor: number;
  avgR: number;
  totalFeesPaid: number;
  tpCount: number;
  slCount: number;
  timeoutCount: number;
  equityCurve: { timestamp: number; equity: number }[];
  trades: Signal[];
}

export interface WsTelemetry {
  wsConnected: boolean;
  wsPacketCount: number;
  wsHeartbeatIntervalMs: number;
  wsLastMessageAt: number | null;
  symbolTelemetry?: Record<string, SymbolTelemetryItem>;
}

export interface SymbolTelemetryItem {
  symbol: string;
  wsPacketCount: number;
  wsLastMessageAt: number | null;
  lastPrice: number;
}

export interface ServerConnectionStatus {
  configured: boolean;
  isTestnet: boolean;
  symbol: string;
  symbols: string[];
  interval: string;
  wsConnected?: boolean;
  wsPacketCount?: number;
  wsHeartbeatIntervalMs?: number;
  wsLastMessageAt?: number | null;
  symbolTelemetry?: Record<string, SymbolTelemetryItem>;
  telegramConfigured?: boolean;
  telegramBound?: boolean;
  deepseekConfigured?: boolean;
  deepseekModel?: string;
  deepseekAutoOptimize?: boolean;
}

export interface DeepSeekReport {
  generatedAt: number;
  generatedAtIso: string;
  targetUrl: string;
  success: boolean;
  autoApplied: boolean;
  healthScore: number;
  summary: string;
  keyFindings: string[];
  proposedParameters: Record<string, number>;
  validatedParameters: Record<string, number>;
  validationWarnings: string[];
  proposedEngines: {
    enable_fib_engine?: boolean;
    enable_squeeze_engine?: boolean;
    enable_sweep_engine?: boolean;
    trailing_stop_enabled?: boolean;
  };
  codeRecommendations: string[];
  markdownReport: string;
  metricsSnapshot?: {
    totalTrades: number;
    winCount: number;
    lossCount: number;
    scratchCount?: number;
    winRatePct: number;
    grossProfit: number;
    grossLoss: number;
    totalFees: number;
    netPnl: number;
    avgWin: number;
    avgLoss: number;
    payoffRatio: number;
    profitFactor: number;
    feeDragPct: number;
    exitReasons?: Record<string, number>;
    bySymbol?: Record<string, { trades: number; wins: number; losses: number; netPnl: number; fees: number }>;
    currentParams?: Record<string, number | boolean>;
    hasOverrides?: boolean;
  };
  error?: string | null;
}

export interface DeepSeekOverrides {
  updatedAt: number;
  updatedAtIso: string;
  appliedBy: string;
  healthScore?: number;
  summary?: string;
  parameters: Record<string, number>;
  engines?: {
    enable_fib_engine?: boolean;
    enable_squeeze_engine?: boolean;
    enable_sweep_engine?: boolean;
    trailing_stop_enabled?: boolean;
  };
}

export interface DeepSeekStatusResponse {
  configured: boolean;
  model: string;
  baseUrl: string;
  autoOptimize: boolean;
  targetUrl: string;
  latestReport: DeepSeekReport | null;
  overrides: DeepSeekOverrides | null;
  safetyBounds: Record<string, [number, number, string]>;
}

export type BotEventType =
  | 'signal'
  | 'ai_rejected'
  | 'order_placed'
  | 'order_filled'
  | 'order_canceled'
  | 'position_closed'
  | 'order_error'
  | 'model_retrain'
  | 'telegram'
  | 'deepseek_diagnosis'
  | 'deepseek_applied'
  | 'deepseek_reverted';

export interface BotEvent {
  id: string;
  timestamp: number;
  symbol?: string;
  type: BotEventType;
  title: string;
  detail: string;
  direction?: 'LONG' | 'SHORT';
  entryPrice?: number;
  slPrice?: number;
  tpPrice?: number;
  contracts?: number;
  pnl?: number;
  exitPrice?: number;
  fee?: number;
  pnlR?: number;
  exitReason?: string;
  strategyEngine?: string;
  mlProbability?: number;
  telegramSent?: boolean;
}

export interface TelegramNotificationPayload {
  signalId?: string;
  symbol: string;
  action: 'OPEN' | 'CLOSE' | 'SIGNAL';
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice?: number;
  slPrice?: number;
  tpPrice?: number;
  contracts?: number;
  accountPnl?: number;
  accountPnlPct?: number;
  accountEquity?: number;
  mlProbability?: number;
  reason?: string;
}

export interface BotLastBar {
  timestamp: number;
  close: number;
  volume: number;
  takerBuyRatio: number;
  waveDir: number;
  waveLabel: string;
  fibRatio: number | null;
  candSignal: number;
  mlProbability: number | null;
  mlApproved: boolean;
  baseThreshold?: number;
  effectiveThreshold?: number;
  valExpectancyR?: number;
  fibAligned?: number;
  waveHeightAtr?: number;
  rsi?: number;
  adx?: number;
  ema200Dist?: number;
  lowerWick?: number;
  upperWick?: number;
  bodyRatio?: number;
  prevBodyRatio?: number;
  slPrice: number | null;
  tpPrice: number | null;
  rrr: number | null;
  regime?: MarketRegime | string;
  regimeLabel?: string;
  activeEngine?: StrategyEngineId | string;
  activeEngineLabel?: string;
  timeframeMode?: TimeframeMode | string;
  htfTrendDir?: number;
  squeezeOn?: boolean;
  squeezeBreakoutDir?: number;
  sweepDir?: number;
  adaptiveParams?: AdaptiveActiveParams;
  decisionSummary: string;
}

export interface BotPosition {
  hasPos: boolean;
  side: string | null;
  contracts: number;
  entryPrice: number;
  pnl: number;
}

export interface BotOpenOrder {
  id: string;
  symbol: string;
  type: string;
  side: string;
  price: number;
  stopPrice: number;
  amount: number;
  isAlgo?: boolean;
  reduceOnly?: boolean;
  timestamp: number;
}

export interface SymbolBotState {
  symbol: string;
  wsPacketCount?: number;
  lastPrice: number;
  modelThreshold: number;
  baseThreshold?: number;
  effectiveThreshold?: number;
  valExpectancyR?: number;
  modelTrainedAt: string;
  adaptiveEnabled?: boolean;
  regime?: MarketRegime | string;
  regimeLabel?: string;
  adaptiveParams?: AdaptiveActiveParams;
  optSummary?: Record<string, unknown>;
  lastBar: BotLastBar | null;
  position: BotPosition;
  openOrders?: BotOpenOrder[];
}

export interface BotAccountMargin {
  totalEquity: number;
  freeMargin: number;
  perTradeMarginCap: number;
  portfolioUtilization?: number;
  maxConcurrentPositions?: number;
  updatedAt?: number;
}

export interface BotLiveState {
  updatedAt: number | null;
  mode: 'demo' | 'live' | string;
  symbol: string;
  symbols?: string[];
  interval: string;
  wsConnected: boolean;
  wsPacketCount: number;
  lastPrice: number;
  modelThreshold: number;
  baseThreshold?: number;
  effectiveThreshold?: number;
  valExpectancyR?: number;
  modelTrainedAt: string;
  adaptiveEnabled?: boolean;
  regime?: MarketRegime | string;
  regimeLabel?: string;
  adaptiveParams?: AdaptiveActiveParams;
  optSummary?: Record<string, unknown>;
  telegramConfigured: boolean;
  telegramBound: boolean;
  botProcessActive: boolean;
  maxConcurrentPositions?: number;
  autoMaxPositionsBySymbols?: boolean;
  lastBar: BotLastBar | null;
  position: BotPosition;
  symbolStates?: Record<string, SymbolBotState>;
  openOrders?: BotOpenOrder[];
  accountMargin?: BotAccountMargin | null;
  recentEvents: BotEvent[];
}

export interface LiveClosedTradeRow {
  id: string;
  symbol: string;
  direction: 'LONG' | 'SHORT' | 'UNKNOWN';
  entryPrice: number | null;
  exitPrice: number | null;
  contracts: number | null;
  realizedPnl: number;
  fee: number;
  netPnl: number;
  pnlR: number | null;
  exitReason: 'TP' | 'TRAIL' | 'SL' | 'CLOSED';
  strategyEngine?: string;
  closedAt: number;
  source: 'exchange' | 'bot_event' | 'merged';
}

export interface LiveSymbolPerfItem {
  symbol: string;
  trades: number;
  wins: number;
  losses: number;
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  fees: number;
  payoffRatio: number;
}

export interface LivePerformanceSummary {
  totalTrades: number;
  winCount: number;
  lossCount: number;
  winRatePct: number;
  grossProfit: number;
  grossLoss: number;
  totalFees: number;
  netPnl: number;
  avgWin: number;
  avgLoss: number;
  payoffRatio: number;
  profitFactor: number;
  expectancyUsd: number;
  bySymbol: LiveSymbolPerfItem[];
  diagnosticSummary: string;
}

export interface LiveClosedTradesResponse {
  ok: boolean;
  configured: boolean;
  isTestnet: boolean;
  source: 'exchange+bot' | 'bot_only' | 'unconfigured' | 'error';
  days: number;
  updatedAt: number;
  trades: LiveClosedTradeRow[];
  error?: string;
}

