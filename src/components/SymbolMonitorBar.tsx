import React, { useState } from 'react';
import { BotLiveState, SymbolTelemetryItem } from '../types/trading';
import {
  MAX_MONITORED_SYMBOLS,
  PRESET_SYMBOLS,
  formatSymbolPrice,
  getAssetUnit,
  getSymbolLabel,
  normalizeSymbol,
} from '../engine/symbolUtils';
import { Plus, X, Coins, Check } from 'lucide-react';

interface SymbolMonitorBarProps {
  symbols: string[];
  activeSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  onUpdateSymbols: (nextSymbols: string[]) => Promise<{ ok: boolean; error?: string }>;
  pricesBySymbol: Record<string, number>;
  candleCountBySymbol: Record<string, number>;
  symbolTelemetry?: Record<string, SymbolTelemetryItem>;
  botState: BotLiveState | null;
  maxConcurrentPositions?: number;
}

export const SymbolMonitorBar: React.FC<SymbolMonitorBarProps> = ({
  symbols,
  activeSymbol,
  onSelectSymbol,
  onUpdateSymbols,
  pricesBySymbol,
  candleCountBySymbol,
  symbolTelemetry,
  botState,
  maxConcurrentPositions,
}) => {
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleAddSymbol = async (raw: string) => {
    const norm = normalizeSymbol(raw);
    if (!norm) {
      setErrorMsg('请输入有效永续合约代码（例如 SOLUSDT 或 BTCUSDT）');
      return;
    }
    if (symbols.includes(norm)) {
      onSelectSymbol(norm);
      setShowAddMenu(false);
      setCustomInput('');
      setErrorMsg('');
      return;
    }
    if (symbols.length >= MAX_MONITORED_SYMBOLS) {
      setErrorMsg(`最多同时监控 ${MAX_MONITORED_SYMBOLS} 个标的`);
      return;
    }
    setSaving(true);
    setErrorMsg('');
    const next = [...symbols, norm];
    const res = await onUpdateSymbols(next);
    setSaving(false);
    if (res.ok) {
      onSelectSymbol(norm);
      setCustomInput('');
      setShowAddMenu(false);
    } else {
      setErrorMsg(res.error || '更新监控列表失败');
    }
  };

  const handleRemoveSymbol = async (symToRemove: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (symbols.length <= 1 || saving) return;
    setSaving(true);
    setErrorMsg('');
    const next = symbols.filter((s) => s !== symToRemove);
    const res = await onUpdateSymbols(next);
    setSaving(false);
    if (res.ok && activeSymbol === symToRemove && next.length > 0) {
      onSelectSymbol(next[0]);
    } else if (!res.ok) {
      setErrorMsg(res.error || '移除标的失败');
    }
  };

  const availablePresets = PRESET_SYMBOLS.filter((p) => !symbols.includes(p.symbol));

  return (
    <section
      aria-label="多币种实时监控矩阵"
      className="mx-3 sm:mx-4 mt-2.5 bg-slate-900/90 border border-slate-800 rounded-xl px-3 sm:px-4 py-2.5 shrink-0"
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs min-w-0">
            <Coins className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="font-semibold text-white whitespace-nowrap shrink-0">多币种同步监控</span>
            <span className="text-[11px] font-mono text-slate-400 truncate">
              {symbols.length} 标的 · 最大开仓上限 {maxConcurrentPositions ?? Math.max(1, symbols.length)} 笔
              <span className="hidden sm:inline"> · 点击卡片切换 K线与回测面板</span>
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowAddMenu((v) => !v);
              setErrorMsg('');
            }}
            disabled={saving || symbols.length >= MAX_MONITORED_SYMBOLS}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加监控币种</span>
          </button>
        </div>

        {/* 币种卡片矩阵 */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2">
          {symbols.map((sym) => {
            const isActive = sym === activeSymbol;
            const symState =
              botState?.symbolStates?.[sym] ??
              (botState?.symbol === sym
                ? {
                    symbol: sym,
                    lastPrice: botState.lastPrice,
                    modelThreshold: botState.modelThreshold,
                    modelTrainedAt: botState.modelTrainedAt,
                    regime: botState.regime ?? 'BALANCED',
                    regimeLabel: botState.regimeLabel ?? '均衡震荡',
                    adaptiveParams: botState.adaptiveParams,
                    lastBar: botState.lastBar,
                    position: botState.position,
                  }
                : null);

            const tele = symbolTelemetry?.[sym];
            const price =
              pricesBySymbol[sym] ||
              tele?.lastPrice ||
              symState?.lastPrice ||
              0;
            const hasPos = Boolean(symState?.position?.hasPos);
            const isLong = symState?.position?.side?.toLowerCase() === 'long';
            const lastBar = symState?.lastBar ?? null;
            const barCount = candleCountBySymbol[sym] ?? 0;

            return (
              <div
                key={sym}
                role="button"
                tabIndex={0}
                onClick={() => onSelectSymbol(sym)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectSymbol(sym);
                  }
                }}
                aria-pressed={isActive}
                className={`group relative flex flex-col justify-between p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-slate-950 border-amber-500/70 shadow-sm'
                    : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 hover:bg-slate-950'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`text-xs font-mono font-bold truncate ${
                        isActive ? 'text-amber-400' : 'text-white'
                      }`}
                    >
                      {getAssetUnit(sym)}/USDT
                    </span>
                    <span className="text-[10px] text-slate-500 truncate hidden sm:inline">
                      {getSymbolLabel(sym)}
                    </span>
                  </div>

                  {symbols.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => handleRemoveSymbol(sym, e)}
                      aria-label={`移除 ${sym}`}
                      title={`停止监控 ${sym}`}
                      className="p-0.5 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="mt-1.5 flex flex-col sm:flex-row sm:items-baseline justify-between gap-1 sm:gap-2 font-mono tabular-nums">
                  <span className="text-sm font-bold text-slate-100">
                    {formatSymbolPrice(price)}
                  </span>

                  {hasPos ? (
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border self-start sm:self-auto ${
                        isLong
                          ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                          : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                      }`}
                    >
                      {isLong ? '持多' : '持空'} {symState!.position.pnl >= 0 ? '+' : ''}
                      {symState!.position.pnl.toFixed(1)}U
                    </span>
                  ) : lastBar ? (
                    <span className="text-[10px] text-slate-400 truncate">
                      {lastBar.candSignal !== 0 && lastBar.mlApproved
                        ? '已触发信号'
                        : `${lastBar.regimeLabel || '监控中'}${
                            lastBar.fibRatio !== null ? ` · ${lastBar.fibRatio.toFixed(2)}` : ''
                          }`}
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-500">
                      {barCount > 0 ? `${barCount} K线` : '同步中...'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* 添加币种展开面板 */}
        {showAddMenu && (
          <div className="pt-2 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-400 text-[11px] mr-1">热门合约一键加入:</span>
              {availablePresets.length > 0 ? (
                availablePresets.map((preset) => (
                  <button
                    key={preset.symbol}
                    type="button"
                    disabled={saving}
                    onClick={() => handleAddSymbol(preset.symbol)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-mono text-[11px] transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3 text-amber-400" />
                    <span>{preset.symbol}</span>
                  </button>
                ))
              ) : (
                <span className="text-[11px] text-slate-500">预设热门币种已全部加入</span>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAddSymbol(customInput);
              }}
              className="flex items-center gap-1.5 shrink-0"
            >
              <input
                type="text"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder="输入合约如 SOLUSDT"
                aria-label="输入自定义合约代码"
                className="px-2.5 py-1 rounded bg-slate-950 border border-slate-700 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 w-36"
              />
              <button
                type="submit"
                disabled={saving || !customInput.trim()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-400 hover:bg-amber-300 text-slate-900 font-semibold text-xs disabled:opacity-50 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{saving ? '保存中' : '确认添加'}</span>
              </button>
            </form>
          </div>
        )}

        {errorMsg && (
          <div className="text-[11px] text-rose-400 font-mono">{errorMsg}</div>
        )}
      </div>
    </section>
  );
};
