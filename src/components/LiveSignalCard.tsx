import React from 'react';
import { Candle, CandleFeatures, Signal, StrategyConfig, ZigZagWave } from '../types/trading';
import { computeFibLevels } from '../engine/fibonacciEngine';
import { ShieldCheck, Target, AlertTriangle, ArrowRight, TrendingUp, TrendingDown, Layers, Zap } from 'lucide-react';

interface LiveSignalCardProps {
  latestCandle: Candle;
  latestFeature: CandleFeatures;
  activeWave: ZigZagWave | null;
  activeSignal: Signal | null;
  currentThreshold: number;
  config: StrategyConfig;
  accountEquity: number;
}

export const LiveSignalCard: React.FC<LiveSignalCardProps> = ({
  latestCandle,
  latestFeature,
  activeWave,
  activeSignal,
  currentThreshold,
  config,
  accountEquity,
}) => {
  const isUpBar = latestCandle.close >= latestCandle.open;
  const fibR = latestFeature.fibRatio;
  const inFibZone = fibR >= config.fibMin && fibR <= config.fibMax;
  const isGoldenPocket = fibR >= 0.50 && fibR <= 0.65;

  // Potential order calculation
  let estEntry = latestCandle.close;
  let estSl = 0;
  let estTp = 0;
  let estRrr = 0;
  let estRiskDist = 0;
  let suggestedQty = 0;
  let marginRequired = 0;

  if (activeWave) {
    const range = Math.abs(activeWave.endPrice - activeWave.startPrice);
    if (activeWave.direction === 1) {
      estSl = Math.round((activeWave.endPrice - config.slFibLevel * range - 0.2 * (latestFeature.atrPct * estEntry)) * 100) / 100;
      estTp = Math.round((activeWave.endPrice + config.tpFibExt * range) * 100) / 100;
      estRiskDist = estEntry - estSl;
      estRrr = (estTp - estEntry) / (estRiskDist || 1);
    } else {
      estSl = Math.round((activeWave.endPrice + config.slFibLevel * range + 0.2 * (latestFeature.atrPct * estEntry)) * 100) / 100;
      estTp = Math.round((activeWave.endPrice - config.tpFibExt * range) * 100) / 100;
      estRiskDist = estSl - estEntry;
      estRrr = (estEntry - estTp) / (estRiskDist || 1);
    }

    if (estRiskDist > 0) {
      const riskAmount = accountEquity * config.riskPerTrade;
      const rawQty = riskAmount / estRiskDist;
      const maxQty = (accountEquity * config.maxLeverage) / estEntry;
      suggestedQty = Math.floor(Math.min(rawQty, maxQty) * 1000) / 1000;
      marginRequired = (suggestedQty * estEntry) / config.maxLeverage;
    }
  }

  const aiProb = activeSignal ? activeSignal.mlProbability : 0.48;
  const isApproved = activeSignal ? activeSignal.mlApproved : aiProb >= currentThreshold;

  return (
    <div className="flex flex-col gap-6 p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Real-time Ticker & Wave State Header */}
      <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center font-bold text-xl">
            AU
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-white">Binance XAUUSDT USDS-M</h2>
              <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-slate-800 text-slate-300">
                5m Perpetual
              </span>
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-400 font-mono mt-1">
              <span>最新收盘: <strong className={isUpBar ? 'text-emerald-400' : 'text-rose-400'}>${latestCandle.close.toFixed(2)}</strong></span>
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
                锁定{activeWave.direction === 1 ? '多头' : '空头'}波段: ${activeWave.startPrice.toFixed(1)} &rarr; ${activeWave.endPrice.toFixed(1)} ({activeWave.heightAtr.toFixed(1)}x ATR)
              </span>
            </div>
          ) : (
            <div className="px-3 py-1.5 rounded-lg bg-slate-800/60 text-slate-400">
              等待高低点 ATR ZigZag 确认...
            </div>
          )}
        </div>
      </div>

      {/* Main Grid: Signal Decision + Radar & Order Specification */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: AI Signal & Pattern Recognition Inspector */}
        <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-400" />
                <span>实时斐波那契形态量化诊断</span>
              </h3>
              <span className="text-xs font-mono text-slate-400">5M Real-time</span>
            </div>

            {/* Diagnostic Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-5 font-mono text-xs">
              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-slate-500 mb-1">当前回撤深度 (Fib)</div>
                <div className={`text-base font-bold ${isGoldenPocket ? 'text-amber-400' : 'text-slate-200'}`}>
                  {fibR.toFixed(3)}
                </div>
                <div className="text-[10px] text-slate-500 mt-1">
                  {isGoldenPocket ? '黄金口袋 (0.5~0.618)' : inFibZone ? '回撤区间内' : '暂未入局'}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-slate-500 mb-1">K线探针反转度</div>
                <div className="text-base font-bold text-slate-200">
                  {((activeWave?.direction === 1 ? latestFeature.lowerWick : latestFeature.upperWick) * 100).toFixed(1)}%
                </div>
                <div className="text-[10px] text-slate-500 mt-1">
                  影线占比 &gt; 38% 判定为针
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                <div className="text-slate-500 mb-1">大周期趋势 (EMA200)</div>
                <div className={`text-base font-bold ${latestFeature.ema200Dist > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {latestFeature.ema200Dist > 0 ? '多头势 (+)' : '空头势 (-)'}
                </div>
                <div className="text-[10px] text-slate-500 mt-1">
                  偏离 {latestFeature.ema200Dist.toFixed(1)}x ATR
                </div>
              </div>
            </div>

            {/* AI Probability Gauge & Verdict */}
            <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="text-slate-400 font-medium">AI 模型预测形态胜率 (P_Win)</span>
                <span className="font-mono text-white font-bold">{(aiProb * 100).toFixed(1)}%</span>
              </div>
              <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden mb-3">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    isApproved ? 'bg-gradient-to-r from-amber-500 to-emerald-400' : 'bg-slate-600'
                  }`}
                  style={{ width: `${Math.min(100, aiProb * 100)}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>当前自适应进化门槛: <strong>{(currentThreshold * 100).toFixed(1)}%</strong></span>
                <span className={isApproved ? 'text-emerald-400 font-bold' : 'text-slate-500'}>
                  {isApproved ? '决策: 允许执行开仓' : '决策: 概率未达门槛, 滤除观望'}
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
                <span>币安合约限价挂单与风控方案 (Bracket Order Plan)</span>
              </h3>
              <span className="text-xs font-mono text-amber-400">Maker 0.02%</span>
            </div>

            {/* Price Targets */}
            <div className="space-y-3 font-mono text-xs mb-5">
              <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                <span className="text-slate-400">入场价格 (Limit Entry)</span>
                <span className="text-sm font-bold text-white">${estEntry.toFixed(2)}</span>
              </div>

              <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-rose-500/20">
                <div className="flex items-center gap-1.5">
                  <span className="text-rose-400">结构止损 (SL {config.slFibLevel.toFixed(3)})</span>
                  <span className="text-[10px] text-slate-500">(含0.20 ATR缓冲)</span>
                </div>
                <span className="text-sm font-bold text-rose-400">${estSl > 0 ? estSl.toFixed(2) : '--'}</span>
              </div>

              <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-emerald-500/20">
                <div className="flex items-center gap-1.5">
                  <span className="text-emerald-400">结构止盈 (TP {Math.abs(config.tpFibExt).toFixed(3)})</span>
                  <span className="text-[10px] text-slate-500">(前高/前低前方防滑点)</span>
                </div>
                <span className="text-sm font-bold text-emerald-400">${estTp > 0 ? estTp.toFixed(2) : '--'}</span>
              </div>
            </div>

            {/* Position Sizing Calculation */}
            <div className="p-3.5 bg-slate-950 rounded-lg border border-slate-800 font-mono text-xs space-y-2">
              <div className="flex items-center justify-between text-slate-400">
                <span>以损定仓 (1% 风险)</span>
                <span className="text-white">${(accountEquity * config.riskPerTrade).toFixed(2)} USDT</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>推荐下单张数 (Qty)</span>
                <span className="text-amber-400 font-bold">{suggestedQty > 0 ? suggestedQty.toFixed(3) : '0.000'} XAU</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>占用保证金 (5x 杠杆)</span>
                <span className="text-slate-200">${marginRequired.toFixed(2)} USDT</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>结构风险收益比 (RRR)</span>
                <span className="text-emerald-400 font-bold">{estRrr > 0 ? estRrr.toFixed(2) : '--'} : 1</span>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-500 font-mono">
            <span>Tick: 0.01 USDT · Step: 0.001 XAU</span>
            <span>超时强平: 6小时 (72根5m)</span>
          </div>
        </div>
      </div>
    </div>
  );
};
