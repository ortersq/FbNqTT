import React, { useState } from 'react';
import { Signal, BotLiveState, BotEvent, LiveClosedTradesResponse } from '../types/trading';
import { formatSymbolPrice, getAssetUnit } from '../engine/symbolUtils';
import { getEngineShortLabel } from '../engine/fibonacciEngine';
import {
  extractActiveLivePositions,
  extractActiveOpenOrders,
  filterLiveBotEvents,
  LiveOrderEventFilter,
  resolveMonitoredSymbolsFromBotState,
  summarizeLiveClosedPerformance,
} from '../engine/liveOrders';
import {
  Search,
  ArrowUpRight,
  ArrowDownRight,
  HelpCircle,
  ChevronDown,
  ChevronUp,
  Zap,
  Activity,
  CheckCircle2,
  RefreshCw,
  Layers,
  ShieldCheck,
  Clock,
  TrendingUp,
} from 'lucide-react';

interface TradeHistoryTableProps {
  symbol?: string;
  monitoredSymbols?: string[];
  signals: Signal[];
  botState?: BotLiveState | null;
  closedTradesData?: LiveClosedTradesResponse | null;
  closedTradesDays?: number;
  onChangeClosedTradesDays?: (days: number) => void;
  activeView?: 'backtest' | 'live';
  onViewChange?: (view: 'backtest' | 'live') => void;
  onRefreshBotState?: () => Promise<void> | void;
  onSelectSignal?: (signal: Signal) => void;
}

export const TradeHistoryTable: React.FC<TradeHistoryTableProps> = ({
  symbol = 'XAUUSDT',
  monitoredSymbols: propMonitoredSymbols,
  signals,
  botState,
  closedTradesData,
  closedTradesDays = 7,
  onChangeClosedTradesDays,
  activeView,
  onViewChange,
  onRefreshBotState,
  onSelectSignal,
}) => {
  const [internalTab, setInternalTab] = useState<'backtest' | 'live'>('backtest');
  const viewTab = activeView ?? internalTab;
  const setViewTab = (v: 'backtest' | 'live') => {
    setInternalTab(v);
    onViewChange?.(v);
  };

  // 回测筛选器状态
  const [backtestFilter, setBacktestFilter] = useState<'all' | 'ml_approved' | 'tp_only' | 'sl_only' | 'trail_only'>('all');
  const [backtestSearch, setBacktestSearch] = useState('');
  const [showGuide, setShowGuide] = useState(true);

  // 实盘流水筛选器状态
  const [liveSymbolFilter, setLiveSymbolFilter] = useState<string>('all');
  const [liveTypeFilter, setLiveTypeFilter] = useState<LiveOrderEventFilter>('all');
  const [liveSearch, setLiveSearch] = useState('');
  const [isRefreshingBot, setIsRefreshingBot] = useState(false);

  const handleRefreshLive = async () => {
    if (!onRefreshBotState) return;
    setIsRefreshingBot(true);
    try {
      await onRefreshBotState();
    } finally {
      setIsRefreshingBot(false);
    }
  };

  // 1. 回测数据计算
  const closedSignals = signals.filter(s => s.exitPrice !== undefined);
  const mlApprovedCount = closedSignals.filter(s => s.mlApproved).length;

  const filteredSignals = closedSignals.filter(s => {
    if (backtestFilter === 'ml_approved' && !s.mlApproved) return false;
    if (backtestFilter === 'tp_only' && s.exitReason !== 'TP') return false;
    if (backtestFilter === 'sl_only' && s.exitReason !== 'SL') return false;
    if (backtestFilter === 'trail_only' && s.exitReason !== 'TRAIL') return false;

    if (backtestSearch.trim()) {
      const q = backtestSearch.toLowerCase();
      const timeStr = new Date(s.timestamp).toLocaleString().toLowerCase();
      const dirStr = s.direction === 1 ? 'long 做多' : 'short 做空';
      const engineStr = getEngineShortLabel(s.strategyEngine).toLowerCase();
      if (
        !timeStr.includes(q) &&
        !dirStr.includes(q) &&
        !engineStr.includes(q) &&
        !(s.exitReason?.toLowerCase().includes(q) ?? false)
      ) {
        return false;
      }
    }
    return true;
  });

  // 2. 实盘持仓、交易所挂单与成交流水计算
  const liveEvents: BotEvent[] = botState?.recentEvents ?? [];
  const monitoredSymbols = resolveMonitoredSymbolsFromBotState(botState, propMonitoredSymbols);
  const allOpenOrders = extractActiveOpenOrders(botState, 'all');
  const activeLivePositions = extractActiveLivePositions(botState, allOpenOrders, monitoredSymbols);
  const filteredOpenOrders =
    liveSymbolFilter === 'all'
      ? allOpenOrders
      : allOpenOrders.filter(o => o.symbol === liveSymbolFilter.toUpperCase());
  const filteredLivePositions =
    liveSymbolFilter === 'all'
      ? activeLivePositions
      : activeLivePositions.filter(p => p.symbol === liveSymbolFilter.toUpperCase());
  const filteredLiveEvents = filterLiveBotEvents(botState, {
    symbolFilter: liveSymbolFilter,
    typeFilter: liveTypeFilter,
    searchQuery: liveSearch,
  });
  const { trades: closedLiveTrades, summary: livePerf } = summarizeLiveClosedPerformance(
    closedTradesData?.trades,
    botState,
    liveSymbolFilter
  );

  const getLiveBadgeStyle = (type: BotEvent['type'], title: string) => {
    if (type === 'order_filled') return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    if (type === 'position_closed') return 'bg-purple-500/20 text-purple-300 border-purple-500/40';
    if (type === 'order_placed' || type === 'signal') return 'bg-blue-500/20 text-blue-300 border-blue-500/40';
    if (type === 'order_canceled' || type === 'ai_rejected' || title.includes('清理') || title.includes('强撤')) {
      return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    }
    if (type === 'order_error') return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
    return 'bg-slate-800 text-slate-300 border-slate-700';
  };

  return (
    <div className="flex flex-col h-full p-4 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto gap-4">
      {/* 顶部主视图切换：策略历史回测 vs 实盘真实成交 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-1.5 bg-slate-900 border border-slate-800 rounded-xl">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewTab('backtest')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              viewTab === 'backtest'
                ? 'bg-amber-500 text-slate-950 shadow-md font-bold'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>策略历史回测模拟 ({closedSignals.length} 笔)</span>
          </button>

          <button
            type="button"
            onClick={() => setViewTab('live')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              viewTab === 'live'
                ? 'bg-emerald-500 text-slate-950 shadow-md font-bold'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            <Zap className="w-3.5 h-3.5" />
            <span>实盘真实开仓与订单记录 ({liveEvents.length} 条)</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400 px-2 font-mono">
          <div className="flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-emerald-400" />
            <span>
              实盘状态:{' '}
              <span className="text-white font-medium">
                {botState?.botProcessActive
                  ? `运行中 (${botState.mode === 'live' ? '真实实盘' : '模拟盘'})`
                  : botState?.updatedAt
                    ? '离线 / 待心跳'
                    : '等待 xau-bot 上报'}
              </span>
            </span>
            {botState?.updatedAt && (
              <span className="text-slate-500 hidden sm:inline">
                ({new Date(botState.updatedAt).toLocaleTimeString([], {
                  hour12: false,
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })})
              </span>
            )}
          </div>
          {onRefreshBotState && viewTab === 'live' && (
            <button
              type="button"
              onClick={handleRefreshLive}
              disabled={isRefreshingBot}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${isRefreshingBot ? 'animate-spin' : ''}`} />
              <span>{isRefreshingBot ? '同步中...' : '刷新实盘状态'}</span>
            </button>
          )}
        </div>
      </div>

      {/* ================= 视图 A: 策略历史回测模拟 ================= */}
      {viewTab === 'backtest' && (
        <div className="flex flex-col gap-4">
          {/* 友情提示：区分回测模拟与实盘真实成交 */}
          <div className="flex items-start sm:items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs">
            <div className="flex items-center gap-2 text-amber-300">
              <HelpCircle className="w-4 h-4 shrink-0" />
              <span>
                <strong className="font-semibold text-amber-200">当前处于【策略历史回测模拟器】</strong>
                ：此表展示基于历史 K 线切片的 Walk-Forward 模型复盘。若您要查看昨晚在币安的真实开仓成交（例如昨晚 21:05 的 BTC 真实买入单与撤单流水），请直接点击上方切换到
                <strong className="text-emerald-300 font-semibold cursor-pointer underline ml-1" onClick={() => setViewTab('live')}>
                  【实盘真实开仓与订单记录】
                </strong>
                。
              </span>
            </div>
            <button
              type="button"
              onClick={() => setViewTab('live')}
              className="shrink-0 px-2.5 py-1 rounded bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 font-medium transition-colors cursor-pointer"
            >
              看实盘订单 &rarr;
            </button>
          </div>

          {/* Header & Filter Toolbar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-white">{symbol} 历史策略回测明细</h2>
              <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                基于币安 {symbol} 真实历史 K 线回测 · 共 {closedSignals.length} 笔完整周期 · 单笔 1% 风险 · 已扣手续费与滑点
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setBacktestFilter('all')}
                  className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    backtestFilter === 'all' ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  全部信号 ({closedSignals.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBacktestFilter('ml_approved')}
                  className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    backtestFilter === 'ml_approved' ? 'bg-amber-500/20 text-amber-300 font-semibold' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  AI精选 ({mlApprovedCount})
                </button>
                <button
                  type="button"
                  onClick={() => setBacktestFilter('tp_only')}
                  className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    backtestFilter === 'tp_only' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  止盈单 (TP)
                </button>
                <button
                  type="button"
                  onClick={() => setBacktestFilter('trail_only')}
                  className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    backtestFilter === 'trail_only' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  追踪 (TRAIL)
                </button>
                <button
                  type="button"
                  onClick={() => setBacktestFilter('sl_only')}
                  className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    backtestFilter === 'sl_only' ? 'bg-rose-500/20 text-rose-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  止损单 (SL)
                </button>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
                <input
                  type="text"
                  aria-label="搜索回测交易时间或方向"
                  placeholder="搜索时间或方向..."
                  value={backtestSearch}
                  onChange={e => setBacktestSearch(e.target.value)}
                  className="pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 w-40 sm:w-44"
                />
              </div>
            </div>
          </div>

          {/* Plain-Language Guide Explaining What These Trades Are */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/80">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                <HelpCircle className="w-4 h-4 shrink-0" />
                <span>回测列表里的「AI精选」是什么？</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(v => !v)}
                aria-expanded={showGuide}
                className="flex items-center gap-1 text-xs text-slate-400 hover:text-white px-2 py-1 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{showGuide ? '收起说明' : '展开说明'}</span>
                {showGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>

            {showGuide && (
              <div className="p-4 space-y-3 text-xs leading-relaxed text-slate-300">
                <p>
                  <span className="font-semibold text-white">此表不是交易所账单，而是历史回测模拟器（Backtest）</span>
                  ——它是系统拉取<span className="text-amber-300 font-medium">币安最近真实的 {symbol} 5 分钟历史行情</span>后，把斐波那契策略和 AI 模型放到历史数据中滚动进化考一遍算出的理论交易，用来检验策略如果过去执行能赚多少。
                </p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-100">1. 全部信号 vs AI精选</div>
                    <p className="text-slate-400">
                      「全部信号」是所有满足形态的理论波段；「AI精选」是当时 AI 模型预测胜率达标放行的单，对比可直观看到 AI 成功过滤了多少低胜率的噪音亏损单。
                    </p>
                  </div>
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-100">2. 为什么昨晚实盘开单在这里找不到？</div>
                    <p className="text-slate-400">
                      因为这里是针对过去历史 K 线的静态切片回测；实盘机器人真实打给币安交易所的订单（含昨晚市价买入、挂止损止盈、撤单等）记录在顶部的<span className="text-emerald-300 font-medium cursor-pointer" onClick={() => setViewTab('live')}>【实盘真实开仓与订单记录】</span>中。
                    </p>
                  </div>
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-100">3. 点击任意行复盘定位</div>
                    <p className="text-slate-400">
                      点击下方任意一笔回测交易，会自动跳回 K 线图定位当时的入场点与斐波那契黄金分割位。
                    </p>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Mobile Card List */}
          <div className="md:hidden space-y-2.5">
            {filteredSignals.length > 0 ? (
              filteredSignals.map(sig => {
                const isLong = sig.direction === 1;
                const isTp = sig.exitReason === 'TP';
                const isSl = sig.exitReason === 'SL';
                const isTrail = sig.exitReason === 'TRAIL';
                const isWin = (sig.pnl ?? 0) > 0;
                const barMins = sig.timeframeLabel === '15m' ? 15 : 5;
                const reasonLabel = isTp
                  ? '止盈平仓 (TP)'
                  : isTrail
                    ? '追踪锁盈 (TRAIL)'
                    : isSl
                      ? '止损平仓 (SL)'
                      : '超时平仓 (TIMEOUT)';

                return (
                  <button
                    type="button"
                    key={sig.id}
                    onClick={() => onSelectSignal && onSelectSignal(sig)}
                    className="w-full text-left p-3.5 rounded-xl border border-slate-800 bg-slate-900 hover:bg-slate-800/70 transition-colors space-y-2 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                      <div className="flex items-center gap-1.5">
                        <span className={`inline-flex items-center gap-1 font-semibold ${isLong ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {isLong ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                          {isLong ? '做多 LONG' : '做空 SHORT'}
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-800 text-amber-300 border border-slate-700">
                          {getEngineShortLabel(sig.strategyEngine)}
                        </span>
                      </div>
                      <span className="text-slate-400">
                        {new Date(sig.timestamp).toLocaleDateString([], { month: '2-digit', day: '2-digit' })}{' '}
                        {new Date(sig.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span className={`font-bold ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {sig.pnl !== undefined ? `${sig.pnl >= 0 ? '+' : ''}$${sig.pnl.toFixed(2)}` : '--'}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums text-slate-300">
                      <div>
                        <span className="text-slate-500 block">入场 / 出场</span>
                        <span>{formatSymbolPrice(sig.entryPrice)} → {formatSymbolPrice(sig.exitPrice)}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">止损 / 止盈</span>
                        <span>{formatSymbolPrice(sig.slPrice, true)} / {formatSymbolPrice(sig.tpPrice, true)}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">AI胜率 / 结果</span>
                        <span className={sig.mlApproved ? 'text-amber-300' : 'text-slate-400'}>
                          {(sig.mlProbability * 100).toFixed(1)}% · {sig.pnlR !== undefined ? `${sig.pnlR >= 0 ? '+' : ''}${sig.pnlR.toFixed(2)}R` : '--'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-slate-800/80">
                      <span className={isTp ? 'text-emerald-400' : isTrail ? 'text-cyan-400' : isSl ? 'text-rose-400' : 'text-slate-400'}>
                        {reasonLabel} · {sig.mlApproved ? 'AI已放行' : 'AI已拦截'}
                      </span>
                      <span>
                        持仓 {sig.holdingBars ? `${Math.round(sig.holdingBars * barMins)}分` : '--'} · 点此看K线 &rarr;
                      </span>
                    </div>
                  </button>
                );
              })
            ) : (
              <div className="py-10 text-center text-xs text-slate-500 rounded-xl border border-slate-800 bg-slate-900">
                没有找到符合筛选条件的回测交易记录
              </div>
            )}
          </div>

          {/* Desktop Data Table */}
          <div className="hidden md:block flex-1 overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
            <table className="w-full text-xs text-left font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                  <th className="py-2.5 px-4 font-medium">开仓时间</th>
                  <th className="py-2.5 px-3 font-medium">策略引擎</th>
                  <th className="py-2.5 px-3 font-medium">方向</th>
                  <th className="py-2.5 px-3 font-medium">入场价</th>
                  <th className="py-2.5 px-3 font-medium">止损价 (SL)</th>
                  <th className="py-2.5 px-3 font-medium">止盈价 (TP)</th>
                  <th className="py-2.5 px-3 font-medium">出场价</th>
                  <th className="py-2.5 px-3 font-medium">平仓原因</th>
                  <th className="py-2.5 px-3 font-medium">持仓时长</th>
                  <th className="py-2.5 px-3 font-medium">AI 预测率</th>
                  <th className="py-2.5 px-3 font-medium">单笔 R</th>
                  <th className="py-2.5 px-4 font-medium text-right">模拟净盈亏 (USDT)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {filteredSignals.length > 0 ? (
                  filteredSignals.map(sig => {
                    const isLong = sig.direction === 1;
                    const isTp = sig.exitReason === 'TP';
                    const isSl = sig.exitReason === 'SL';
                    const isTrail = sig.exitReason === 'TRAIL';
                    const isWin = (sig.pnl ?? 0) > 0;
                    const barMins = sig.timeframeLabel === '15m' ? 15 : 5;

                    return (
                      <tr
                        key={sig.id}
                        onClick={() => onSelectSignal && onSelectSignal(sig)}
                        className="hover:bg-slate-800/40 transition-colors cursor-pointer"
                      >
                        <td className="py-2.5 px-4 text-slate-400 whitespace-nowrap">
                          {new Date(sig.timestamp).toLocaleDateString([], { month: '2-digit', day: '2-digit' })}{' '}
                          {new Date(sig.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded text-[11px] bg-slate-800 text-amber-300 border border-slate-700">
                            {getEngineShortLabel(sig.strategyEngine)}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 font-semibold ${isLong ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {isLong ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                            {isLong ? '做多 LONG' : '做空 SHORT'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-white font-medium">{formatSymbolPrice(sig.entryPrice)}</td>
                        <td className="py-2.5 px-3 text-rose-400">{formatSymbolPrice(sig.slPrice)}</td>
                        <td className="py-2.5 px-3 text-emerald-400">{formatSymbolPrice(sig.tpPrice)}</td>
                        <td className="py-2.5 px-3 text-slate-200">
                          {formatSymbolPrice(sig.exitPrice)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`text-xs font-semibold ${
                            isTp ? 'text-emerald-400' : isTrail ? 'text-cyan-400' : isSl ? 'text-rose-400' : 'text-slate-400'
                          }`}>
                            {sig.exitReason === 'TP'
                              ? '止盈 TP'
                              : sig.exitReason === 'TRAIL'
                                ? '追踪 TRAIL'
                                : sig.exitReason === 'SL'
                                  ? '止损 SL'
                                  : sig.exitReason === 'TIMEOUT'
                                    ? '超时 TIMEOUT'
                                    : '持仓中'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                          {sig.holdingBars ? `${Math.round(sig.holdingBars * barMins)}分 (${sig.holdingBars}K)` : '--'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`font-semibold ${sig.mlApproved ? 'text-amber-400' : 'text-slate-500'}`}>
                            {(sig.mlProbability * 100).toFixed(1)}% {sig.mlApproved ? '· 放行' : '· 拦截'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`font-bold ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {sig.pnlR !== undefined ? `${sig.pnlR >= 0 ? '+' : ''}${sig.pnlR.toFixed(2)}R` : '--'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <span className={`font-bold text-sm ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {sig.pnl !== undefined ? `${sig.pnl >= 0 ? '+' : ''}$${sig.pnl.toFixed(2)}` : '--'}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={12} className="py-10 text-center text-slate-500">
                      没有找到符合筛选条件的回测交易记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================= 视图 B: 实盘真实开仓与订单流水 ================= */}
      {viewTab === 'live' && (
        <div className="flex flex-col gap-4">
          {/* 实盘状态摘要栏 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-900 flex items-center justify-between gap-2">
              <div>
                <span className="text-xs text-slate-400 block">运行模式与守护进程</span>
                <span className="text-sm font-semibold text-white mt-0.5 inline-flex items-center gap-1.5">
                  <ShieldCheck className={`w-4 h-4 ${botState?.botProcessActive ? 'text-emerald-400' : 'text-amber-400'}`} />
                  {botState?.mode === 'live' ? '币安真实实盘 (Live)' : '币安模拟盘 (Demo)'}
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-mono border shrink-0 ${
                  botState?.botProcessActive
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                }`}
              >
                {botState?.botProcessActive ? '风控守护激活' : '待连接机器人'}
              </span>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-900 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs text-slate-400 block">当前各币种持仓状态</span>
                <div className="text-xs font-mono mt-1 flex flex-wrap gap-1.5">
                  {monitoredSymbols.map(sym => {
                    const symState = botState?.symbolStates?.[sym] ?? (botState?.symbol === sym ? botState : null);
                    const pos = symState?.position;
                    const hasPos = Boolean(pos?.hasPos);
                    return (
                      <span
                        key={sym}
                        className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-semibold border ${
                          hasPos
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                            : 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}
                      >
                        {sym}: {hasPos ? `${pos?.side} ${pos?.contracts}${getAssetUnit(sym)}` : '空仓安全'}
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-900 flex items-center justify-between gap-2">
              <div>
                <span className="text-xs text-slate-400 block">实盘持仓 / 活跃挂单 / 流水</span>
                <span className="text-base font-bold font-mono text-white mt-0.5 block tabular-nums">
                  {activeLivePositions.length} 持仓 · {allOpenOrders.length} 挂单 · {liveEvents.length} 流水
                </span>
              </div>
              <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-slate-800 text-slate-400 border border-slate-700 shrink-0">
                SSE + 轮询同步
              </span>
            </div>
          </div>

          {/* 当前实盘持仓与交易所活跃挂单区（直接读取 botState 持仓与 openOrders） */}
          <section
            aria-label="当前实盘持仓与交易所活跃挂单"
            className="rounded-xl border border-slate-800 bg-slate-900/90 overflow-hidden"
          >
            <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-950/50">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Clock className="w-3.5 h-3.5 text-emerald-400" />
                <span>当前实盘持仓与交易所挂单 ({filteredLivePositions.length} 笔持仓 / {filteredOpenOrders.length} 笔挂单)</span>
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                来源: xau-bot 实时同步交易所持仓与 Algo 止盈止损挂单
              </span>
            </div>

            {filteredLivePositions.length === 0 && filteredOpenOrders.length === 0 ? (
              <div className="px-4 py-4 text-xs text-slate-400 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span>
                  {botState?.botProcessActive
                    ? '当前筛选标的均为空仓，且交易所无活跃挂单（止损/止盈单均处于干净状态）。'
                    : '暂未同步到实盘机器人实时持仓快照，请确认服务器上的 xau-bot 已启动并点击右上角「刷新实盘状态」。'}
                </span>
              </div>
            ) : (
              <div className="p-3 sm:p-4 space-y-3">
                {filteredLivePositions.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {filteredLivePositions.map((pos) => {
                      const isLong = pos.side === 'long';
                      const isProfit = pos.pnl >= 0;
                      const unit = getAssetUnit(pos.symbol);
                      return (
                        <div
                          key={pos.symbol}
                          className={`p-3 rounded-lg border font-mono text-xs space-y-2 ${
                            isLong
                              ? 'bg-emerald-500/5 border-emerald-500/30'
                              : 'bg-rose-500/5 border-rose-500/30'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 font-semibold border border-slate-700">
                                {pos.symbol}
                              </span>
                              <span className={`font-bold ${isLong ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {isLong ? '多单 LONG' : '空单 SHORT'} · {pos.contracts} {unit}
                              </span>
                            </div>
                            <span className={`font-bold tabular-nums ${isProfit ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {isProfit ? '+' : ''}{pos.pnl.toFixed(2)} U
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 text-[11px] text-slate-300 pt-1 border-t border-slate-800/80">
                            <div>
                              <span className="text-slate-500 block">开仓均价</span>
                              <span>{formatSymbolPrice(pos.entryPrice)}</span>
                            </div>
                            <div>
                              <span className="text-slate-500 block">止损挂单 (SL)</span>
                              <span className="text-rose-400">{pos.slPrice ? formatSymbolPrice(pos.slPrice) : '--'}</span>
                            </div>
                            <div>
                              <span className="text-slate-500 block">止盈挂单 (TP)</span>
                              <span className="text-emerald-400">{pos.tpPrice ? formatSymbolPrice(pos.tpPrice) : '--'}</span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {filteredOpenOrders.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/60">
                    <table className="w-full text-xs text-left font-mono tabular-nums">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400 text-[11px]">
                          <th className="py-2 px-3 font-medium">标的</th>
                          <th className="py-2 px-3 font-medium">委托类型</th>
                          <th className="py-2 px-3 font-medium">方向</th>
                          <th className="py-2 px-3 font-medium">触发 / 委托价</th>
                          <th className="py-2 px-3 font-medium">数量</th>
                          <th className="py-2 px-3 font-medium text-right">订单 ID</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 text-slate-300">
                        {filteredOpenOrders.map((ord) => {
                          const effPrice = ord.stopPrice > 0 ? ord.stopPrice : ord.price;
                          const isBuy = ord.side.toLowerCase() === 'buy';
                          return (
                            <tr key={`${ord.symbol}-${ord.id}`} className="hover:bg-slate-800/40">
                              <td className="py-2 px-3 font-semibold text-amber-300">{ord.symbol}</td>
                              <td className="py-2 px-3">
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[11px]">
                                  {ord.type || (ord.isAlgo ? 'CONDITIONAL' : 'LIMIT')}
                                </span>
                                {ord.reduceOnly && (
                                  <span className="ml-1.5 text-[10px] text-sky-400">只减仓</span>
                                )}
                              </td>
                              <td className={`py-2 px-3 font-semibold ${isBuy ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {ord.side.toUpperCase() || '--'}
                              </td>
                              <td className="py-2 px-3 text-white">
                                {effPrice > 0 ? formatSymbolPrice(effPrice) : '--'}
                              </td>
                              <td className="py-2 px-3">
                                {ord.amount > 0 ? `${ord.amount} ${getAssetUnit(ord.symbol)}` : '--'}
                              </td>
                              <td className="py-2 px-3 text-right text-slate-400">{ord.id}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 实盘平仓盈亏归因与盈利诊断（自动联合币安账户已实现盈亏流水 + xau-bot 平仓记录） */}
          <section
            aria-label="实盘平仓盈亏归因与盈利诊断"
            className="rounded-xl border border-slate-800 bg-slate-900/90 overflow-hidden"
          >
            <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-950/50">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
                <span>实盘平仓盈亏归因与盈利诊断 (近 {closedTradesDays} 天 · {livePerf.totalTrades} 笔已平仓)</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onChangeClosedTradesDays && (
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px]">
                    {[1, 7, 30].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => onChangeClosedTradesDays(d)}
                        className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                          closedTradesDays === d
                            ? 'bg-amber-500 text-slate-950 font-bold'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        近{d}天
                      </button>
                    ))}
                  </div>
                )}
                <span className="text-[11px] font-mono text-slate-400">
                  {closedTradesData?.ok
                    ? '来源: 币安账户实际成交 + 机器人平仓归因'
                    : '来源: 机器人本地平仓事件'}
                </span>
              </div>
            </div>

            <div className="p-3 sm:p-4 space-y-3">
              {/* 核心盈利指标卡 */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 font-mono tabular-nums">
                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800">
                  <span className="text-[11px] text-slate-400 block">净已实现盈亏 (扣手续费后)</span>
                  <span
                    className={`text-base font-bold mt-0.5 block ${
                      livePerf.netPnl > 0
                        ? 'text-emerald-400'
                        : livePerf.netPnl < 0
                          ? 'text-rose-400'
                          : 'text-slate-200'
                    }`}
                  >
                    {livePerf.netPnl >= 0 ? '+' : ''}${livePerf.netPnl.toFixed(2)} U
                  </span>
                  <span className="text-[10px] text-slate-500 block mt-0.5">
                    毛盈 +${livePerf.grossProfit.toFixed(2)} · 毛亏 -${livePerf.grossLoss.toFixed(2)} · 费 -${livePerf.totalFees.toFixed(2)}
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800">
                  <span className="text-[11px] text-slate-400 block">盈亏覆盖比 (均赚 vs 均亏)</span>
                  <span
                    className={`text-base font-bold mt-0.5 block ${
                      livePerf.payoffRatio >= 1.5
                        ? 'text-emerald-400'
                        : livePerf.payoffRatio >= 1.0
                          ? 'text-amber-300'
                          : livePerf.totalTrades === 0
                            ? 'text-slate-300'
                            : 'text-rose-400'
                    }`}
                  >
                    {livePerf.totalTrades > 0 ? `${livePerf.payoffRatio.toFixed(2)}x` : '--'}
                  </span>
                  <span className="text-[10px] text-slate-500 block mt-0.5">
                    均赚 +${livePerf.avgWin.toFixed(2)} · 均亏 -${livePerf.avgLoss.toFixed(2)}
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800">
                  <span className="text-[11px] text-slate-400 block">盈利因子 (PF) / 胜率</span>
                  <span
                    className={`text-base font-bold mt-0.5 block ${
                      livePerf.profitFactor >= 1.25
                        ? 'text-emerald-400'
                        : livePerf.profitFactor >= 1.0
                          ? 'text-amber-300'
                          : 'text-rose-400'
                    }`}
                  >
                    PF {livePerf.profitFactor.toFixed(2)} · {livePerf.winRatePct.toFixed(1)}%
                  </span>
                  <span className="text-[10px] text-slate-500 block mt-0.5">
                    {livePerf.winCount} 盈 / {livePerf.lossCount} 亏 (目标非对称覆盖 ≥1.75:1)
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800">
                  <span className="text-[11px] text-slate-400 block">单笔平均净期望</span>
                  <span
                    className={`text-base font-bold mt-0.5 block ${
                      livePerf.expectancyUsd > 0
                        ? 'text-emerald-400'
                        : livePerf.expectancyUsd < 0
                          ? 'text-rose-400'
                          : 'text-slate-300'
                    }`}
                  >
                    {livePerf.expectancyUsd >= 0 ? '+' : ''}${livePerf.expectancyUsd.toFixed(2)} / 笔
                  </span>
                  <span className="text-[10px] text-slate-500 block mt-0.5">
                    +1.75R 锁 +0.45R · +2.25R ATR 追踪
                  </span>
                </div>
              </div>

              {/* 自动盈利诊断提示 */}
              <div
                className={`px-3 py-2 rounded-lg border text-xs leading-relaxed ${
                  livePerf.totalTrades === 0
                    ? 'bg-slate-950/60 border-slate-800 text-slate-300'
                    : livePerf.netPnl >= 0
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                }`}
              >
                {livePerf.diagnosticSummary}
                {closedTradesData && !closedTradesData.ok && closedTradesData.error && (
                  <span className="block text-[11px] text-amber-300 mt-1 font-mono">
                    交易所账单提示: {closedTradesData.error}
                  </span>
                )}
              </div>

              {/* 分币种盈利贡献条 */}
              {livePerf.bySymbol.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                  <span className="text-slate-400">分币种归因:</span>
                  {livePerf.bySymbol.map((item) => (
                    <span
                      key={item.symbol}
                      className={`px-2 py-1 rounded border ${
                        item.netPnl >= 0
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                      }`}
                    >
                      {item.symbol}: {item.netPnl >= 0 ? '+' : ''}${item.netPnl.toFixed(2)} ({item.wins}胜/{item.losses}负 · 覆盖 {item.payoffRatio.toFixed(2)}x)
                    </span>
                  ))}
                </div>
              )}

              {/* 已平仓明细表（桌面 + 移动） */}
              {closedLiveTrades.length > 0 ? (
                <>
                  <div className="md:hidden space-y-2">
                    {closedLiveTrades.slice(0, 30).map((t) => {
                      const isWin = t.netPnl > 0;
                      return (
                        <div
                          key={t.id}
                          className="p-3 rounded-lg border border-slate-800 bg-slate-950/60 text-xs font-mono space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 font-semibold border border-slate-700">
                                {t.symbol}
                              </span>
                              <span
                                className={`font-semibold ${
                                  t.direction === 'LONG'
                                    ? 'text-emerald-400'
                                    : t.direction === 'SHORT'
                                      ? 'text-rose-400'
                                      : 'text-slate-400'
                                }`}
                              >
                                {t.direction === 'LONG' ? '多' : t.direction === 'SHORT' ? '空' : '平仓'}
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                                {t.exitReason}
                              </span>
                            </div>
                            <span className={`font-bold ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {t.netPnl >= 0 ? '+' : ''}${t.netPnl.toFixed(2)}
                              {t.pnlR !== null ? ` (${t.pnlR >= 0 ? '+' : ''}${t.pnlR.toFixed(2)}R)` : ''}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-slate-400">
                            <span>
                              {t.entryPrice ? formatSymbolPrice(t.entryPrice) : '--'} →{' '}
                              {t.exitPrice ? formatSymbolPrice(t.exitPrice) : '--'}
                            </span>
                            <span>
                              费 -${t.fee.toFixed(2)} ·{' '}
                              {new Date(t.closedAt).toLocaleString([], {
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="hidden md:block overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/60">
                    <table className="w-full text-xs text-left font-mono tabular-nums">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400 text-[11px]">
                          <th className="py-2 px-3 font-medium">平仓时间</th>
                          <th className="py-2 px-3 font-medium">币种</th>
                          <th className="py-2 px-3 font-medium">方向 / 引擎</th>
                          <th className="py-2 px-3 font-medium">开仓 → 平仓价</th>
                          <th className="py-2 px-3 font-medium">数量</th>
                          <th className="py-2 px-3 font-medium">毛盈亏 / R</th>
                          <th className="py-2 px-3 font-medium">手续费</th>
                          <th className="py-2 px-3 font-medium">净盈亏 (U)</th>
                          <th className="py-2 px-3 font-medium text-right">退出归因</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 text-slate-300">
                        {closedLiveTrades.slice(0, 50).map((t) => {
                          const isWin = t.netPnl > 0;
                          return (
                            <tr key={t.id} className="hover:bg-slate-800/40">
                              <td className="py-2 px-3 text-slate-400 whitespace-nowrap">
                                {new Date(t.closedAt).toLocaleString([], {
                                  month: '2-digit',
                                  day: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  second: '2-digit',
                                })}
                              </td>
                              <td className="py-2 px-3 font-semibold text-amber-300 whitespace-nowrap">
                                {t.symbol}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <span
                                  className={`font-semibold ${
                                    t.direction === 'LONG'
                                      ? 'text-emerald-400'
                                      : t.direction === 'SHORT'
                                        ? 'text-rose-400'
                                        : 'text-slate-400'
                                  }`}
                                >
                                  {t.direction === 'LONG' ? 'LONG 多' : t.direction === 'SHORT' ? 'SHORT 空' : '--'}
                                </span>
                                {t.strategyEngine && (
                                  <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700">
                                    {getEngineShortLabel(t.strategyEngine as any)}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-slate-200 whitespace-nowrap">
                                {t.entryPrice ? formatSymbolPrice(t.entryPrice) : '--'} →{' '}
                                {t.exitPrice ? formatSymbolPrice(t.exitPrice) : '--'}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                {t.contracts ? `${t.contracts} ${getAssetUnit(t.symbol)}` : '--'}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <span className={t.realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                  {t.realizedPnl >= 0 ? '+' : ''}{t.realizedPnl.toFixed(2)}
                                </span>
                                {t.pnlR !== null && (
                                  <span className="ml-1 text-[11px] text-slate-400">
                                    ({t.pnlR >= 0 ? '+' : ''}{t.pnlR.toFixed(2)}R)
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-amber-300 whitespace-nowrap">
                                -${t.fee.toFixed(2)}
                              </td>
                              <td
                                className={`py-2 px-3 font-bold whitespace-nowrap ${
                                  isWin ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {t.netPnl >= 0 ? '+' : ''}${t.netPnl.toFixed(2)}
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] border ${
                                    t.exitReason === 'TP'
                                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                      : t.exitReason === 'TRAIL'
                                        ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                                        : t.exitReason === 'SL'
                                          ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                          : 'bg-slate-800 text-slate-300 border-slate-700'
                                  }`}
                                >
                                  {t.exitReason}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="px-3 py-4 text-xs text-slate-400 rounded-lg border border-slate-800/80 bg-slate-950/40">
                  近 {closedTradesDays} 天内暂无已平仓实盘结算记录；新产生的实盘止盈/追踪止损/止损平仓会自动归因并汇总在此。
                </div>
              )}
            </div>
          </section>

          {/* 筛选与搜索工具栏 */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {/* 币种过滤 */}
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setLiveSymbolFilter('all')}
                  className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                    liveSymbolFilter === 'all' ? 'bg-slate-800 text-white font-semibold' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  全部币种
                </button>
                {monitoredSymbols.map(sym => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => setLiveSymbolFilter(sym)}
                    className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                      liveSymbolFilter === sym ? 'bg-amber-500/20 text-amber-300 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {sym}
                  </button>
                ))}
              </div>

              {/* 事件分类过滤 */}
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setLiveTypeFilter('all')}
                  className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                    liveTypeFilter === 'all' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  全部事件
                </button>
                <button
                  type="button"
                  onClick={() => setLiveTypeFilter('filled')}
                  className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                    liveTypeFilter === 'filled' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  开仓成交 (Filled)
                </button>
                <button
                  type="button"
                  onClick={() => setLiveTypeFilter('orders')}
                  className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                    liveTypeFilter === 'orders' ? 'bg-blue-500/20 text-blue-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  挂单/条件单 (Orders)
                </button>
                <button
                  type="button"
                  onClick={() => setLiveTypeFilter('risk')}
                  className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                    liveTypeFilter === 'risk' ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  风控撤单 (Risk)
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
              <input
                type="text"
                aria-label="搜索实盘订单ID、价格或详情"
                placeholder="搜索订单、价格或详情..."
                value={liveSearch}
                onChange={e => setLiveSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 w-44 sm:w-56"
              />
            </div>
          </div>

          {/* 移动端卡片视图 */}
          <div className="md:hidden space-y-2.5">
            {filteredLiveEvents.length > 0 ? (
              filteredLiveEvents.map(evt => {
                const sym = evt.symbol || botState?.symbol || 'XAUUSDT';
                return (
                  <div
                    key={evt.id}
                    className="p-3.5 rounded-xl border border-slate-800 bg-slate-900 space-y-2 text-xs font-mono"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded text-[11px] bg-slate-800 text-amber-300 font-semibold border border-slate-700">
                          {sym}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded text-[11px] border font-medium ${getLiveBadgeStyle(evt.type, evt.title)}`}>
                          {evt.title}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {new Date(evt.timestamp).toLocaleString([], {
                          month: '2-digit',
                          day: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>

                    <div className="text-slate-200 text-xs bg-slate-950/60 p-2.5 rounded-lg border border-slate-800/80 break-all leading-relaxed">
                      {evt.detail}
                    </div>

                    {(evt.entryPrice || evt.slPrice || evt.tpPrice) && (
                      <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] text-slate-400 border-t border-slate-800">
                        <div>
                          <span className="block text-slate-500">成交价</span>
                          <span className="text-white font-medium">{evt.entryPrice ? formatSymbolPrice(evt.entryPrice) : '--'}</span>
                        </div>
                        <div>
                          <span className="block text-slate-500">止损 (SL)</span>
                          <span className="text-rose-400 font-medium">{evt.slPrice ? formatSymbolPrice(evt.slPrice) : '--'}</span>
                        </div>
                        <div>
                          <span className="block text-slate-500">止盈 (TP)</span>
                          <span className="text-emerald-400 font-medium">{evt.tpPrice ? formatSymbolPrice(evt.tpPrice) : '--'}</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="py-12 text-center text-xs text-slate-500 rounded-xl border border-slate-800 bg-slate-900">
                暂无符合筛选条件的实盘事件流水
              </div>
            )}
          </div>

          {/* 桌面端完整流水表格 */}
          <div className="hidden md:block flex-1 overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
            <table className="w-full text-xs text-left font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                  <th className="py-2.5 px-4 font-medium whitespace-nowrap">时间 (精确到秒)</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">标的</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">事件类型</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">方向</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">成交/委托详情</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">止损挂单 (SL)</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">止盈挂单 (TP)</th>
                  <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {filteredLiveEvents.length > 0 ? (
                  filteredLiveEvents.map(evt => {
                    const sym = evt.symbol || botState?.symbol || 'XAUUSDT';
                    const isLong = evt.direction === 'LONG' || evt.detail.includes('BUY') || evt.detail.includes('做多');
                    const isShort = evt.direction === 'SHORT' || evt.detail.includes('SELL') || evt.detail.includes('做空');

                    return (
                      <tr key={evt.id} className="hover:bg-slate-800/40 transition-colors">
                        <td className="py-2.5 px-4 text-slate-400 whitespace-nowrap">
                          {new Date(evt.timestamp).toLocaleString([], {
                            year: 'numeric',
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-slate-800 text-amber-300 border border-slate-700">
                            {sym}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded text-[11px] border font-medium ${getLiveBadgeStyle(evt.type, evt.title)}`}>
                            {evt.title}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {isLong ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                              <ArrowUpRight className="w-3.5 h-3.5" /> 做多 LONG
                            </span>
                          ) : isShort ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-rose-400">
                              <ArrowDownRight className="w-3.5 h-3.5" /> 做空 SHORT
                            </span>
                          ) : (
                            <span className="text-slate-500">--</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-200 font-medium max-w-xs xl:max-w-md truncate">
                          {evt.detail}
                        </td>
                        <td className="py-2.5 px-3 text-rose-400 whitespace-nowrap">
                          {evt.slPrice ? formatSymbolPrice(evt.slPrice) : '--'}
                        </td>
                        <td className="py-2.5 px-3 text-emerald-400 whitespace-nowrap">
                          {evt.tpPrice ? formatSymbolPrice(evt.tpPrice) : '--'}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {evt.type === 'order_filled' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> 交易所已成交
                            </span>
                          ) : evt.type === 'position_closed' ? (
                            <span className="inline-flex items-center gap-1 text-purple-400 font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> 仓位已平仓
                            </span>
                          ) : evt.title.includes('清理') || evt.title.includes('强撤') ? (
                            <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                              <ShieldCheck className="w-3.5 h-3.5" /> 残留已强清
                            </span>
                          ) : (
                            <span className="text-slate-400">已生效</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-500">
                      暂无实盘真实成交流水记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
