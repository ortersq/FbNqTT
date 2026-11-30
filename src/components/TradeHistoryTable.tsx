import React, { useState } from 'react';
import { Signal } from '../types/trading';
import { Filter, Search, ArrowUpRight, ArrowDownRight, Check, X, Clock } from 'lucide-react';

interface TradeHistoryTableProps {
  signals: Signal[];
  onSelectSignal?: (signal: Signal) => void;
}

export const TradeHistoryTable: React.FC<TradeHistoryTableProps> = ({
  signals,
  onSelectSignal,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'ml_approved' | 'tp_only' | 'sl_only'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Filter signals
  const closedSignals = signals.filter(s => s.exitPrice !== undefined);

  const filteredSignals = closedSignals.filter(s => {
    if (filterMode === 'ml_approved' && !s.mlApproved) return false;
    if (filterMode === 'tp_only' && s.exitReason !== 'TP') return false;
    if (filterMode === 'sl_only' && s.exitReason !== 'SL') return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const timeStr = new Date(s.timestamp).toLocaleString().toLowerCase();
      const dirStr = s.direction === 1 ? 'long' : 'short';
      if (!timeStr.includes(q) && !dirStr.includes(q) && !s.exitReason?.toLowerCase().includes(q)) {
        return false;
      }
    }
    return true;
  });

  return (
    <div className="flex flex-col h-full p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Table Header & Search/Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
        <div>
          <h2 className="text-base font-semibold text-white">历史交易明细与回测执行日志</h2>
          <p className="text-xs text-slate-400 mt-0.5 font-mono">
            共记录 {closedSignals.length} 笔完整持仓周期 · 单笔风险 1% · 扣除手续费与滑点
          </p>
        </div>

        {/* Filter controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Segmented controls */}
          <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg text-xs font-medium">
            <button
              onClick={() => setFilterMode('all')}
              className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                filterMode === 'all' ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              全部信号 ({closedSignals.length})
            </button>
            <button
              onClick={() => setFilterMode('ml_approved')}
              className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                filterMode === 'ml_approved' ? 'bg-amber-500/20 text-amber-300 font-semibold' : 'text-slate-400 hover:text-white'
              }`}
            >
              AI精选 ({closedSignals.filter(s => s.mlApproved).length})
            </button>
            <button
              onClick={() => setFilterMode('tp_only')}
              className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                filterMode === 'tp_only' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              止盈单 (TP)
            </button>
            <button
              onClick={() => setFilterMode('sl_only')}
              className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                filterMode === 'sl_only' ? 'bg-rose-500/20 text-rose-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              止损单 (SL)
            </button>
          </div>

          {/* Search box */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
            <input
              type="text"
              placeholder="搜索时间或方向..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="pl-8 pr-3 py-1 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 w-36 sm:w-44"
            />
          </div>
        </div>
      </div>

      {/* Main Data Table */}
      <div className="flex-1 overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
        <table className="w-full text-xs text-left font-mono">
          <thead>
            <tr className="border-b border-slate-800 bg-slate-950/50 text-slate-400">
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
              <th className="py-2.5 px-4 font-medium text-right">净盈亏 (USDT)</th>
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
                    <td className="py-2.5 px-4 text-slate-400">
                      {new Date(sig.timestamp).toLocaleDateString([], { month: '2-digit', day: '2-digit' })}{' '}
                      {new Date(sig.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`inline-flex items-center gap-1 font-bold ${isLong ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {isLong ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                        {isLong ? '做多 (LONG)' : '做空 (SHORT)'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-white font-medium">${sig.entryPrice.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-rose-400">${sig.slPrice.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-emerald-400">${sig.tpPrice.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-slate-200">
                      ${sig.exitPrice ? sig.exitPrice.toFixed(2) : '--'}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        isTp ? 'bg-emerald-500/20 text-emerald-400' : isSl ? 'bg-rose-500/20 text-rose-400' : 'bg-slate-800 text-slate-400'
                      }`}>
                        {sig.exitReason || 'HOLDING'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-400">
                      {sig.holdingBars ? `${Math.round(sig.holdingBars * 5)}分 (${sig.holdingBars}K)` : '--'}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`font-semibold ${sig.mlApproved ? 'text-amber-400' : 'text-slate-500'}`}>
                        {(sig.mlProbability * 100).toFixed(1)}%
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`font-bold ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {sig.pnlR !== undefined ? `${sig.pnlR >= 0 ? '+' : ''}${sig.pnlR.toFixed(2)}R` : '--'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <span className={`font-bold text-sm ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {sig.pnl !== undefined ? `${sig.pnl >= 0 ? '+' : ''}$${sig.pnl.toFixed(2)}` : '--'}
                      </span>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={11} className="py-8 text-center text-slate-500">
                  没有找到符合筛选条件的交易记录
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
