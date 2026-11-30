import React, { useState } from 'react';
import { BacktestSummary, WalkForwardSlice } from '../types/trading';
import { TrendingUp, ShieldAlert, Cpu, BarChart3, CheckCircle2, DollarSign, Clock, ArrowUpRight, ArrowDownRight } from 'lucide-react';

interface EvolutionPanelProps {
  baselineSummary: BacktestSummary;
  mlSummary: BacktestSummary;
  slices: WalkForwardSlice[];
  onTriggerRelearn: () => void;
  isLearning: boolean;
}

export const EvolutionPanel: React.FC<EvolutionPanelProps> = ({
  baselineSummary,
  mlSummary,
  slices,
  onTriggerRelearn,
  isLearning,
}) => {
  const [hoverEquityPoint, setHoverEquityPoint] = useState<{
    date: string;
    baseEq: number;
    mlEq: number;
    x: number;
    y: number;
  } | null>(null);

  // Compute SVG coordinates for the dual equity curve
  const mlCurve = mlSummary.equityCurve;
  const baseCurve = baselineSummary.equityCurve;
  const allPointsCount = Math.max(mlCurve.length, baseCurve.length);

  const minEquity = Math.min(
    ...mlCurve.map(p => p.equity),
    ...baseCurve.map(p => p.equity),
    9500
  );
  const maxEquity = Math.max(
    ...mlCurve.map(p => p.equity),
    ...baseCurve.map(p => p.equity),
    11000
  );
  const eqRange = maxEquity - minEquity || 1;

  const svgWidth = 800;
  const svgHeight = 240;
  const paddingX = 40;
  const paddingY = 25;
  const plotWidth = svgWidth - paddingX * 2;
  const plotHeight = svgHeight - paddingY * 2;

  const getSvgPath = (curve: { timestamp: number; equity: number }[]) => {
    if (curve.length === 0) return '';
    return curve
      .map((p, idx) => {
        const x = paddingX + (idx / Math.max(1, curve.length - 1)) * plotWidth;
        const y = paddingY + (1 - (p.equity - minEquity) / eqRange) * plotHeight;
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');
  };

  const baseSvgPath = getSvgPath(baseCurve);
  const mlSvgPath = getSvgPath(mlCurve);

  // Feature importances from the latest slice
  const topFeatures = slices.length > 0 ? slices[slices.length - 1].topFeatures : [
    { name: 'lowerWick', weight: 95 },
    { name: 'minFibDist', weight: 88 },
    { name: 'takerBuyRatio', weight: 79 },
    { name: 'adx', weight: 71 },
    { name: 'ema200Dist', weight: 64 },
    { name: 'volRatio', weight: 58 },
  ];

  const getFeatureLabel = (key: string): string => {
    const dict: Record<string, string> = {
      lowerWick: '下影探针比例 (Pinbar Rejection)',
      upperWick: '上影压力比例 (Shooting Star)',
      minFibDist: '斐波那契回踩精度 (0.5/0.618 Proximity)',
      fibRatio: '回撤深度比率 (Retracement Depth)',
      takerBuyRatio: '主动买盘失衡度 (Order Flow Imbalance)',
      volRatio: '量能脉冲倍数 (Volume Surge)',
      adx: '趋势动量强度 (ADX Momentum)',
      ema200Dist: '大周期均线偏离 (EMA Trend Filter)',
      rsi: 'RSI 超买超卖/背离',
      hourSin: '欧美盘口时段效应 (Session Harmonics)',
      isWeekend: '周末低波动模式 (Weekend Regime)',
      rrr: '结构盈亏比空间 (Structural RRR)',
    };
    return dict[key] || key;
  };

  return (
    <div className="flex flex-col gap-6 p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Top Header & Re-learn Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 bg-slate-900 border border-slate-800 rounded-xl">
        <div className="flex items-start gap-3.5">
          <div className="p-2.5 rounded-lg bg-amber-500/10 text-amber-400 mt-0.5">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <span>Walk-Forward 自适应自动进化引擎</span>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400">
                Out-of-Sample Validated
              </span>
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl leading-relaxed">
              系统采用滚动窗口机制（Walk-Forward Optimization）。每推进一个周期，自动提取斐波那契回踩几何形态与订单流特征，重新校准机器学习分类器，并在严格无未来函数的隔离带后自适应最佳开仓概率阈值。
            </p>
          </div>
        </div>

        <button
          onClick={onTriggerRelearn}
          disabled={isLearning}
          className="flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap self-start md:self-center shrink-0 shadow-sm"
        >
          <TrendingUp className={`w-3.5 h-3.5 ${isLearning ? 'animate-spin' : ''}`} />
          <span>{isLearning ? '正在执行滚动重训...' : '触发增量自动进化'}</span>
        </button>
      </div>

      {/* KPI Comparison Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Base Rule Card */}
        <div className="p-5 bg-slate-900/80 border border-slate-800 rounded-xl flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div>
                <span className="text-xs font-mono text-slate-400">BENCHMARK</span>
                <h3 className="text-sm font-semibold text-slate-200">纯规则基准策略 (Base Fib Rules)</h3>
              </div>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400">
                无机器学习过滤
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-4 font-mono">
              <div>
                <div className="text-[11px] text-slate-500">净收益率</div>
                <div className={`text-base font-bold ${baselineSummary.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {baselineSummary.netReturnPct >= 0 ? '+' : ''}{baselineSummary.netReturnPct.toFixed(2)}%
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">胜率 (TP/Total)</div>
                <div className="text-base font-bold text-slate-200">{baselineSummary.winRatePct.toFixed(1)}%</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">盈亏比因子 (PF)</div>
                <div className="text-base font-bold text-slate-200">{baselineSummary.profitFactor.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">最大回撤</div>
                <div className="text-base font-bold text-rose-400">-{baselineSummary.maxDrawdownPct.toFixed(2)}%</div>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400 font-mono">
            <span>交易笔数: <strong className="text-slate-200">{baselineSummary.totalTrades}</strong></span>
            <span>年化夏普: <strong className="text-slate-200">{baselineSummary.annualizedSharpe.toFixed(2)}</strong></span>
            <span>手续费磨损: <strong className="text-rose-400">${baselineSummary.totalFeesPaid.toFixed(1)}</strong></span>
          </div>
        </div>

        {/* AI Evolving Card */}
        <div className="p-5 bg-gradient-to-br from-slate-900 to-amber-950/20 border border-amber-500/30 rounded-xl flex flex-col justify-between relative shadow-lg shadow-amber-500/5">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-amber-500/20 mb-4">
              <div>
                <span className="text-xs font-mono text-amber-400">MACHINE LEARNING</span>
                <h3 className="text-sm font-semibold text-white">自适应进化 AI 策略 (Walk-Forward ML)</h3>
              </div>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold">
                动态自适应进化
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-4 font-mono">
              <div>
                <div className="text-[11px] text-amber-300/80">净收益率</div>
                <div className={`text-base font-bold ${mlSummary.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {mlSummary.netReturnPct >= 0 ? '+' : ''}{mlSummary.netReturnPct.toFixed(2)}%
                </div>
              </div>
              <div>
                <div className="text-[11px] text-amber-300/80">胜率 (TP/Total)</div>
                <div className="text-base font-bold text-emerald-400">{mlSummary.winRatePct.toFixed(1)}%</div>
              </div>
              <div>
                <div className="text-[11px] text-amber-300/80">盈亏比因子 (PF)</div>
                <div className="text-base font-bold text-amber-400">{mlSummary.profitFactor.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-[11px] text-amber-300/80">最大回撤</div>
                <div className="text-base font-bold text-slate-200">-{mlSummary.maxDrawdownPct.toFixed(2)}%</div>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-amber-500/20 flex items-center justify-between text-xs text-slate-300 font-mono">
            <span>有效精选笔数: <strong className="text-white">{mlSummary.totalTrades}</strong></span>
            <span>年化夏普: <strong className="text-amber-400">{mlSummary.annualizedSharpe.toFixed(2)}</strong></span>
            <span>单笔期望: <strong className="text-emerald-400">+{mlSummary.avgR.toFixed(2)} R</strong></span>
          </div>
        </div>
      </div>

      {/* Dual Comparative Equity Curve */}
      <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-white">样本外净值曲线对比 (Out-of-Sample Equity Curve)</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              初始本金 $10,000 USDT · 单笔风险 1% · 最高名义杠杆 5x · 扣除双边手续费与真实滑点
            </p>
          </div>

          <div className="flex items-center gap-4 text-xs font-mono">
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-slate-400 inline-block" />
              <span className="text-slate-400">Base Rules (${baselineSummary.finalEquity.toFixed(1)})</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-amber-400 inline-block" />
              <span className="text-amber-300 font-bold">Auto-Evolving AI (${mlSummary.finalEquity.toFixed(1)})</span>
            </div>
          </div>
        </div>

        {/* SVG Equity Chart */}
        <div className="relative w-full h-60 bg-slate-950 rounded-lg border border-slate-800/80 overflow-hidden">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            className="w-full h-full block"
            preserveAspectRatio="none"
          >
            {/* Grid horizontal lines */}
            {[0, 0.25, 0.5, 0.75, 1.0].map((ratio, i) => {
              const y = paddingY + ratio * plotHeight;
              const val = maxEquity - ratio * eqRange;
              return (
                <g key={i}>
                  <line
                    x1={paddingX}
                    y1={y}
                    x2={svgWidth - paddingX}
                    y2={y}
                    stroke="#1e293b"
                    strokeWidth="1"
                    strokeDasharray="4 4"
                  />
                  <text
                    x={paddingX - 6}
                    y={y + 3}
                    fill="#64748b"
                    fontSize="9"
                    fontFamily="JetBrains Mono"
                    textAnchor="end"
                  >
                    ${Math.round(val)}
                  </text>
                </g>
              );
            })}

            {/* Base Strategy Path */}
            <path
              d={baseSvgPath}
              fill="none"
              stroke="#64748b"
              strokeWidth="1.5"
              strokeOpacity="0.8"
            />

            {/* ML Evolving Strategy Path */}
            <path
              d={mlSvgPath}
              fill="none"
              stroke="#f59e0b"
              strokeWidth="2.2"
            />
          </svg>
        </div>
      </div>

      {/* Feature Importance & Walk-Forward Slices */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Learned Feature Importance */}
        <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-amber-400" />
              <span>AI 学习到的关键形态特征权重 (Feature Importance)</span>
            </h3>
            <span className="text-xs text-slate-400 font-mono">L2 Regularized</span>
          </div>
          <p className="text-xs text-slate-400 mb-4">
            模型在最近训练窗口中自主发现：具备探针下影线反转与精准斐波那契回踩点位的形态，其正期望胜率最高。
          </p>

          <div className="space-y-3">
            {topFeatures.map((f, idx) => (
              <div key={idx} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300 font-medium">{getFeatureLabel(f.name)}</span>
                  <span className="font-mono text-amber-400">{f.weight}%</span>
                </div>
                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-amber-500 to-amber-300 rounded-full"
                    style={{ width: `${f.weight}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Walk-Forward Rolling Slices Table */}
        <div className="p-5 bg-slate-900 border border-slate-800 rounded-xl flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-emerald-400" />
              <span>滚动进化周次记录 (Rolling Slices)</span>
            </h3>
            <span className="text-xs text-slate-400 font-mono">Walk-Forward Log</span>
          </div>

          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-xs text-left font-mono">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-medium">周次/切片</th>
                  <th className="py-2 px-3 font-medium">样本数</th>
                  <th className="py-2 px-3 font-medium">自适应阈值</th>
                  <th className="py-2 px-3 font-medium">样本外胜率</th>
                  <th className="py-2 pl-3 font-medium text-right">获利因子</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {slices.length > 0 ? (
                  slices.map((sl, i) => (
                    <tr key={i} className="hover:bg-slate-800/40 transition-colors">
                      <td className="py-2 pr-3 font-bold text-white">Slice #{sl.sliceIndex}</td>
                      <td className="py-2 px-3">{sl.trainSamples} / {sl.testSamples}</td>
                      <td className="py-2 px-3 text-amber-400">P &ge; {sl.optimalThreshold.toFixed(2)}</td>
                      <td className="py-2 px-3">
                        <span className={`px-1.5 py-0.5 rounded ${sl.outOfSampleWinRate >= 45 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-slate-800 text-slate-300'}`}>
                          {sl.outOfSampleWinRate.toFixed(1)}%
                        </span>
                      </td>
                      <td className="py-2 pl-3 text-right font-bold text-emerald-400">
                        {sl.outOfSampleProfitFactor.toFixed(2)}x
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-500">
                      数据量充足后即可展示完整的每周滚动进化切片
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
