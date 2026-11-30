import React from 'react';
import { RefreshCw, Settings, Code } from 'lucide-react';
import { ServerConnectionStatus } from '../types/trading';

interface TopBarProps {
  activeTab: 'chart' | 'evolution' | 'signal' | 'trades' | 'python';
  setActiveTab: (tab: 'chart' | 'evolution' | 'signal' | 'trades' | 'python') => void;
  dataSource: 'live' | 'unconfigured' | 'error';
  serverStatus: ServerConnectionStatus;
  wsLive?: boolean;
  isFetching: boolean;
  onRefreshData: () => void;
  onOpenConfig: () => void;
  onOpenPython: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  setActiveTab,
  serverStatus,
  wsLive = false,
  isFetching,
  onRefreshData,
  onOpenConfig,
  onOpenPython,
}) => {
  return (
    <header className="flex items-center justify-between gap-8 px-6 py-3.5 bg-slate-900 border-b border-slate-800 text-slate-100 shrink-0">
      {/* 区域 1: 系统标识与后端安全状态 */}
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
          <span
            className={
              serverStatus.configured
                ? serverStatus.isTestnet
                  ? 'text-sky-400 font-semibold'
                  : 'text-emerald-400 font-semibold'
                : 'text-amber-400 font-medium'
            }
          >
            {serverStatus.configured
              ? serverStatus.isTestnet
                ? '服务端模拟盘 (已连接)'
                : '服务端实盘 (已连接)'
              : '服务端未配置密钥 (.env)'}
          </span>
          {serverStatus.configured && wsLive && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400">WS 实时流</span>
            </>
          )}
        </div>
      </div>

      {/* 区域 2: 核心功能导航 */}
      <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
        <button
          onClick={() => setActiveTab('chart')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 cursor-pointer ${
            activeTab === 'chart'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          K线行情图表
        </button>
        <button
          onClick={() => setActiveTab('evolution')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 cursor-pointer ${
            activeTab === 'evolution'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          滚动进化 AI
        </button>
        <button
          onClick={() => setActiveTab('signal')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 cursor-pointer ${
            activeTab === 'signal'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          实时信号雷达
        </button>
        <button
          onClick={() => setActiveTab('trades')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 cursor-pointer ${
            activeTab === 'trades'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          实盘/回测记录
        </button>
        <button
          onClick={() => setActiveTab('python')}
          className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 cursor-pointer ${
            activeTab === 'python'
              ? 'text-white border-b-2 border-amber-500 font-semibold'
              : 'hover:text-slate-200'
          }`}
        >
          部署与脚本包
        </button>
      </nav>

      {/* 区域 3: 参数设置与真实行情同步 */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          onClick={onOpenConfig}
          className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          title="策略参数设置"
          aria-label="策略参数设置"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          onClick={onOpenPython}
          className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors hidden sm:block cursor-pointer"
          title="查看 Python 实盘机器人与部署脚本"
          aria-label="查看 Python 实盘机器人与部署脚本"
        >
          <Code className="w-4 h-4" />
        </button>

        <button
          onClick={onRefreshData}
          disabled={isFetching}
          className="flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          <span>{isFetching ? '正在同步...' : '同步真实数据'}</span>
        </button>
      </div>
    </header>
  );
};
