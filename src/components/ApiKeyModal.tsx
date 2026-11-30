import React, { useState } from 'react';
import { BinanceApiConfig } from '../types/trading';
import { X, KeyRound, ShieldCheck, Check, Trash2, AlertCircle } from 'lucide-react';

interface ApiKeyModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: BinanceApiConfig;
  onSave: (config: BinanceApiConfig) => void;
  onClear: () => void;
}

export const ApiKeyModal: React.FC<ApiKeyModalProps> = ({
  isOpen,
  onClose,
  config,
  onSave,
  onClear,
}) => {
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [apiSecret, setApiSecret] = useState(config.apiSecret);
  const [isTestnet, setIsTestnet] = useState(config.isTestnet);

  if (!isOpen) return null;

  const handleSave = () => {
    if (!apiKey.trim()) {
      alert('请输入币安 API Key');
      return;
    }
    onSave({
      apiKey: apiKey.trim(),
      apiSecret: apiSecret.trim(),
      isTestnet,
      configured: true,
      configuredAt: Date.now(),
    });
    onClose();
  };

  const handleClear = () => {
    if (confirm('确定要清除已保存的 API Key 吗？系统将恢复为未配置状态。')) {
      onClear();
      setApiKey('');
      setApiSecret('');
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">币安 API 密钥配置</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                仅在维护真实 Key 以后展示币安真实行情与执行量化策略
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

        {/* Content */}
        <div className="p-6 space-y-5 text-xs text-slate-300">
          {/* Security Notice */}
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 flex items-start gap-2.5 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <strong>安全原则保证</strong>：API Key 与 Secret 仅存储于您的浏览器本地（localStorage），在新加坡服务器部署时则仅存储在本地受保护的 <code className="text-amber-200">.env</code> 配置文件中。创建 Key 时请<strong>切勿勾选“提现 (Withdrawal)”权限</strong>，仅需“读取”与“永续合约交易”权限。
            </div>
          </div>

          {/* Network Selection */}
          <div className="space-y-1.5">
            <label className="block text-slate-400 font-medium">网络模式选择</label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setIsTestnet(false)}
                className={`py-2 px-3 rounded-lg border text-xs font-medium transition-colors text-center ${
                  !isTestnet
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 font-bold'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                }`}
              >
                实盘网络 (Binance Live)
              </button>
              <button
                type="button"
                onClick={() => setIsTestnet(true)}
                className={`py-2 px-3 rounded-lg border text-xs font-medium transition-colors text-center ${
                  isTestnet
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 font-bold'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                }`}
              >
                合约模拟盘 (Demo / Testnet)
              </button>
            </div>
          </div>

          {/* API Key */}
          <div className="space-y-1.5">
            <label className="block text-slate-400 font-medium">Binance API Key</label>
            <input
              type="text"
              placeholder="请输入您的币安 API Key"
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono text-xs focus:outline-none focus:border-amber-500 placeholder-slate-600"
            />
          </div>

          {/* API Secret */}
          <div className="space-y-1.5">
            <label className="block text-slate-400 font-medium">Binance API Secret</label>
            <input
              type="password"
              placeholder="请输入您的币安 API Secret"
              value={apiSecret}
              onChange={e => setApiSecret(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono text-xs focus:outline-none focus:border-amber-500 placeholder-slate-600"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 bg-slate-950 border-t border-slate-800">
          {config.configured ? (
            <button
              onClick={handleClear}
              className="flex items-center gap-1.5 text-xs text-rose-400 hover:text-rose-300 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>清除当前密钥</span>
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-400 hover:text-white rounded-lg transition-colors"
            >
              取消
            </button>
            <button
              onClick={handleSave}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors shadow-sm"
            >
              <Check className="w-3.5 h-3.5" />
              <span>保存并拉取真实数据</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
