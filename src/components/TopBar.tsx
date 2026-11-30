import React from 'react';
import { RefreshCw, Settings, Code, KeyRound } from 'lucide-react';
import { BinanceApiConfig } from '../types/trading';

interface TopBarProps {
  activeTab: 'chart' | 'evolution' | 'signal' | 'trades' | 'python';
  setActiveTab: (tab: 'chart' | 'evolution' | 'signal' | 'trades' | 'python') => void;
  dataSource: 'live' | 'unconfigured' | 'error';
  apiConfig: BinanceApiConfig;
  isFetching: boolean;
  onRefreshData: () => void;
  onOpenConfig: () => void;
  onOpenPython: () => void;
  onOpenApiKey: () => void;
  lastUpdated: number;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  setActiveTab,
  dataSource,
  apiConfig,
  isFetching,
  onRefreshData,
  onOpenConfig,
  onOpenPython,
  onOpenApiKey,
  lastUpdated,
}) => {
  return (
    <header className="flex items-center justify-between gap-8 px-6 py-3.5 bg-slate-900 border-b border-slate-800 text-slate-100 shrink-0">
      {/* Zone 1: Single text element wordmark */}
      <div className="flex items-center gap-3 shrink-0">
        <a
          href="#chart"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('chart');
          }}
          className="text-base font-bold tracking-tight text-white flex items-center gap-2 whitespace-nowrap"
        >
          <span className="w-6 h-6 rounded bg-amber-500/20 text-amber-400 flex items-center justify-center text-xs font-mono font-bold">
            φ
          </span>
          <span>XAUUSDT 斐波那契自适应量化系统</span>
        </a>
        <div className="hidden sm:flex items-center gap-1.5 text-xs font-mono text-slate-400">
          <span>5分钟永续合约</span>
          <span aria-hidden="true">·</span>
          <button
            onClick={onOpenApiKey}
            className={`cursor-pointer hover:underline ${
              apiConfig.configured
                ? apiConfig.isTestnet
                  ? 'text-sky-400 font-semibold'
                  : 'text-emerald-400 font-semibold'
                : 'text-amber-400 font-medium'
            }`}
          >
            {apiConfig.configured
              ? apiConfig.isTestnet
                ? '币安模拟盘 (已连接)'
                : '币安实盘 (已连接)'
              : '未配置密钥 (点击配置)'}
          </button>
        </div>
      </div>

      {/* Zone 2: Clean single-line text navigation links */}
      <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
        <button
          onClick={() => setActiveTab('chart')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
            activeTab === 'chart'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          K线行情图表
        </button>
        <button
          onClick={() => setActiveTab('evolution')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
            activeTab === 'evolution'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          滚动进化 AI
        </button>
        <button
          onClick={() => setActiveTab('signal')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
            activeTab === 'signal'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          实时信号雷达
        </button>
        <button
          onClick={() => setActiveTab('trades')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
            activeTab === 'trades'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          实盘/回测记录
        </button>
        <button
          onClick={() => setActiveTab('python')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 ${
            activeTab === 'python'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          Python 部署包
        </button>
      </nav>

      {/* Zone 3: 1 primary action and utility controls */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          onClick={onOpenApiKey}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
            apiConfig.configured
              ? 'text-slate-300 bg-slate-800 hover:bg-slate-700'
              : 'text-amber-300 bg-amber-500/20 border border-amber-500/30 hover:bg-amber-500/30 animate-pulse'
          }`}
          title="配置币安 API Key"
          aria-label="配置币安 API Key"
        >
          <KeyRound className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden sm:inline">{apiConfig.configured ? 'API 密钥已配置' : '配置币安 Key'}</span>
        </button>

        <button
          onClick={onOpenConfig}
          className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
          title="策略参数设置"
          aria-label="策略参数设置"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          onClick={onOpenPython}
          className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors hidden sm:block"
          title="导出 Python 实盘机器人代码"
          aria-label="导出 Python 实盘机器人代码"
        >
          <Code className="w-4 h-4" />
        </button>

        <button
          onClick={onRefreshData}
          disabled={isFetching}
          className="flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          <span>{isFetching ? '正在同步...' : '同步真实数据'}</span>
        </button>
      </div>
    </header>
  );
};
