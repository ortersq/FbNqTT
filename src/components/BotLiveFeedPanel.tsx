import React, { useState } from 'react';
import { BotEvent, BotLiveState } from '../types/trading';
import { getAssetUnit } from '../engine/symbolUtils';
import {
  Bell,
  BellRing,
  Bot,
  ChevronDown,
  ChevronUp,
  Send,
  ShieldAlert,
  TrendingUp,
  TrendingDown,
  CheckCircle2,
  XCircle,
  Clock,
} from 'lucide-react';

interface BotLiveFeedPanelProps {
  activeSymbol?: string;
  botState: BotLiveState | null;
  onRefreshBotState: () => void;
  onSendTelegramTest: () => Promise<{
    ok: boolean;
    message?: string;
    error?: string;
    telegramBound?: boolean;
  }>;
  onOpenLiveOrders?: () => void;
  onOpenDeepSeek?: () => void;
  defaultExpanded?: boolean;
}

function getEventBadgeStyle(type: BotEvent['type']) {
  switch (type) {
    case 'signal':
    case 'order_filled':
      return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
    case 'order_placed':
    case 'model_retrain':
    case 'telegram':
      return 'bg-sky-500/15 text-sky-400 border-sky-500/30';
    case 'ai_rejected':
    case 'order_canceled':
      return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
    case 'position_closed':
      return 'bg-slate-700/60 text-slate-200 border-slate-600';
    case 'order_error':
      return 'bg-rose-500/15 text-rose-400 border-rose-500/30';
    case 'deepseek_diagnosis':
    case 'deepseek_applied':
    case 'deepseek_reverted':
      return 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40 font-semibold';
    default:
      return 'bg-slate-800 text-slate-300 border-slate-700';
  }
}

function getEventTypeLabel(type: BotEvent['type']) {
  switch (type) {
    case 'signal':
      return '开仓信号';
    case 'order_placed':
      return '挂单委托';
    case 'order_filled':
      return '成交建仓';
    case 'order_canceled':
      return '超时撤单';
    case 'position_closed':
      return '平仓清理';
    case 'ai_rejected':
      return 'AI拦截';
    case 'order_error':
      return '执行异常';
    case 'model_retrain':
      return '自动进化';
    case 'telegram':
      return '通知绑定';
    case 'deepseek_diagnosis':
      return 'DeepSeek诊断';
    case 'deepseek_applied':
      return 'DeepSeek微调';
    case 'deepseek_reverted':
      return '恢复基准';
    default:
      return '系统事件';
  }
}

export const BotLiveFeedPanel: React.FC<BotLiveFeedPanelProps> = ({
  activeSymbol = 'XAUUSDT',
  botState,
  onSendTelegramTest,
  onOpenLiveOrders,
  onOpenDeepSeek,
  defaultExpanded = false,
}) => {
  const [expanded, setExpanded] = useState<boolean>(defaultExpanded);
  const [testingTg, setTestingTg] = useState<boolean>(false);
  const [tgFeedback, setTgFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const symSlice =
    botState?.symbolStates?.[activeSymbol] ??
    (botState?.symbol === activeSymbol ? botState : null);

  const lastBar = symSlice?.lastBar ?? null;
  const pos = symSlice?.position ?? { hasPos: false, side: null, contracts: 0, entryPrice: 0, pnl: 0 };
  const threshold = symSlice?.modelThreshold ?? botState?.modelThreshold ?? 0.5;
  const activeParamsSnap = symSlice?.adaptiveParams ?? botState?.adaptiveParams;
  const events = botState?.recentEvents ?? [];
  const telegramConfigured = Boolean(botState?.telegramConfigured);
  const telegramBound = Boolean(botState?.telegramBound);
  const botActive = Boolean(botState?.botProcessActive);
  const assetUnit = getAssetUnit(activeSymbol);

  const otherOpenPositions = Object.values(botState?.symbolStates ?? {}).filter(
    (s) => s.symbol !== activeSymbol && s.position?.hasPos
  );

  const handleTestTelegram = async () => {
    setTestingTg(true);
    setTgFeedback(null);
    try {
      const res = await onSendTelegramTest();
      if (res.ok) {
        setTgFeedback({
          ok: true,
          text: res.message || 'Telegram 测试推送已发送！',
        });
      } else {
        setTgFeedback({
          ok: false,
          text: res.error || '发送失败，请检查服务端配置。',
        });
      }
    } finally {
      setTestingTg(false);
    }
  };

  const candSig = lastBar?.candSignal ?? 0;
  const hasPosition = Boolean(pos?.hasPos);
  const isLongPos = pos.side?.toLowerCase() === 'long';

  return (
    <section
      aria-label="实盘机器人信号与开仓战报"
      className="mx-3 sm:mx-4 mt-2.5 bg-slate-900/95 border border-slate-800 rounded-xl shrink-0 overflow-hidden"
    >
      {/* 紧凑主栏：机器人状态、最新5m决策、真实持仓、Telegram 与战报展开按钮 */}
      <div className="px-3 sm:px-4 py-2.5 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 sm:gap-3">
        {/* 左侧：xau-bot 最新 5 分钟扫描决策 */}
        <div className="flex items-start sm:items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          <div
            className={`p-1.5 rounded-lg border shrink-0 ${
              candSig !== 0 && lastBar?.mlApproved
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                : botActive
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                  : 'bg-slate-800 border-slate-700 text-slate-400'
            }`}
          >
            <Bot className="w-4 h-4" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <span className="text-xs font-semibold text-white">实盘决策 ({activeSymbol})</span>
              <span
                className={`text-[11px] font-mono px-1.5 py-0.5 rounded border ${
                  botActive
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                {botActive ? '守护进程运行中' : '等待 xau-bot 上报'}
              </span>
              {lastBar && (
                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                  最近扫描:{' '}
                  {new Date(lastBar.timestamp).toLocaleTimeString([], {
                    hour12: false,
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  · 门槛 {(threshold * 100).toFixed(0)}%
                  {(lastBar.adaptiveParams || activeParamsSnap) && (
                    <>
                      {' '}· 动态:{' '}
                      {(lastBar.adaptiveParams ?? activeParamsSnap!).microMinWaveAtr.toFixed(2)}ATR
                      {' / '}TP {(lastBar.adaptiveParams ?? activeParamsSnap!).tpFibExt.toFixed(2)}
                      {' / '}RRR&ge;{(lastBar.adaptiveParams ?? activeParamsSnap!).minRrr.toFixed(2)}
                    </>
                  )}
                </span>
              )}
            </div>

            <p className="text-xs text-slate-200 font-mono break-words sm:truncate mt-0.5" title={lastBar?.decisionSummary || ''}>
              {lastBar
                ? lastBar.decisionSummary
                : `暂未收到 ${activeSymbol} 5m 收盘分析快照（若刚添加该币种，请等待下一根 5m 收盘或确认服务器上 xau-bot 已重启）。`}
            </p>
          </div>
        </div>

        {/* 右侧：当前实盘持仓 + Telegram 推送状态 + 展开实时战报 */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0 font-mono text-xs">
          {/* 实盘持仓状态 */}
          <div
            className={`px-3 py-1.5 rounded-lg border flex items-center gap-2 ${
              hasPosition
                ? isLongPos
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                : 'bg-slate-950 border-slate-800 text-slate-300'
            }`}
          >
            {hasPosition ? (
              isLongPos ? (
                <TrendingUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <TrendingDown className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              )
            ) : (
              <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span>
              {hasPosition
                ? `${assetUnit} 持仓: ${isLongPos ? '多' : '空'} ${pos.contracts} ${assetUnit} (${pos.pnl >= 0 ? '+' : ''}${pos.pnl.toFixed(2)} U)`
                : otherOpenPositions.length > 0
                  ? `${assetUnit} 空仓 · 其它 ${otherOpenPositions.length} 币持仓中`
                  : `${assetUnit} 实盘: 空仓观望`}
            </span>
          </div>

          {/* Telegram 状态徽标 + 测试按钮 */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800">
            {telegramBound ? (
              <BellRing className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : telegramConfigured ? (
              <Bell className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            )}
            <span
              className={
                telegramBound
                  ? 'text-emerald-400'
                  : telegramConfigured
                    ? 'text-amber-400'
                    : 'text-slate-400'
              }
            >
              {telegramBound
                ? 'TG 通知已绑定'
                : telegramConfigured
                  ? 'TG 待发 /start'
                  : 'TG 未配 Token'}
            </span>
            <button
              type="button"
              onClick={handleTestTelegram}
              disabled={testingTg}
              className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              <span>{testingTg ? '发送中...' : '测试推送'}</span>
            </button>
          </div>

          {/* 展开/收起实盘信号与开仓战报流水 */}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
          >
            <span>全币种开仓流水 ({events.length})</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {onOpenLiveOrders && (
            <button
              type="button"
              onClick={onOpenLiveOrders}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 transition-colors cursor-pointer"
            >
              <span>订单台账 &rarr;</span>
            </button>
          )}
        </div>
      </div>

      {/* Telegram 测试即时反馈栏 */}
      {tgFeedback && (
        <div
          className={`px-4 py-2 border-t text-xs flex items-center justify-between gap-2 ${
            tgFeedback.ok
              ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
              : 'bg-amber-500/10 border-amber-500/20 text-amber-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {tgFeedback.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{tgFeedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setTgFeedback(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            关闭
          </button>
        </div>
      )}

      {/* 展开后的信号与开平仓战报详情抽屉 */}
      {expanded && (
        <div className="border-t border-slate-800 bg-slate-950/70 px-4 py-3 max-h-56 overflow-y-auto">
          {events.length === 0 ? (
            <div className="text-xs text-slate-400 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>
                暂无实盘开仓或 AI 拦截事件记录。多币种引擎会同时监控全部选中合约，任一币种触发斐波那契信号或成交均会自动记录并推送至 Telegram。
              </span>
              {lastBar && (
                <span className="font-mono text-slate-500 shrink-0">
                  {activeSymbol} 波段: {lastBar.waveLabel} | 回撤 {lastBar.fibRatio !== null ? lastBar.fibRatio.toFixed(3) : '--'}
                </span>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {events.map((evt) => (
                <div
                  key={evt.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-slate-800 text-amber-300 border border-slate-700 shrink-0">
                      {evt.symbol || botState?.symbol || 'XAUUSDT'}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-mono border shrink-0 ${getEventBadgeStyle(
                        evt.type
                      )}`}
                    >
                      {getEventTypeLabel(evt.type)}
                    </span>
                    <span className="font-semibold text-white truncate">{evt.title}</span>
                    <span className="text-slate-400 font-mono truncate">{evt.detail}</span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    {new Date(evt.timestamp).toLocaleString([], {
                      month: '2-digit',
                      day: '2-digit',
                      hour12: false,
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
