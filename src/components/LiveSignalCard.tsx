import React, { useState } from 'react';
import {
  AdaptiveParamsSnapshot,
  BotEvent,
  BotLiveState,
  Candle,
  CandleFeatures,
  DEFAULT_CONFIG,
  Signal,
  StrategyConfig,
  ZigZagWave,
} from '../types/trading';
import { extractLiveTriggerRecords } from '../engine/signalNotifier';
import { calculateDynamicOrderPlan, getRegimeLabel, resolveMaxConcurrentPositions } from '../engine/fibonacciEngine';
import { evaluateMlSignalApproval } from '../engine/mlEvolver';
import { buildSignalDecisionFlow, buildTriEngineOverview, DecisionFlowStep } from '../engine/decisionFlow';
import { formatSymbolPrice, getAssetUnit, roundSymbolPrice } from '../engine/symbolUtils';
import {
  Target,
  TrendingUp,
  TrendingDown,
  Zap,
  Activity,
  Clock,
  Bot,
  GitBranch,
  CheckCircle2,
  XCircle,
  ArrowRight,
  ShieldAlert,
} from 'lucide-react';

interface LiveSignalCardProps {
  symbol?: string;
  latestCandle: Candle;
  latestFeature: CandleFeatures;
  activeWave: ZigZagWave | null;
  activeSignal: Signal | null;
  currentThreshold: number;
  config: StrategyConfig;
  accountEquity: number;
  botState: BotLiveState | null;
  adaptiveSnapshot?: AdaptiveParamsSnapshot | null;
  monitoredCount?: number;
}

function getRecordBadge(type: BotEvent['type']) {
  switch (type) {
    case 'order_filled':
      return { label: '开仓成交', cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' };
    case 'signal':
      return { label: '触发信号', cls: 'bg-sky-500/15 text-sky-400 border-sky-500/30' };
    case 'order_placed':
      return { label: '限价挂单', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' };
    case 'position_closed':
      return { label: '平仓完成', cls: 'bg-slate-700/60 text-slate-200 border-slate-600' };
    case 'order_canceled':
      return { label: '超时撤单', cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30' };
    case 'ai_rejected':
      return { label: 'AI 拦截', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
    default:
      return { label: '系统事件', cls: 'bg-slate-800 text-slate-300 border-slate-700' };
  }
}

export const LiveSignalCard: React.FC<LiveSignalCardProps> = ({
  symbol = 'XAUUSDT',
  latestCandle,
  latestFeature,
  activeWave,
  activeSignal,
  currentThreshold,
  config,
  accountEquity,
  botState,
  adaptiveSnapshot,
  monitoredCount,
}) => {
  const [recordScope, setRecordScope] = useState<'all' | 'current'>('all');
  const assetUnit = getAssetUnit(symbol);
  const symSlice =
    botState?.symbolStates?.[symbol] ??
    (botState?.symbol === symbol ? botState : null);

  const isUpBar = latestCandle.close >= latestCandle.open;
  const fibR = latestFeature.fibRatio;
  const activeParams =
    symSlice?.lastBar?.adaptiveParams ??
    symSlice?.adaptiveParams ??
    adaptiveSnapshot?.activeConfig ??
    config;
  const regimeLabel =
    symSlice?.lastBar?.regimeLabel ??
    symSlice?.regimeLabel ??
    adaptiveSnapshot?.regimeLabel ??
    getRegimeLabel(latestFeature.regime);

  const inFibZone = fibR >= activeParams.fibMin && fibR <= activeParams.fibMax;
  const isGoldenPocket = fibR >= 0.50 && fibR <= 0.65;

  // Potential order calculation
  const estEntry = latestCandle.close;
  let estSl = 0;
  let estTp = 0;
  let estRrr = 0;
  let estRiskDist = 0;
  const liveAccountEquity =
    botState?.accountMargin?.totalEquity && botState.accountMargin.totalEquity > 0
      ? botState.accountMargin.totalEquity
      : null;
  const effectiveEquity = liveAccountEquity ?? accountEquity;
  const effectiveFreeMargin =
    botState?.accountMargin?.freeMargin !== undefined && botState.accountMargin.freeMargin > 0
      ? botState.accountMargin.freeMargin
      : undefined;
  const resolvedMonitoredCount =
    monitoredCount ?? botState?.symbols?.length ?? config.maxConcurrentPositions ?? DEFAULT_CONFIG.maxConcurrentPositions ?? 3;
  const effectiveMaxSlots =
    config.autoSyncMaxPositions !== false
      ? resolveMaxConcurrentPositions(resolvedMonitoredCount, config)
      : botState?.accountMargin?.maxConcurrentPositions ??
        botState?.maxConcurrentPositions ??
        config.maxConcurrentPositions ??
        DEFAULT_CONFIG.maxConcurrentPositions ??
        3;
  const effectiveUtilization =
    botState?.accountMargin?.portfolioUtilization ?? config.portfolioMarginUtilization ?? DEFAULT_CONFIG.portfolioMarginUtilization ?? 0.85;

  let suggestedQty = 0;
  let marginRequired = 0;
  let perTradeMarginCap = (effectiveEquity * effectiveUtilization) / Math.max(1, effectiveMaxSlots);
  let clippedByBudget = false;
  let clippedByMargin = false;

  const slFib = activeParams.slFibLevel ?? config.slFibLevel ?? DEFAULT_CONFIG.slFibLevel;
  const slBuf = activeParams.slAtrBuffer ?? config.slAtrBuffer ?? DEFAULT_CONFIG.slAtrBuffer;

  if (activeWave) {
    const range = Math.abs(activeWave.endPrice - activeWave.startPrice);
    if (activeWave.direction === 1) {
      estSl = roundSymbolPrice(activeWave.endPrice - slFib * range - slBuf * (latestFeature.atrPct * estEntry), estEntry);
      estTp = roundSymbolPrice(activeWave.endPrice + activeParams.tpFibExt * range, estEntry);
      estRiskDist = estEntry - estSl;
      estRrr = (estTp - estEntry) / (estRiskDist || 1);
    } else {
      estSl = roundSymbolPrice(activeWave.endPrice + slFib * range + slBuf * (latestFeature.atrPct * estEntry), estEntry);
      estTp = roundSymbolPrice(activeWave.endPrice - activeParams.tpFibExt * range, estEntry);
      estRiskDist = estSl - estEntry;
      estRrr = (estEntry - estTp) / (estRiskDist || 1);
    }

    if (estRiskDist > 0 && estEntry > 0) {
      const plan = calculateDynamicOrderPlan({
        accountEquity: effectiveEquity,
        freeMargin: effectiveFreeMargin,
        entryPrice: estEntry,
        riskDistance: estRiskDist,
        riskPerTrade: config.riskPerTrade,
        maxLeverage: config.maxLeverage,
        maxConcurrentPositions: effectiveMaxSlots,
        portfolioMarginUtilization: effectiveUtilization,
      });
      suggestedQty = plan.suggestedQty;
      marginRequired = plan.marginRequired;
      perTradeMarginCap = plan.perTradeMarginCap;
      clippedByBudget = plan.clippedByBudget;
      clippedByMargin = plan.clippedByMargin;
    }
  }

  const baseThresholdVal =
    symSlice?.lastBar?.baseThreshold ??
    symSlice?.baseThreshold ??
    adaptiveSnapshot?.baseThreshold ??
    currentThreshold;
  const effectiveThresholdVal =
    symSlice?.lastBar?.effectiveThreshold ??
    symSlice?.effectiveThreshold ??
    adaptiveSnapshot?.effectiveThreshold ??
    currentThreshold;
  const valExpectancyVal =
    symSlice?.lastBar?.valExpectancyR ??
    symSlice?.valExpectancyR ??
    adaptiveSnapshot?.valExpectancyR ??
    0;

  const hasBotCandidateProb =
    symSlice?.lastBar?.candSignal !== undefined &&
    symSlice.lastBar.candSignal !== 0 &&
    symSlice.lastBar.mlProbability !== null &&
    symSlice.lastBar.mlProbability !== undefined;

  const aiProb = hasBotCandidateProb
    ? symSlice!.lastBar!.mlProbability!
    : activeSignal && Math.abs(latestCandle.timestamp - activeSignal.timestamp) <= 15 * 60 * 1000
      ? activeSignal.mlProbability
      : null;

  const displayAiProb = aiProb ?? activeSignal?.mlProbability ?? 0.46;
  const isApproved =
    symSlice?.lastBar?.candSignal !== undefined && symSlice.lastBar.candSignal !== 0
      ? symSlice.lastBar.mlApproved
      : activeSignal && Math.abs(latestCandle.timestamp - activeSignal.timestamp) <= 15 * 60 * 1000
        ? activeSignal.mlApproved
        : aiProb !== null &&
          evaluateMlSignalApproval(aiProb, estRrr, effectiveThresholdVal, latestFeature.regime ?? 'BALANCED').approved;

  const livePosition = symSlice?.position ?? {
    hasPos: false,
    side: null,
    contracts: 0,
    entryPrice: 0,
    pnl: 0,
  };

  const decisionFlow = buildSignalDecisionFlow({
    symbol,
    latestPrice: latestCandle.close,
    latestCandleTimestamp: latestCandle.timestamp,
    latestFeature,
    activeWave,
    activeParams,
    estRrr,
    estSlPrice: estSl,
    mlProbability: aiProb,
    mlApproved: isApproved,
    baseThreshold: baseThresholdVal,
    effectiveThreshold: effectiveThresholdVal,
    valExpectancyR: valExpectancyVal,
    regimeLabel,
    livePosition,
    botLastBar: symSlice?.lastBar,
  });

  const triOverview = buildTriEngineOverview({
    latestFeature,
    activeWave,
    activeParams,
    config,
    botLastBar: symSlice?.lastBar,
    latestCandleTimestamp: latestCandle.timestamp,
  });

  const liveTriggerRecords = extractLiveTriggerRecords(
    botState,
    10,
    recordScope === 'current' ? symbol : undefined
  );
  const hasAnyFilledOrSignal = liveTriggerRecords.some(
    (r) => r.type === 'order_filled' || r.type === 'signal' || r.type === 'order_placed'
  );

  const renderStepIcon = (status: DecisionFlowStep['status']) => {
    if (status === 'passed') return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    if (status === 'blocked') return <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />;
    return <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  };

  return (
    <div className="h-full flex flex-col gap-6 p-4 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Real-time Ticker & Wave State Header */}
      <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center font-mono font-bold text-sm">
            {assetUnit.slice(0, 4)}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-white">Binance {symbol} USDS-M</h2>
              <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-slate-800 text-slate-300 border border-slate-700">
                {triOverview.timeframeLabel}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                  triOverview.htfBias === 1
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : triOverview.htfBias === -1
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                      : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {triOverview.htfBiasLabel}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                  triOverview.trailingStopEnabled
                    ? 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {triOverview.trailingStopEnabled ? '保本追踪激活' : '静态 TP/SL'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 font-mono mt-1">
              <span>最新收盘: <strong className={isUpBar ? 'text-emerald-400' : 'text-rose-400'}>{formatSymbolPrice(latestCandle.close)}</strong></span>
              <span aria-hidden="true">·</span>
              <span>20周期均量: {Math.round(latestCandle.volume).toLocaleString()}</span>
              <span aria-hidden="true">·</span>
              <span>主动买盘率: {(latestFeature.takerBuyRatio * 100).toFixed(1)}%</span>
            </div>
          </div>
        </div>

        {/* Active Wave Status Badge */}
        <div className="flex items-center gap-2 self-start md:self-auto font-mono text-xs">
          {activeWave ? (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700">
              {activeWave.direction === 1 ? (
                <TrendingUp className="w-4 h-4 text-emerald-400" />
              ) : (
                <TrendingDown className="w-4 h-4 text-rose-400" />
              )}
              <span>
                锁定{activeWave.direction === 1 ? '多头' : '空头'}波段: {formatSymbolPrice(activeWave.startPrice, true)} &rarr; {formatSymbolPrice(activeWave.endPrice, true)} ({activeWave.heightAtr.toFixed(1)}x ATR)
              </span>
            </div>
          ) : (
            <div className="px-3 py-1.5 rounded-lg bg-slate-800/60 text-slate-400">
              等待高低点 ATR ZigZag 确认...
            </div>
          )}
        </div>
      </div>

      {/* 三引擎信号联动矩阵 (Fib 回踩 + 挤压突破 + 扫损收回) */}
      <section
        aria-label="三引擎信号联动矩阵"
        className="p-5 bg-slate-900 border border-slate-800 rounded-xl space-y-3.5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <Zap className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-white">三策略联合信号引擎矩阵</h3>
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                triOverview.activeEngine
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 font-semibold'
                  : 'bg-slate-800 text-slate-300 border-slate-700'
              }`}
            >
              当前触发: {triOverview.activeEngineLabel}
            </span>
          </div>
          <span className="text-[11px] font-mono text-cyan-300/90">
            风控执行: {triOverview.trailingPlanLabel}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {triOverview.cards.map((card) => {
            const isTriggered = card.status === 'triggered';
            const isDisabled = card.status === 'disabled';
            return (
              <div
                key={card.engine}
                className={`p-3.5 rounded-xl border flex flex-col justify-between gap-2.5 font-mono transition-colors ${
                  isTriggered
                    ? 'bg-emerald-500/10 border-emerald-500/40'
                    : isDisabled
                      ? 'bg-slate-950/50 border-slate-800/60 opacity-60'
                      : 'bg-slate-950 border-slate-800'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-sans text-xs font-semibold text-white">{card.title}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] border shrink-0 ${
                        isTriggered
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 font-semibold'
                          : isDisabled
                            ? 'bg-slate-800 text-slate-500 border-slate-700'
                            : 'bg-slate-900 text-amber-300/90 border-slate-700'
                      }`}
                    >
                      {card.statusLabel}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">信号状态</span>
                    <span className={isTriggered ? 'text-emerald-300 font-semibold' : 'text-slate-300'}>
                      {card.directionLabel}
                    </span>
                  </div>
                  <p className="text-[11px] font-sans text-slate-400 leading-snug">{card.summary}</p>
                </div>
                <div className="pt-2 border-t border-slate-800/80 text-[10px] text-slate-500">
                  {card.slStrategy}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 开仓决策诊断流程图：展示当前选中币种为何暂未开仓及各特征 vs effectiveConfig 对照 */}
      <section
        aria-label="开仓决策诊断流程图"
        className="p-5 bg-slate-900 border border-slate-800 rounded-xl space-y-4"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <GitBranch className="w-4 h-4 text-amber-400 shrink-0" />
              <h3 className="text-sm font-semibold text-white">
                {symbol} 实盘开仓决策诊断流程图
              </h3>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border ${
                  decisionFlow.blockingStepId === null
                    ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                }`}
              >
                {decisionFlow.blockingStepId === null ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : (
                  <ShieldAlert className="w-3 h-3" />
                )}
                <span>{decisionFlow.headline}</span>
              </span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              当前判断依据：{decisionFlow.blockingReason}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums shrink-0">
            <span className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
              方向判定: <strong className="text-white">{decisionFlow.directionLabel}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
              AI 门槛:{' '}
              <strong className="text-amber-400">{(decisionFlow.effectiveThreshold * 100).toFixed(1)}%</strong>
              <span className="text-slate-500 ml-1">
                (OOS {(decisionFlow.baseThreshold * 100).toFixed(1)}% · {decisionFlow.thresholdAdjustmentLabel})
              </span>
            </span>
          </div>
        </div>

        {/* 6 关串联决策流 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2.5">
          {decisionFlow.steps.map((step, idx) => {
            const isBlocked = step.status === 'blocked';
            const isPassed = step.status === 'passed';
            return (
              <div key={step.id} className="relative flex items-stretch gap-1.5">
                <div
                  className={`flex-1 p-3 rounded-lg border flex flex-col justify-between gap-2 font-mono tabular-nums ${
                    isPassed
                      ? 'bg-emerald-500/5 border-emerald-500/30'
                      : isBlocked
                        ? 'bg-rose-500/10 border-rose-500/40'
                        : 'bg-slate-950 border-slate-800/80'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1.5 mb-1.5">
                      <span className="text-[10px] text-slate-500">STEP {step.order}</span>
                      <span
                        className={`inline-flex items-center gap-1 text-[10px] font-semibold ${
                          isPassed
                            ? 'text-emerald-400'
                            : isBlocked
                              ? 'text-rose-400'
                              : 'text-slate-400'
                        }`}
                      >
                        {renderStepIcon(step.status)}
                        <span>{step.statusLabel}</span>
                      </span>
                    </div>
                    <div className="text-xs font-sans font-semibold text-white mb-2">
                      {step.title}
                    </div>
                    <div className="space-y-1 text-[11px]">
                      <div className="flex items-center justify-between gap-1 text-slate-400">
                        <span>当前</span>
                        <span
                          className={`font-semibold text-right ${
                            isPassed ? 'text-emerald-300' : isBlocked ? 'text-rose-300' : 'text-slate-200'
                          }`}
                        >
                          {step.currentValue}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1 text-slate-500">
                        <span>门槛</span>
                        <span className="text-right text-slate-300">{step.thresholdValue}</span>
                      </div>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-slate-800/80 text-[10px] font-sans text-slate-400 leading-snug">
                    {step.detail}
                  </div>
                </div>
                {idx < decisionFlow.steps.length - 1 && (
                  <div className="hidden xl:flex items-center justify-center text-slate-600 shrink-0" aria-hidden="true">
                    <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 最新 K 线核心特征 vs effectiveConfig 明细对照 */}
        <div className="pt-2 border-t border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 text-[11px]">
            <span className="text-slate-400 font-medium">
              最新 K 线特征值 vs <span className="font-mono text-slate-300">effectiveConfig</span> 入场门槛明细
            </span>
            <span className="font-mono text-slate-500">{decisionFlow.dataSourceLabel}</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-2 font-mono tabular-nums text-[11px]">
            {decisionFlow.featureDiagnostics.map((item) => (
              <div
                key={item.key}
                className={`px-2.5 py-2 rounded-lg border ${
                  item.status === 'ok'
                    ? 'bg-emerald-500/5 border-emerald-500/25'
                    : item.status === 'fail'
                      ? 'bg-rose-500/10 border-rose-500/35'
                      : 'bg-slate-950 border-slate-800'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[10px] text-slate-400 mb-0.5">
                  <span className="truncate" title={item.label}>{item.label.split(' ')[0]}</span>
                  <span
                    className={
                      item.status === 'ok'
                        ? 'text-emerald-400'
                        : item.status === 'fail'
                          ? 'text-rose-400'
                          : 'text-slate-400'
                    }
                  >
                    {item.statusText}
                  </span>
                </div>
                <div className="text-xs font-bold text-white truncate">{item.currentValue}</div>
                <div className="text-[10px] text-slate-500 mt-0.5 truncate" title={`${item.role}: ${item.requirement}`}>
                  {item.requirement}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Main Grid: Signal Decision + Radar & Order Specification */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: AI Signal & Pattern Recognition Inspector */}
        <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-400" />
                <span>{symbol} 实时多引擎形态量化诊断</span>
              </h3>
              <span className="text-xs font-mono text-amber-300">状态: {regimeLabel}</span>
            </div>

            {/* Diagnostic Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4 font-mono tabular-nums text-xs">
              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-slate-500 mb-1">当前回撤深度 (Fib)</div>
                <div className={`text-base font-bold ${isGoldenPocket ? 'text-amber-400' : 'text-slate-200'}`}>
                  {fibR.toFixed(3)}
                </div>
                <div className="text-[10px] text-slate-500 mt-1">
                  {isGoldenPocket ? '黄金口袋 (0.5~0.618)' : inFibZone ? `入局区 [${activeParams.fibMin.toFixed(3)}~${activeParams.fibMax.toFixed(3)}]` : '暂未入局'}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-slate-500 mb-1">K线探针反转度</div>
                <div className="text-base font-bold text-slate-200">
                  {((activeWave?.direction === 1 ? latestFeature.lowerWick : latestFeature.upperWick) * 100).toFixed(1)}%
                </div>
                <div className="text-[10px] text-slate-500 mt-1">
                  影线占比 &gt; 34% 且不逆实体判定为针
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-slate-500 mb-1">大周期趋势 (EMA50/200)</div>
                <div className={`text-base font-bold ${latestFeature.ema200Dist > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {latestFeature.ema200Dist > 0 ? '多头势 (+)' : '空头势 (-)'}
                </div>
                <div className="text-[10px] text-slate-500 mt-1">
                  偏离 {latestFeature.ema200Dist.toFixed(1)}x ATR
                </div>
              </div>
            </div>

            <div className="px-3 py-2 mb-4 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono tabular-nums text-slate-300 flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-400">当前自适应生效参数:</span>
              <span>
                波段&ge;{activeParams.microMinWaveAtr.toFixed(2)}ATR · SL={slFib.toFixed(2)}+{slBuf.toFixed(2)}ATR · TP={activeParams.tpFibExt.toFixed(2)} · RRR&ge;{activeParams.minRrr.toFixed(2)}
              </span>
            </div>

            {/* AI Probability Gauge & Verdict */}
            <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="text-slate-400 font-medium">AI 模型预测形态胜率 (P_Win)</span>
                <span className="font-mono text-white font-bold">{(displayAiProb * 100).toFixed(1)}%</span>
              </div>
              <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden mb-3">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    isApproved ? 'bg-gradient-to-r from-amber-500 to-emerald-400' : 'bg-slate-600'
                  }`}
                  style={{ width: `${Math.min(100, displayAiProb * 100)}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                <span>
                  动态自适应门槛: <strong className="text-amber-300">{(effectiveThresholdVal * 100).toFixed(1)}%</strong>
                  <span className="text-slate-500 ml-1">(OOS基准 {(baseThresholdVal * 100).toFixed(1)}%)</span>
                </span>
                <span className={isApproved ? 'text-emerald-400 font-bold' : 'text-slate-500'}>
                  {isApproved ? '决策: 允许执行开仓' : '决策: 未达动态门槛/待形态, 滤除观望'}
                </span>
              </div>
            </div>
          </div>

          <div className="pt-4 mt-4 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span>RSI: <strong className="text-slate-300 font-mono">{latestFeature.rsi.toFixed(1)}</strong></span>
            <span>ADX: <strong className="text-slate-300 font-mono">{latestFeature.adx.toFixed(1)}</strong></span>
            <span>盘口时段: <strong className="text-slate-300 font-mono">UTC {new Date(latestCandle.timestamp).getUTCHours()}:00</strong></span>
          </div>
        </div>

        {/* Right: Bracket Order Plan & Execution Sizing */}
        <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Target className="w-4 h-4 text-emerald-400" />
                <span>币安 {symbol} {config.useMakerEntry ? '限价挂单' : '市价开单'}与风控方案</span>
              </h3>
              <span className="text-xs font-mono text-amber-400">
                {config.useMakerEntry ? '限价 Maker 0.02%' : '市价 Taker 0.05%'}
              </span>
            </div>

            {/* Price Targets */}
            <div className="space-y-3 font-mono text-xs mb-5">
              <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                <span className="text-slate-400">
                  {config.useMakerEntry ? '限价入场价格 (Limit)' : '预估市价入场 (Market)'}
                </span>
                <span className="text-sm font-bold text-white">{formatSymbolPrice(estEntry)}</span>
              </div>

              <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-rose-500/20">
                <div className="flex items-center gap-1.5">
                  <span className="text-rose-400">防扫损止损 (SL {slFib.toFixed(2)}x)</span>
                  <span className="text-[10px] text-slate-500">(+{slBuf.toFixed(2)} ATR缓冲)</span>
                </div>
                <span className="text-sm font-bold text-rose-400">{estSl > 0 ? formatSymbolPrice(estSl) : '--'}</span>
              </div>

              <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-emerald-500/20">
                <div className="flex items-center gap-1.5">
                  <span className="text-emerald-400">结构止盈 (TP {activeParams.tpFibExt.toFixed(3)})</span>
                  <span className="text-[10px] text-slate-500">({activeParams.tpFibExt > 0 ? '趋势扩展止盈' : '前高/前低极值位'})</span>
                </div>
                <span className="text-sm font-bold text-emerald-400">{estTp > 0 ? formatSymbolPrice(estTp) : '--'}</span>
              </div>
            </div>

            {/* Position Sizing Calculation */}
            <div className="p-3.5 bg-slate-950 rounded-lg border border-slate-800 font-mono text-xs space-y-2">
              <div className="flex items-center justify-between text-slate-400">
                <span>
                  {liveAccountEquity !== null ? '总权益动态配额上限' : '按总金额保证金配额上限'} ({effectiveMaxSlots}槽位)
                </span>
                <span className="text-sky-300 font-semibold">
                  ${perTradeMarginCap.toFixed(2)} / ${effectiveEquity.toFixed(0)} USDT
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>以损定仓 ({(config.riskPerTrade * 100).toFixed(1)}% 风险)</span>
                <span className="text-white">${(effectiveEquity * config.riskPerTrade).toFixed(2)} USDT</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>推荐下单张数 (Qty)</span>
                <span className="text-amber-400 font-bold">{suggestedQty > 0 ? suggestedQty.toFixed(3) : '0.000'} {assetUnit}</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>
                  预计占用保证金 ({config.maxLeverage}x)
                  {clippedByBudget ? ' · 已按总金额配额调仓' : clippedByMargin ? ' · 已按可用余额降仓' : ''}
                </span>
                <span className="text-slate-200">${marginRequired.toFixed(2)} USDT</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>结构风险收益比 (RRR)</span>
                <span className="text-emerald-400 font-bold">{estRrr > 0 ? estRrr.toFixed(2) : '--'} : 1</span>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 font-mono">
            <span>风控策略: {triOverview.trailingPlanLabel}</span>
            <span>
              超时强平: {config.timeframeMode === '15m' ? '12小时 (48根15m)' : '8小时 (96根5m)'}
            </span>
          </div>
        </div>
      </div>

      {/* 最新触发信号记录（基于 botState 实时数据展示持仓状态与最近开仓流水） */}
      <section
        aria-label="最新触发信号记录"
        className="p-5 bg-slate-900 border border-slate-800 rounded-xl space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="flex flex-wrap items-center gap-2.5">
            <Activity className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-white">最新触发信号记录</h3>
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                livePosition.hasPos || hasAnyFilledOrSignal
                  ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                  : 'bg-slate-800 text-slate-400 border-slate-700'
              }`}
            >
              {livePosition.hasPos
                ? `${assetUnit} 实时持仓交易中`
                : hasAnyFilledOrSignal
                  ? '存在近期信号触发'
                  : '暂无实盘交易触发'}
            </span>

            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono">
              <button
                type="button"
                onClick={() => setRecordScope('all')}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  recordScope === 'all' ? 'bg-slate-800 text-amber-300 font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                全部监控币种
              </button>
              <button
                type="button"
                onClick={() => setRecordScope('current')}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  recordScope === 'current' ? 'bg-slate-800 text-amber-300 font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                仅看 {symbol}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
            <Bot className="w-3.5 h-3.5 text-amber-400" />
            <span>
              {botState?.botProcessActive
                ? `xau-bot 在线 · ${botState.mode === 'live' ? '真实实盘' : '模拟盘'}`
                : '等待 xau-bot 状态上报'}
            </span>
          </div>
        </div>

        {/* 当前持仓状态卡片 + 最新 5m 扫描结论 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-xs">
          <div
            className={`p-3.5 rounded-lg border flex items-center justify-between gap-3 ${
              livePosition.hasPos
                ? livePosition.side?.toLowerCase() === 'long'
                  ? 'bg-emerald-500/10 border-emerald-500/30'
                  : 'bg-rose-500/10 border-rose-500/30'
                : 'bg-slate-950 border-slate-800'
            }`}
          >
            <div>
              <div className="text-[11px] text-slate-400 mb-1">{symbol} 当前实盘持仓状态</div>
              {livePosition.hasPos ? (
                <div className="text-sm font-bold text-white flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className={livePosition.side?.toLowerCase() === 'long' ? 'text-emerald-400' : 'text-rose-400'}>
                    {livePosition.side?.toLowerCase() === 'long' ? '做多 (LONG)' : '做空 (SHORT)'}
                  </span>
                  <span>{livePosition.contracts.toFixed(3)} {assetUnit}</span>
                  <span className="text-slate-400 text-xs">@ {formatSymbolPrice(livePosition.entryPrice)}</span>
                </div>
              ) : (
                <div className="text-sm font-semibold text-slate-300 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-slate-500" />
                  <span>{assetUnit} 当前空仓观望（未持有合约仓位）</span>
                </div>
              )}
            </div>

            {livePosition.hasPos && (
              <div className="text-right shrink-0">
                <div className="text-[11px] text-slate-400 mb-0.5">当前未实现盈亏</div>
                <div
                  className={`text-sm font-bold ${
                    livePosition.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {livePosition.pnl >= 0 ? '+' : ''}
                  {livePosition.pnl.toFixed(2)} USDT
                </div>
              </div>
            )}
          </div>

          <div className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 flex flex-col justify-center">
            <div className="text-[11px] text-slate-400 mb-1">{symbol} 最新 5 分钟收盘扫描结论</div>
            <div className="text-xs text-slate-200 leading-relaxed">
              {symSlice?.lastBar?.decisionSummary || `尚未接收到 ${symbol} 收盘扫描快照`}
            </div>
          </div>
        </div>

        {/* 最近几次实盘开仓 / 信号触发流水表 */}
        {liveTriggerRecords.length === 0 ? (
          <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-400 text-center">
            当前暂无实盘开仓或信号触发记录。每当任一监控币种在 5 分钟收盘触发开仓、成交、AI 拦截或平仓时，将自动实时记录于此并同步推送至 Telegram。
          </div>
        ) : (
          <>
            {/* 移动端紧凑卡片列表 */}
            <div className="sm:hidden space-y-2.5 font-mono text-xs">
              {liveTriggerRecords.map((rec) => {
                const badge = getRecordBadge(rec.type);
                return (
                  <div key={rec.id} className="p-3 rounded-lg border border-slate-800 bg-slate-950 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="px-1.5 py-0.5 rounded text-[11px] bg-slate-800 text-amber-300 border border-slate-700">
                          {rec.symbol}
                        </span>
                        <span className={`px-2 py-0.5 rounded text-[11px] border ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {rec.direction === 'LONG' ? (
                          <span className="text-emerald-400 font-semibold">做多 LONG</span>
                        ) : rec.direction === 'SHORT' ? (
                          <span className="text-rose-400 font-semibold">做空 SHORT</span>
                        ) : null}
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {new Date(rec.timestamp).toLocaleString([], {
                          month: '2-digit',
                          day: '2-digit',
                          hour12: false,
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <span className="text-slate-500 block">入场价</span>
                        <span className="text-white font-semibold">
                          {formatSymbolPrice(rec.entryPrice)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">止损 SL</span>
                        <span className="text-rose-400">
                          {formatSymbolPrice(rec.slPrice)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">止盈 TP</span>
                        <span className="text-emerald-400">
                          {formatSymbolPrice(rec.tpPrice)}
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-300 leading-relaxed break-words">
                      {rec.detail}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 桌面端表格视图 */}
            <div className="hidden sm:block overflow-x-auto rounded-lg border border-slate-800 bg-slate-950">
              <table className="w-full text-left border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400 bg-slate-900/60">
                    <th className="py-2.5 px-3">触发时间</th>
                    <th className="py-2.5 px-3">标的</th>
                    <th className="py-2.5 px-3">事件类型</th>
                    <th className="py-2.5 px-3">开仓方向</th>
                    <th className="py-2.5 px-3">入场价</th>
                    <th className="py-2.5 px-3">止损位 (SL)</th>
                    <th className="py-2.5 px-3">止盈位 (TP)</th>
                    <th className="py-2.5 px-3">实盘详情</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {liveTriggerRecords.map((rec) => {
                    const badge = getRecordBadge(rec.type);
                    return (
                      <tr key={rec.id} className="hover:bg-slate-900/50 transition-colors">
                        <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                          {new Date(rec.timestamp).toLocaleString([], {
                            month: '2-digit',
                            day: '2-digit',
                            hour12: false,
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded text-[11px] bg-slate-800 text-amber-300 border border-slate-700">
                            {rec.symbol}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded text-[11px] border ${badge.cls}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap font-semibold">
                          {rec.direction === 'LONG' ? (
                            <span className="text-emerald-400">做多 LONG</span>
                          ) : rec.direction === 'SHORT' ? (
                            <span className="text-rose-400">做空 SHORT</span>
                          ) : (
                            <span className="text-slate-500">--</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-white font-semibold whitespace-nowrap">
                          {formatSymbolPrice(rec.entryPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-rose-400 whitespace-nowrap">
                          {formatSymbolPrice(rec.slPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-emerald-400 whitespace-nowrap">
                          {formatSymbolPrice(rec.tpPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300 max-w-xs truncate" title={rec.detail}>
                          {rec.detail}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
