import React, { useState, useEffect } from 'react';
import { StrategyConfig, DEFAULT_CONFIG } from '../types/trading';
import { X, Sliders, RotateCcw, Check, Cpu } from 'lucide-react';

interface StrategyConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: StrategyConfig;
  onSaveConfig: (newConfig: StrategyConfig) => void;
}

export const StrategyConfigModal: React.FC<StrategyConfigModalProps> = ({
  isOpen,
  onClose,
  config,
  onSaveConfig,
}) => {
  const [formData, setFormData] = useState<StrategyConfig>({ ...config });

  useEffect(() => {
    if (isOpen) {
      setFormData({ ...config });
    }
  }, [isOpen, config]);

  if (!isOpen) return null;

  const handleChange = (field: keyof StrategyConfig, value: number | boolean) => {
    setFormData(prev => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleReset = () => {
    setFormData({ ...DEFAULT_CONFIG });
  };

  const handleSave = () => {
    onSaveConfig(formData);
    onClose();
  };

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
                调整斐波那契回撤容差、波段灵敏度、止盈止损锚定与手续费模型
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
                  max="0.5"
                  value={formData.fibMin}
                  onChange={e => handleChange('fibMin', parseFloat(e.target.value) || DEFAULT_CONFIG.fibMin)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">回撤深于此比率才开始寻找信号 (默认 0.382)</span>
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
                <span className="text-[10px] text-slate-500 mt-0.5 block">额外外扩 N 倍 ATR 避开流动性猎杀针 (默认 0.60)</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">止盈目标扩展位 (TP Fib Ext)</label>
                <input
                  type="number"
                  step="0.05"
                  min="-0.25"
                  max="0.618"
                  value={formData.tpFibExt}
                  onChange={e => handleChange('tpFibExt', Number.isNaN(parseFloat(e.target.value)) ? DEFAULT_CONFIG.tpFibExt : parseFloat(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">0.20=顺势扩展 20% 波幅 (默认)；0.0=前高/前低</span>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">最低结构风险收益比 (Min RRR)</label>
                <input
                  type="number"
                  step="0.02"
                  min="1.0"
                  max="3.0"
                  value={formData.minRrr}
                  onChange={e => handleChange('minRrr', parseFloat(e.target.value) || DEFAULT_CONFIG.minRrr)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono focus:outline-none focus:border-amber-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">盈亏比小于此值的形态直接过滤 (默认 1.08)</span>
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
                <span className="text-[10px] text-slate-500 mt-0.5 block">止损幅度 &ge; 0.20%，显著压低双边手续费磨损并留足容错空间</span>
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
