import React from 'react';
import { RefreshCw, Settings } from 'lucide-react';
import { ServerConnectionStatus } from '../types/trading';

export type MainNavTab = 'chart' | 'signal' | 'live_orders' | 'deepseek_ai' | 'trades' | 'evolution';

interface TopBarProps {
  activeTab: MainNavTab;
  setActiveTab: (tab: MainNavTab) => void;
  activeSymbol?: string;
  monitoredCount?: number;
  timeframeLabel?: string;
  liveEventCount?: number;
  dataSource: 'live' | 'unconfigured' | 'error';
  serverStatus: ServerConnectionStatus;
  wsLive?: boolean;
  isFetching: boolean;
  onRefreshData: () => void;
  onOpenConfig: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  setActiveTab,
  activeSymbol = 'XAUUSDT',
  monitoredCount = 1,
  timeframeLabel = '5m',
  liveEventCount = 0,
  serverStatus,
  wsLive = false,
  isFetching,
  onRefreshData,
  onOpenConfig,
}) => {
  const navItems: { id: MainNavTab; label: string; shortLabel: string; badge?: number }[] = [
    { id: 'chart', label: 'K线行情图表', shortLabel: 'K线图' },
    { id: 'signal', label: '实时信号雷达', shortLabel: '信号雷达' },
    {
      id: 'live_orders',
      label: liveEventCount > 0 ? `⚡ 实盘真实开仓与订单 (${liveEventCount})` : '⚡ 实盘真实开仓与订单',
      shortLabel: liveEventCount > 0 ? `⚡ 实盘订单 (${liveEventCount})` : '⚡ 实盘订单',
      badge: liveEventCount,
    },
    { id: 'deepseek_ai', label: '🤖 DeepSeek 每日自进化', shortLabel: '🤖 DeepSeek' },
    { id: 'trades', label: '历史回测明细', shortLabel: '回测明细' },
    { id: 'evolution', label: '滚动进化 AI', shortLabel: 'AI进化' },
  ];

  return (
    <header className="bg-slate-900 border-b border-slate-800 text-slate-100 shrink-0">
      <div className="flex items-center justify-between gap-3 px-3 sm:px-6 py-2.5 sm:py-3.5">
        {/* 区域 1: 系统标识与后端安全状态 */}
        <div className="flex items-center gap-2.5 min-w-0">
          <a
            href="#chart"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('chart');
            }}
            className="text-sm sm:text-base font-bold tracking-tight text-white flex items-center gap-2 min-w-0"
          >
            <span className="w-6 h-6 rounded bg-amber-500/20 text-amber-400 flex items-center justify-center text-xs font-mono font-bold shrink-0">
              φ
            </span>
            <span className="truncate">多币种斐波那契自适应量化系统</span>
          </a>
          <div className="hidden xl:flex items-center gap-1.5 text-xs font-mono text-slate-400 shrink-0">
            <span className="text-amber-300 font-semibold">{activeSymbol}</span>
            <span>· {timeframeLabel} ({monitoredCount}标的)</span>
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

        {/* 区域 2 (桌面端): 核心功能导航 */}
        <nav aria-label="主导航" className="hidden lg:flex items-center gap-5 text-sm font-medium text-slate-400">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              aria-current={activeTab === item.id ? 'page' : undefined}
              className={`transition-colors whitespace-nowrap shrink-0 pb-0.5 cursor-pointer ${
                activeTab === item.id
                  ? 'text-white border-b-2 border-amber-500 font-semibold'
                  : 'hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* 区域 3: 参数设置与真实行情同步 */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenConfig}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            title="策略参数设置"
            aria-label="策略参数设置"
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onRefreshData}
            disabled={isFetching}
            className="flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{isFetching ? '正在同步...' : '同步真实数据'}</span>
            <span className="sm:hidden">{isFetching ? '同步中' : '同步'}</span>
          </button>
        </div>
      </div>

      {/* 移动端与平板端导航栏：支持横向切换视图，紧凑标签适配 390px 屏幕 */}
      <nav
        aria-label="移动端视图切换"
        className="flex lg:hidden items-center justify-between gap-2 px-3 sm:px-6 pb-2 pt-1 overflow-x-auto text-xs font-medium text-slate-400 border-t border-slate-800/60"
      >
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            aria-current={activeTab === item.id ? 'page' : undefined}
            className={`transition-colors whitespace-nowrap shrink-0 py-1 px-1 cursor-pointer ${
              activeTab === item.id
                ? 'text-amber-400 border-b-2 border-amber-400 font-semibold'
                : 'hover:text-slate-200'
            }`}
          >
            {item.shortLabel}
          </button>
        ))}
      </nav>
    </header>
  );
};
