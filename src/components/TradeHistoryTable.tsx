import React, { useState } from 'react';
import { Signal } from '../types/trading';
import { formatSymbolPrice } from '../engine/symbolUtils';
import {
  Search,
  ArrowUpRight,
  ArrowDownRight,
  HelpCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

interface TradeHistoryTableProps {
  symbol?: string;
  signals: Signal[];
  onSelectSignal?: (signal: Signal) => void;
}

export const TradeHistoryTable: React.FC<TradeHistoryTableProps> = ({
  symbol = 'XAUUSDT',
  signals,
  onSelectSignal,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'ml_approved' | 'tp_only' | 'sl_only'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showGuide, setShowGuide] = useState(true);

  const closedSignals = signals.filter(s => s.exitPrice !== undefined);
  const mlApprovedCount = closedSignals.filter(s => s.mlApproved).length;

  const filteredSignals = closedSignals.filter(s => {
    if (filterMode === 'ml_approved' && !s.mlApproved) return false;
    if (filterMode === 'tp_only' && s.exitReason !== 'TP') return false;
    if (filterMode === 'sl_only' && s.exitReason !== 'SL') return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const timeStr = new Date(s.timestamp).toLocaleString().toLowerCase();
      const dirStr = s.direction === 1 ? 'long 做多' : 'short 做空';
      if (
        !timeStr.includes(q) &&
        !dirStr.includes(q) &&
        !(s.exitReason?.toLowerCase().includes(q) ?? false)
      ) {
        return false;
      }
    }
    return true;
  });

  return (
    <div className="flex flex-col h-full p-4 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto gap-4">
      {/* Header & Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">{symbol} 历史交易明细与回测执行日志</h2>
          <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
            基于币安 {symbol} 真实历史 K 线回测 · 共 {closedSignals.length} 笔完整周期 · 单笔 1% 风险 · 已扣手续费与滑点
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg text-xs font-medium">
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'all' ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              全部信号 ({closedSignals.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('ml_approved')}
              className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'ml_approved' ? 'bg-amber-500/20 text-amber-300 font-semibold' : 'text-slate-400 hover:text-white'
              }`}
            >
              AI精选 ({mlApprovedCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('tp_only')}
              className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'tp_only' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              止盈单 (TP)
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('sl_only')}
              className={`px-2.5 py-1.5 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'sl_only' ? 'bg-rose-500/20 text-rose-300' : 'text-slate-400 hover:text-white'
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
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 w-40 sm:w-44"
            />
          </div>
        </div>
      </div>

      {/* Plain-Language Guide Explaining What These Trades Are & How To Use Them */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80">
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-800/80">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <HelpCircle className="w-4 h-4 shrink-0" />
            <span>这页交易明细是什么？是真实下单还是回测？</span>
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
              <span className="font-semibold text-white">这里不是随机编造的数据，也不是你币安账户里的真实成交订单</span>
              ——它是系统拉取<span className="text-amber-300 font-medium">币安最近真实的 {symbol} 5 分钟历史行情</span>后，把当前这一套斐波那契规则和 AI 模型放到过去行情里“从头考一遍”算出来的
              <span className="font-semibold text-white">历史回测模拟明细（Backtest）</span>，用来验证如果过去严格按这套策略自动买卖能赚多少、会怎么止损。
            </p>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
              <div className="space-y-1">
                <div className="font-semibold text-slate-100">1. 看懂每笔交易怎么来的</div>
                <p className="text-slate-400">
                  每当历史 K 线走出标准斐波那契回撤形态，系统按 1% 固定风险模拟入场，并严格按止损 (SL) / 止盈 (TP) / 6小时超时 (TIMEOUT) 结算，同时扣除了币安合约手续费与滑点。
                </p>
              </div>
              <div className="space-y-1">
                <div className="font-semibold text-slate-100">2. 对比「全部信号」与「AI精选」</div>
                <p className="text-slate-400">
                  点上方 <span className="text-amber-300 font-medium">AI精选</span> 只看 AI 预测胜率达标、允许实盘下单的信号；切回 <span className="text-slate-200 font-medium">全部信号</span> 可看到那些胜率较低、被 AI 拦截避开的噪音单，对比拦截效果。
                </p>
              </div>
              <div className="space-y-1">
                <div className="font-semibold text-slate-100">3. 点击任意行复盘 · 哪里看实盘？</div>
                <p className="text-slate-400">
                  点击下方任意一笔交易，会自动跳回 K 线图定位当时的入场点与波段区间。机器人<span className="text-emerald-300 font-medium">真正触发下单或拦截的实时战报</span>，请看「实时信号雷达」页底部的最新触发记录或 Telegram 推送。
                </p>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Mobile Card List (readable without horizontal scrolling on phones) */}
      <div className="md:hidden space-y-2.5">
        {filteredSignals.length > 0 ? (
          filteredSignals.map(sig => {
            const isLong = sig.direction === 1;
            const isTp = sig.exitReason === 'TP';
            const isSl = sig.exitReason === 'SL';
            const isWin = (sig.pnl ?? 0) > 0;
            const reasonLabel = isTp ? '止盈平仓 (TP)' : isSl ? '止损平仓 (SL)' : '超时平仓 (TIMEOUT)';

            return (
              <button
                type="button"
                key={sig.id}
                onClick={() => onSelectSignal && onSelectSignal(sig)}
                className="w-full text-left p-3.5 rounded-xl border border-slate-800 bg-slate-900 hover:bg-slate-800/70 transition-colors space-y-2 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                  <span className={`inline-flex items-center gap-1 font-semibold ${isLong ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {isLong ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                    {isLong ? '做多 LONG' : '做空 SHORT'}
                  </span>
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
                  <span className={isTp ? 'text-emerald-400' : isSl ? 'text-rose-400' : 'text-slate-400'}>
                    {reasonLabel} · {sig.mlApproved ? 'AI已放行' : 'AI已拦截'}
                  </span>
                  <span>
                    持仓 {sig.holdingBars ? `${Math.round(sig.holdingBars * 5)}分` : '--'} · 点此看K线 &rarr;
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
                const isWin = (sig.pnl ?? 0) > 0;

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
                        isTp ? 'text-emerald-400' : isSl ? 'text-rose-400' : 'text-slate-400'
                      }`}>
                        {sig.exitReason === 'TP' ? '止盈 TP' : sig.exitReason === 'SL' ? '止损 SL' : sig.exitReason === 'TIMEOUT' ? '超时 TIMEOUT' : '持仓中'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                      {sig.holdingBars ? `${Math.round(sig.holdingBars * 5)}分 (${sig.holdingBars}K)` : '--'}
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
                <td colSpan={11} className="py-10 text-center text-slate-500">
                  没有找到符合筛选条件的回测交易记录
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
