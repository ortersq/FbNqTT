import React, { useState, useEffect } from 'react';
import { StrategyConfig, DEFAULT_CONFIG, TimeframeMode } from '../types/trading';
import { X, Sliders, RotateCcw, Check, Cpu, Layers, ShieldCheck } from 'lucide-react';

interface StrategyConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: StrategyConfig;
  onSaveConfig: (newConfig: StrategyConfig) => void;
  monitoredCount?: number;
}

export const StrategyConfigModal: React.FC<StrategyConfigModalProps> = ({
  isOpen,
  onClose,
  config,
  onSaveConfig,
  monitoredCount = 3,
}) => {
  const [formData, setFormData] = useState<StrategyConfig>({ ...config });

  useEffect(() => {
    if (isOpen) {
      setFormData({ ...config });
    }
  }, [isOpen, config]);

  if (!isOpen) return null;

  const handleChange = <K extends keyof StrategyConfig>(field: K, value: StrategyConfig[K]) => {
    setFormData(prev => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleEngineToggle = (field: 'enableFibEngine' | 'enableSqueezeEngine' | 'enableSweepEngine') => {
    setFormData(prev => {
      const next = { ...prev, [field]: !prev[field] };
      if (!next.enableFibEngine && !next.enableSqueezeEngine && !next.enableSweepEngine) {
        return prev; // Guarantee at least one active engine
      }
      return next;
    });
  };

  const handleReset = () => {
    setFormData({ ...DEFAULT_CONFIG });
  };

  const handleSave = () => {
    onSaveConfig(formData);
    onClose();
  };

  const tfOptions: { value: TimeframeMode; label: string; desc: string }[] = [
    { value: 'auto_mtf', label: '15m定势 + 5m入场', desc: '15m顺势过滤，5m精准触发' },
    { value: '15m', label: '纯 15m 降噪', desc: '聚合15m K线降低毛刺噪音' },
    { value: '5m', label: '纯 5m 高敏', desc: '高频灵敏捕捉，不做15m限制' },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
              <Sliders className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">策略参数与风控配置 (Strategy Config)</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                配置多引擎信号融合、15m/5m 周期降噪、移动保本与斐波那契风控基准
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <div className="flex-1 p-6 overflow-y-auto space-y-6 text-xs text-slate-300">
          {/* Adaptive Auto-Optimization Toggle */}
          <div
            className={`p-4 rounded-xl border transition-colors ${
              formData.adaptiveEnabled
                ? 'bg-emerald-500/10 border-emerald-500/30'
                : 'bg-slate-950 border-slate-800'
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div
                  className={`p-2 rounded-lg shrink-0 ${
                    formData.adaptiveEnabled
                      ? 'bg-emerald-500/20 text-emerald-400'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <Cpu className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">
                    全自动参数自适应模式（推荐）
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    {formData.adaptiveEnabled
                      ? '已开启：系统每轮样本外寻优并结合当前行情状态（单边趋势 / 窄幅低波 / 高波防扫损 / 均衡震荡）自动动态调参，无需手工试错。下方参数仅作风控参考基准。'
                      : '已关闭：当前使用下方手工固定参数运行回测，适合对比固定参数与自动自适应的收益差异。'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={formData.adaptiveEnabled}
                onClick={() => handleChange('adaptiveEnabled', !formData.adaptiveEnabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                  formData.adaptiveEnabled ? 'bg-emerald-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                    formData.adaptiveEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Section 0: Tri-Engine Fusion, Timeframe Mode & Trailing Stop */}
          <div className="space-y-4 p-4 rounded-xl bg-slate-950/80 border border-slate-800">
            <div className="flex items-center gap-2 text-amber-400 font-semibold text-xs uppercase tracking-wider">
              <Layers className="w-3.5 h-3.5" />
              <span>0. 多引擎融合、多周期降噪与移动保本</span>
            </div>

            {/* Timeframe Selector */}
            <div className="space-y-2">
              <div className="text-slate-300 font-medium">信号结构周期 (Timeframe Mode)</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {tfOptions.map(opt => {
                  const active = formData.timeframeMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleChange('timeframeMode', opt.value)}
                      className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        active
                          ? 'bg-amber-500/15 border-amber-400 text-white'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      <div className={`font-semibold ${active ? 'text-amber-300' : 'text-slate-200'}`}>
                        {opt.label}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3 Engines Toggles */}
            <div className="space-y-2">
              <div className="text-slate-300 font-medium">启用入场引擎（至少保留 1 个）</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                  formData.enableFibEngine ? 'bg-amber-500/10 border-amber-500/40' : 'bg-slate-900 border-slate-800 opacity-70'
                }`}>
                  <input
                    type="checkbox"
                    checked={formData.enableFibEngine}
                    onChange={() => handleEngineToggle('enableFibEngine')}
                    className="mt-0.5 accent-amber-400"
                  />
                  <div>
                    <div className="font-semibold text-white">黄金回踩 (Fib)</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">因果波段 0.48~0.786</div>
                  </div>
                </label>

                <label className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                  formData.enableSqueezeEngine ? 'bg-sky-500/10 border-sky-500/40' : 'bg-slate-900 border-slate-800 opacity-70'
                }`}>
                  <input
                    type="checkbox"
                    checked={formData.enableSqueezeEngine}
                    onChange={() => handleEngineToggle('enableSqueezeEngine')}
                    className="mt-0.5 accent-sky-400"
                  />
                  <div>
                    <div className="font-semibold text-white">挤压突破 (Squeeze)</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">BB收缩后放量破20K箱体</div>
                  </div>
                </label>

                <label className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                  formData.enableSweepEngine ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-slate-900 border-slate-800 opacity-70'
                }`}>
                  <input
                    type="checkbox"
                    checked={formData.enableSweepEngine}
                    onChange={() => handleEngineToggle('enableSweepEngine')}
                    className="mt-0.5 accent-emerald-400"
                  />
                  <div>
                    <div className="font-semibold text-white">扫损收回 (Sweep)</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">24K假破止损猎杀后收回</div>
                  </div>
                </label>
              </div>
            </div>

            {/* Trailing Stop Switch */}
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className={`w-4 h-4 mt-0.5 shrink-0 ${formData.trailingStopEnabled ? 'text-cyan-400' : 'text-slate-500'}`} />
                <div>
                  <div className="font-semibold text-white">动态推保本与 ATR 移动追踪止盈</div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    浮盈达 +1.75R 自动锁盈至 +0.45R 净利以上；达 +2.25R 启动 ATR 移动锁盈（避免过早平仓、让利润覆盖亏损）
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-label="动态推保本与移动追踪止盈"
                aria-checked={formData.trailingStopEnabled}
                onClick={() => handleChange('trailingStopEnabled', !formData.trailingStopEnabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                  formData.trailingStopEnabled ? 'bg-cyan-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                    formData.trailingStopEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Section 1: ZigZag & Fibonacci Parameters */}
          <div className={`space-y-4 transition-opacity ${formData.adaptiveEnabled ? 'opacity-75' : ''}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-amber-400 text-xs uppercase tracking-wider">
                1. 斐波那契波段与回撤区间 {formData.adaptiveEnabled ? '（自动调参基准）' : '（手动固定）'}
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-400 mb-1">微周期反转阈值 (Micro Rev ATR)</label>
                <input
                  type="number"
                  step="0.1"
                  min="1.0"
                  max="3.0"
                  value={formData.microRevAtr}
                  onChange={e => handleChange('microRevAtr', parseFloat(e.target.value) || DEFAULT_CONFIG.microRevAtr)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">反转多少倍 ATR 确认高低点 (默认 1.6)</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">最小波段高度 (Min Wave ATR)</label>
                <input
                  type="number"
                  step="0.2"
                  min="2.0"
                  max="6.0"
                  value={formData.microMinWaveAtr}
                  onChange={e => handleChange('microMinWaveAtr', parseFloat(e.target.value) || DEFAULT_CONFIG.microMinWaveAtr)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">过滤微小毛刺，只捕捉主波段 (默认 2.8)</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">回撤入场下限 (Fib Min)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.2"
                  max="0.6"
                  value={formData.fibMin}
                  onChange={e => handleChange('fibMin', parseFloat(e.target.value) || DEFAULT_CONFIG.fibMin)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">回撤深于此比率才入场 (默认 0.48，买在深折价区提升盈亏比)</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">回撤入场上限 (Fib Max)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.6"
                  max="0.85"
                  value={formData.fibMax}
                  onChange={e => handleChange('fibMax', parseFloat(e.target.value) || DEFAULT_CONFIG.fibMax)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">超过此深度视为破位失效 (默认 0.786)</span>
              </div>
            </div>
          </div>

          {/* Section 2: Take Profit & Stop Loss Anchor */}
          <div className={`space-y-4 pt-4 border-t border-slate-800 transition-opacity ${formData.adaptiveEnabled ? 'opacity-75' : ''}`}>
            <h3 className="font-semibold text-amber-400 text-xs uppercase tracking-wider">
              2. 止盈止损与结构盈亏比 {formData.adaptiveEnabled ? '（自动调参基准）' : '（手动固定）'}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-400 mb-1">止损锚定斐波那契位 (SL Fib Level)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0.85"
                  max="1.25"
                  value={formData.slFibLevel}
                  onChange={e => handleChange('slFibLevel', parseFloat(e.target.value) || DEFAULT_CONFIG.slFibLevel)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">止损放置在波段起点外侧 (默认 1.05 倍波幅防扫损)</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">防扫损 ATR 缓冲 (SL ATR Buffer)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0.20"
                  max="1.50"
                  value={formData.slAtrBuffer}
                  onChange={e => handleChange('slAtrBuffer', Number.isNaN(parseFloat(e.target.value)) ? DEFAULT_CONFIG.slAtrBuffer : parseFloat(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">额外外扩 N 倍 ATR 避开流动性猎杀针 (默认 0.75)</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">止盈目标扩展位 (TP Fib Ext)</label>
                <input
                  type="number"
                  step="0.05"
                  min="-0.25"
                  max="1.0"
                  value={formData.tpFibExt}
                  onChange={e => handleChange('tpFibExt', Number.isNaN(parseFloat(e.target.value)) ? DEFAULT_CONFIG.tpFibExt : parseFloat(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">0.50=顺势扩展 50% 波幅 (默认)；趋势自动放至 0.618</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">最低结构风险收益比 (Min RRR)</label>
                <input
                  type="number"
                  step="0.05"
                  min="1.0"
                  max="3.5"
                  value={formData.minRrr}
                  onChange={e => handleChange('minRrr', parseFloat(e.target.value) || DEFAULT_CONFIG.minRrr)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">盈亏比小于此值的形态直接过滤 (默认 1.75，单笔赢利覆盖多次亏损)</span>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">最小止损空间 (Min SL Pct)</label>
                <input
                  type="number"
                  step="0.0002"
                  min="0.0008"
                  max="0.01"
                  value={formData.minSlPct}
                  onChange={e => handleChange('minSlPct', parseFloat(e.target.value) || DEFAULT_CONFIG.minSlPct)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">止损幅度 &ge; 0.45%，显著压低双边手续费磨损并留足防插针空间</span>
              </div>
            </div>
          </div>

          {/* Section 3: Risk Management & Fees */}
          <div className="space-y-4 pt-4 border-t border-slate-800">
            <h3 className="font-semibold text-amber-400 text-xs uppercase tracking-wider">
              3. 资金管理与币安合约手续费
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-400 mb-1">单笔风险占用 (Risk per Trade)</label>
                <input
                  type="number"
                  step="0.005"
                  min="0.005"
                  max="0.05"
                  value={formData.riskPerTrade}
                  onChange={e => handleChange('riskPerTrade', parseFloat(e.target.value) || 0.01)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">以损定仓：单笔止损亏损占净值比率 (默认 1%)</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">名义杠杆上限 (Max Leverage)</label>
                <input
                  type="number"
                  step="1"
                  min="2"
                  max="10"
                  value={formData.maxLeverage}
                  onChange={e => handleChange('maxLeverage', parseFloat(e.target.value) || 5.0)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">防止极端小止损产生危险超大持仓 (默认 5x)</span>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-400">并发持仓槽位上限 (Max Slots)</label>
                  <label className="inline-flex items-center gap-1.5 text-[10px] text-emerald-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.autoSyncMaxPositions !== false}
                      onChange={e => handleChange('autoSyncMaxPositions', e.target.checked)}
                      className="accent-emerald-400"
                    />
                    <span>跟随监控币种数</span>
                  </label>
                </div>
                {formData.autoSyncMaxPositions !== false ? (
                  <div className="w-full px-3 py-2 bg-slate-950/70 border border-emerald-500/30 rounded-lg text-emerald-300 font-mono">
                    {Math.max(1, Math.min(8, monitoredCount))} 笔 (自动 = 当前 {monitoredCount} 标的)
                  </div>
                ) : (
                  <input
                    type="number"
                    step="1"
                    min="1"
                    max="8"
                    value={formData.maxConcurrentPositions ?? DEFAULT_CONFIG.maxConcurrentPositions ?? 3}
                    onChange={e => handleChange('maxConcurrentPositions', Math.max(1, Math.min(8, parseInt(e.target.value, 10) || 3)))}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                  />
                )}
                <span className="text-[10px] text-slate-500 mt-0.5 block">
                  {formData.autoSyncMaxPositions !== false
                    ? '增减监控币种后，最大开仓数与单笔保证金配额自动同步变化'
                    : '已锁定为固定最大开仓数（1~8 笔），总资金按此槽位数均分'}
                </span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">总权益保证金利用上限 (Pool Ratio)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0.30"
                  max="0.95"
                  value={formData.portfolioMarginUtilization ?? DEFAULT_CONFIG.portfolioMarginUtilization ?? 0.85}
                  onChange={e => {
                    const val = parseFloat(e.target.value);
                    handleChange('portfolioMarginUtilization', Number.isNaN(val) ? 0.85 : Math.min(0.95, Math.max(0.3, val)));
                  }}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">占总金额比例分配给开仓保证金，留 15% 抗回撤缓冲</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white">开仓成交方式 (市价 / 限价)</div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {formData.useMakerEntry
                    ? '当前为限价挂单（Maker 0.02%）：手续费最低，但反抽较快时可能 60s 未成交踏空。'
                    : '当前为市价秒成交（Taker 0.05%，推荐）：信号触发立刻进场，杜绝探针反转后错过行情。'}
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-800 font-mono text-[11px] shrink-0">
                <button
                  type="button"
                  onClick={() => handleChange('useMakerEntry', false)}
                  className={`px-2.5 py-1 rounded cursor-pointer transition-colors ${
                    !formData.useMakerEntry ? 'bg-amber-400 text-slate-950 font-semibold' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  市价开单
                </button>
                <button
                  type="button"
                  onClick={() => handleChange('useMakerEntry', true)}
                  className={`px-2.5 py-1 rounded cursor-pointer transition-colors ${
                    formData.useMakerEntry ? 'bg-amber-400 text-slate-950 font-semibold' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  限价挂单
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between px-6 py-4 bg-slate-950 border-t border-slate-800">
          <button
            onClick={handleReset}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-400 hover:text-white rounded-lg transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>恢复默认参数</span>
          </button>

          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-400 hover:text-white rounded-lg transition-colors"
            >
              取消
            </button>
            <button
              onClick={handleSave}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors"
            >
              <Check className="w-3.5 h-3.5" />
              <span>保存并实时重算</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
