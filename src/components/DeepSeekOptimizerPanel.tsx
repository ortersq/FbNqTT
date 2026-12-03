import React, { useState, useEffect, useCallback } from 'react';
import {
  DeepSeekReport,
  DeepSeekStatusResponse,
  DeepSeekOverrides,
} from '../types/trading';
import {
  fetchDeepSeekStatus,
  triggerDeepSeekAnalysis,
  applyDeepSeekOverrides,
  revertDeepSeekOverrides,
  fetchDeepSeekReports,
} from '../engine/binanceApi';
import {
  Brain,
  Bot,
  Sparkles,
  TrendingUp,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  Sliders,
  CheckCircle2,
  XCircle,
  HelpCircle,
  FileText,
  Clock,
  ArrowRight,
  Terminal,
  Zap,
} from 'lucide-react';

interface DeepSeekOptimizerPanelProps {
  onRefreshAll?: () => void;
}

export const DeepSeekOptimizerPanel: React.FC<DeepSeekOptimizerPanelProps> = ({
  onRefreshAll,
}) => {
  const [status, setStatus] = useState<DeepSeekStatusResponse | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState<boolean>(true);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [isReverting, setIsReverting] = useState<boolean>(false);
  const [days, setDays] = useState<number>(7);
  const [autoApplyOnAnalyze, setAutoApplyOnAnalyze] = useState<boolean>(false);
  const [currentReport, setCurrentReport] = useState<DeepSeekReport | null>(null);
  const [historyReports, setHistoryReports] = useState<Array<{
    filename: string;
    generatedAt: number;
    generatedAtIso: string;
    healthScore: number;
    summary: string;
    autoApplied: boolean;
  }>>([]);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const loadStatusAndReports = useCallback(async () => {
    setIsLoadingStatus(true);
    try {
      const [statusRes, reportsRes] = await Promise.all([
        fetchDeepSeekStatus(),
        fetchDeepSeekReports(),
      ]);
      if (statusRes) {
        setStatus(statusRes);
        if (statusRes.latestReport) {
          setCurrentReport(statusRes.latestReport);
        }
      }
      setHistoryReports(reportsRes);
    } catch (e: any) {
      console.error('加载 DeepSeek 状态失败:', e);
    } finally {
      setIsLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    loadStatusAndReports();
  }, [loadStatusAndReports]);

  const handleRunAnalysis = async () => {
    if (!status?.configured) {
      setActionMessage({
        type: 'error',
        text: '服务端尚未配置 DEEPSEEK_API_KEY。请在服务器 .env 中配置您的 DeepSeek API 密钥后重启。',
      });
      return;
    }

    setIsAnalyzing(true);
    setActionMessage({
      type: 'info',
      text: `正在调用 DeepSeek (${status.model}) 深度分析最近 ${days} 天开平仓、盈亏与手续费归因，请稍候约 10~25 秒...`,
    });

    try {
      const res = await triggerDeepSeekAnalysis(days, autoApplyOnAnalyze);
      if (res.ok && res.report) {
        setCurrentReport(res.report);
        setActionMessage({
          type: 'success',
          text: `DeepSeek 诊断完成！健康评分: ${res.report.healthScore}/100。${res.report.autoApplied ? '已根据安全边界自动落地调优参数！' : '可核对下方参数对比后一键应用。'}`,
        });
        await loadStatusAndReports();
        onRefreshAll?.();
      } else {
        setActionMessage({
          type: 'error',
          text: res.error || 'DeepSeek 智能诊断未能生成有效结果。',
        });
      }
    } catch (e: any) {
      setActionMessage({
        type: 'error',
        text: e?.message || '请求 DeepSeek 分析接口失败',
      });
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleApplyProposed = async () => {
    if (!currentReport || !currentReport.validatedParameters) return;
    setIsApplying(true);
    try {
      const res = await applyDeepSeekOverrides(
        currentReport.validatedParameters,
        currentReport.proposedEngines,
        currentReport.summary
      );
      if (res.ok) {
        setActionMessage({
          type: 'success',
          text: '已成功将 DeepSeek 优化参数安全写入策略配置，实盘机器人与前端引擎已自动热重载！',
        });
        await loadStatusAndReports();
        onRefreshAll?.();
      } else {
        setActionMessage({
          type: 'error',
          text: res.error || '应用参数失败',
        });
      }
    } catch (e: any) {
      setActionMessage({
        type: 'error',
        text: e?.message || '应用参数网络异常',
      });
    } finally {
      setIsApplying(false);
    }
  };

  const handleRevertDefaults = async () => {
    if (!confirm('确定要清除 DeepSeek 微调覆盖，恢复官方默认基准策略参数吗？')) return;
    setIsReverting(true);
    try {
      const res = await revertDeepSeekOverrides();
      if (res.ok) {
        setActionMessage({
          type: 'success',
          text: '已成功清除微调参数覆盖，策略已恢复官方默认基准配置。',
        });
        await loadStatusAndReports();
        onRefreshAll?.();
      } else {
        setActionMessage({
          type: 'error',
          text: res.error || '恢复默认失败',
        });
      }
    } catch (e: any) {
      setActionMessage({
        type: 'error',
        text: e?.message || '恢复默认网络异常',
      });
    } finally {
      setIsReverting(false);
    }
  };

  const metrics = currentReport?.metricsSnapshot;
  const healthScore = currentReport?.healthScore ?? 75;
  const validatedParams = currentReport?.validatedParameters ?? {};
  const currentOverrides = status?.overrides?.parameters ?? {};
  const bounds = status?.safetyBounds ?? {};

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-5 space-y-4 text-slate-100">
      {/* 顶部主横幅与配置状态 */}
      <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-slate-900 via-slate-900 to-indigo-950/40 border border-slate-800 shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 flex items-center justify-center shrink-0">
              <Brain className="w-6 h-6 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-bold text-white tracking-tight">
                  DeepSeek AI 每日智能诊断与代码自适应改进
                </h2>
                <span
                  className={`px-2 py-0.5 rounded text-[11px] font-semibold font-mono ${
                    status?.configured
                      ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-400'
                      : 'bg-amber-500/15 border border-amber-500/30 text-amber-400'
                  }`}
                >
                  {status?.configured ? `已连接 (${status.model})` : '待在 .env 配置 API KEY'}
                </span>
                {status?.overrides && Object.keys(status.overrides.parameters || {}).length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[11px] font-semibold">
                    已生效 DeepSeek 微调
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                每天根据实盘已实现盈亏、手续费、开平仓与插针扫损数据，由 DeepSeek 大模型自动进行量化归因并提出参数优化方案，经数学安全边界校验后安全落地。
              </p>
            </div>
          </div>

          {/* 运行诊断主操作按钮 */}
          <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
              disabled={isAnalyzing}
            >
              <option value={1}>最近 1 天 (日内)</option>
              <option value={7}>最近 7 天 (周度)</option>
              <option value={14}>最近 14 天 (双周)</option>
              <option value={30}>最近 30 天 (月度)</option>
            </select>

            <button
              onClick={handleRunAnalysis}
              disabled={isAnalyzing || !status?.configured}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white transition-all shadow-md cursor-pointer ${
                status?.configured
                  ? 'bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 disabled:opacity-50'
                  : 'bg-slate-800 text-slate-400 cursor-not-allowed'
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isAnalyzing ? 'animate-spin' : ''}`} />
              <span>{isAnalyzing ? 'DeepSeek 正在诊断...' : '立即执行智能诊断'}</span>
            </button>
          </div>
        </div>

        {/* 提示消息 */}
        {actionMessage && (
          <div
            className={`p-3 rounded-xl border text-xs leading-relaxed flex items-start justify-between gap-2 ${
              actionMessage.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : actionMessage.type === 'error'
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                : 'bg-indigo-500/10 border-indigo-500/30 text-indigo-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {actionMessage.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" />
              ) : actionMessage.type === 'error' ? (
                <XCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
              ) : (
                <Sparkles className="w-4 h-4 shrink-0 text-indigo-400 mt-0.5" />
              )}
              <span>{actionMessage.text}</span>
            </div>
            <button
              onClick={() => setActionMessage(null)}
              className="text-slate-400 hover:text-white text-xs shrink-0 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* 自动化调度状态小栏 */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800/80 text-xs font-mono text-slate-400">
          <div className="flex items-center gap-4 flex-wrap">
            <span>
              调度机制: <strong className="text-slate-200">每 24 小时后台自动分析</strong>
            </span>
            <span>
              自动应用: <strong className={status?.autoOptimize ? 'text-emerald-400' : 'text-amber-400'}>{status?.autoOptimize ? '已开启 (安全边界自动采纳)' : '手动审批模式'}</strong>
            </span>
            <span>
              目标控制台: <strong className="text-slate-300">{status?.targetUrl || 'http://127.0.0.1:3000'}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-500">
              上次分析时间: {currentReport ? currentReport.generatedAtIso : '暂无运行记录'}
            </span>
          </div>
        </div>
      </div>

      {/* 核心指标与健康评分卡片 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* 健康评分卡 */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
            <span>策略综合健康评分</span>
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold font-mono ${
                healthScore >= 80
                  ? 'text-emerald-400'
                  : healthScore >= 60
                  ? 'text-amber-400'
                  : 'text-rose-400'
              }`}
            >
              {healthScore}
            </span>
            <span className="text-xs text-slate-500 font-mono">/ 100</span>
            <span
              className={`text-xs px-1.5 py-0.5 rounded font-semibold ml-auto ${
                healthScore >= 80
                  ? 'bg-emerald-500/10 text-emerald-300'
                  : healthScore >= 60
                  ? 'bg-amber-500/10 text-amber-300'
                  : 'bg-rose-500/10 text-rose-300'
              }`}
            >
              {healthScore >= 80 ? '健康稳健' : healthScore >= 60 ? '需微调优化' : '高风险警报'}
            </span>
          </div>
          <div className="w-full bg-slate-950 rounded-full h-1.5 overflow-hidden">
            <div
              className={`h-full transition-all duration-500 ${
                healthScore >= 80 ? 'bg-emerald-400' : healthScore >= 60 ? 'bg-amber-400' : 'bg-rose-400'
              }`}
              style={{ width: `${Math.min(100, Math.max(5, healthScore))}%` }}
            />
          </div>
        </div>

        {/* 胜率与交易样本卡 */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
            <span>取证窗口已平仓账单</span>
            <span className="text-slate-500">最近 {days} 天</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono text-white">
              {metrics ? `${metrics.winRatePct}%` : '--'}
            </span>
            <span className="text-xs text-slate-400 font-mono">胜率</span>
          </div>
          <div className="text-xs font-mono text-slate-400">
            {metrics ? (
              <span>
                {metrics.winCount} 盈 / {metrics.lossCount} 亏 (共 {metrics.totalTrades} 笔)
              </span>
            ) : (
              '点击立即执行拉取账单'
            )}
          </div>
        </div>

        {/* 盈亏覆盖比 (Payoff Ratio) */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
            <span>盈亏覆盖比 (均盈/均亏)</span>
            <TrendingUp className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold font-mono ${
                metrics && metrics.payoffRatio >= 1.75
                  ? 'text-emerald-400'
                  : metrics && metrics.payoffRatio >= 1.2
                  ? 'text-amber-300'
                  : 'text-rose-400'
              }`}
            >
              {metrics ? `${metrics.payoffRatio}x` : '--'}
            </span>
            <span className="text-xs text-slate-500 font-mono">基准 ≥1.75x</span>
          </div>
          <div className="text-xs font-mono text-slate-400 truncate">
            {metrics
              ? `均盈 $${metrics.avgWin.toFixed(2)} / 均亏 $${metrics.avgLoss.toFixed(2)}`
              : '盈利能否覆盖亏损'}
          </div>
        </div>

        {/* 手续费磨损比 */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
            <span>手续费占毛利磨损比</span>
            <AlertTriangle className={`w-4 h-4 ${metrics && metrics.feeDragPct > 30 ? 'text-rose-400' : 'text-slate-400'}`} />
          </div>
          <div className="flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold font-mono ${
                metrics && metrics.feeDragPct <= 20
                  ? 'text-emerald-400'
                  : metrics && metrics.feeDragPct <= 35
                  ? 'text-amber-400'
                  : 'text-rose-400'
              }`}
            >
              {metrics ? `${metrics.feeDragPct}%` : '--'}
            </span>
            <span className="text-xs text-slate-500 font-mono">磨损率</span>
          </div>
          <div className="text-xs font-mono text-slate-400 truncate">
            {metrics ? `累计手续费 -$${metrics.totalFees.toFixed(2)}` : '双边 Taker 费用监控'}
          </div>
        </div>
      </div>

      {/* DeepSeek 核心诊断报告卡片 */}
      <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-400" />
            <h3 className="font-bold text-white text-sm">DeepSeek 深度量化诊断与策略改进建议</h3>
          </div>
          <span className="text-xs font-mono text-slate-400">
            {currentReport ? currentReport.generatedAtIso : '等待首次诊断'}
          </span>
        </div>

        {/* 核心结论摘要 */}
        {currentReport?.summary && (
          <div className="p-3.5 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-xs text-indigo-100 leading-relaxed font-sans">
            <span className="font-semibold text-indigo-300 mr-1.5">💡 诊断总览:</span>
            {currentReport.summary}
          </div>
        )}

        {/* 核心发现列表 */}
        {currentReport?.keyFindings && currentReport.keyFindings.length > 0 && (
          <div className="space-y-1.5">
            <h4 className="text-xs font-semibold text-amber-400 uppercase tracking-wider font-mono">
              关键发现与归因剖析 (Key Findings)
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
              {currentReport.keyFindings.map((finding, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 flex items-start gap-2"
                >
                  <span className="text-amber-400 font-bold shrink-0">{idx + 1}.</span>
                  <span className="leading-relaxed">{finding}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 代码层面改进思路 */}
        {currentReport?.codeRecommendations && currentReport.codeRecommendations.length > 0 && (
          <div className="space-y-1.5">
            <h4 className="text-xs font-semibold text-cyan-400 uppercase tracking-wider font-mono">
              策略代码与执行逻辑改进方向 (Code & Logic Improvements)
            </h4>
            <div className="space-y-1.5 text-xs">
              {currentReport.codeRecommendations.map((rec, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-lg bg-slate-950 border border-slate-800/80 text-slate-300 flex items-start gap-2"
                >
                  <Zap className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{rec}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 完整 Markdown 详细分析折叠面板 */}
        {currentReport?.markdownReport && (
          <details className="pt-2 border-t border-slate-800 text-xs">
            <summary className="font-mono text-slate-400 hover:text-white cursor-pointer py-1 select-none">
              查看 DeepSeek 完整原生诊断报告全文 &darr;
            </summary>
            <div className="mt-3 p-4 rounded-xl bg-slate-950 border border-slate-800 font-mono text-slate-300 whitespace-pre-wrap leading-relaxed text-[11px] max-h-96 overflow-y-auto">
              {currentReport.markdownReport}
            </div>
          </details>
        )}
      </div>

      {/* 参数微调对照表与安全落地控制台 */}
      <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h3 className="font-bold text-white text-sm flex items-center gap-2">
              <Sliders className="w-4 h-4 text-amber-400" />
              <span>参数自适应调优对照表（数学安全边界防穿仓保护）</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              每个建议参数均由内置安全防护边界（Safety Bounds）进行范围约束，杜绝恶劣市况过度加仓或止损过小。
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {status?.overrides && Object.keys(status.overrides.parameters || {}).length > 0 && (
              <button
                onClick={handleRevertDefaults}
                disabled={isReverting}
                className="px-3 py-1.5 text-xs font-semibold text-rose-300 hover:text-rose-200 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 rounded-lg transition-colors cursor-pointer"
              >
                {isReverting ? '正在恢复...' : '恢复官方默认基准'}
              </button>
            )}

            <button
              onClick={handleApplyProposed}
              disabled={isApplying || Object.keys(validatedParams).length === 0}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-lg transition-colors cursor-pointer shadow"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isApplying ? '正在热更新...' : '一键安全应用到实盘'}</span>
            </button>
          </div>
        </div>

        {/* 参数对照表格 */}
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-left text-xs font-mono">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[11px] border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-3">参数名称与量化作用</th>
                <th className="py-2.5 px-3">当前生效值</th>
                <th className="py-2.5 px-3">DeepSeek 推荐值</th>
                <th className="py-2.5 px-3">调整方向</th>
                <th className="py-2.5 px-3">安全防护区间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 bg-slate-900/60">
              {Object.entries(bounds).map(([key, [minV, maxV, desc]]) => {
                const currentVal = (currentOverrides as any)[key] ?? (metrics?.currentParams as any)?.[key] ?? '--';
                const proposedVal = (validatedParams as any)[key];
                const hasProposed = proposedVal !== undefined;
                const isNumeric = typeof currentVal === 'number' && typeof proposedVal === 'number';

                let dirLabel = '⏸️ 保持';
                let dirClass = 'text-slate-400';
                if (isNumeric) {
                  if (proposedVal > currentVal) {
                    dirLabel = '📈 上调提高';
                    dirClass = 'text-emerald-400';
                  } else if (proposedVal < currentVal) {
                    dirLabel = '📉 下调收紧';
                    dirClass = 'text-amber-400';
                  }
                }

                return (
                  <tr key={key} className="hover:bg-slate-800/40 transition-colors">
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-white font-sans">{desc}</div>
                      <div className="text-[10px] text-slate-500 font-mono">{key}</div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-300">
                      {typeof currentVal === 'number'
                        ? key === 'min_sl_pct'
                          ? `${(currentVal * 100).toFixed(2)}% (${currentVal})`
                          : currentVal
                        : currentVal}
                    </td>
                    <td className="py-2.5 px-3">
                      {hasProposed ? (
                        <span className="font-bold text-indigo-300">
                          {key === 'min_sl_pct'
                            ? `${(proposedVal * 100).toFixed(2)}% (${proposedVal})`
                            : proposedVal}
                        </span>
                      ) : (
                        <span className="text-slate-500">维持现状</span>
                      )}
                    </td>
                    <td className={`py-2.5 px-3 font-semibold ${hasProposed ? dirClass : 'text-slate-500'}`}>
                      {hasProposed ? dirLabel : '维持基准'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-400 text-[11px]">
                      [{key === 'min_sl_pct' ? `${(minV * 100).toFixed(2)}%` : minV} ~ {key === 'min_sl_pct' ? `${(maxV * 100).toFixed(2)}%` : maxV}]
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* 校验警告提示 */}
        {currentReport?.validationWarnings && currentReport.validationWarnings.length > 0 && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-200 space-y-1">
            <div className="font-semibold flex items-center gap-1.5 text-amber-400">
              <ShieldCheck className="w-4 h-4" />
              <span>安全边界防护生效记录 (Auto-Clamped to Safety Bounds):</span>
            </div>
            {currentReport.validationWarnings.map((w, idx) => (
              <div key={idx} className="font-mono text-[11px] text-amber-300">
                • {w}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 历史诊断报告时间轴 */}
      {historyReports.length > 0 && (
        <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
            <h3 className="font-bold text-white text-sm flex items-center gap-2">
              <Clock className="w-4 h-4 text-cyan-400" />
              <span>历史诊断与自适应改进时间轴 ({historyReports.length} 份报告)</span>
            </h3>
            <span className="text-xs text-slate-500 font-mono">保存在 data/deepseek_reports/</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {historyReports.map((h, idx) => (
              <div
                key={idx}
                className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
                  <span>{h.generatedAtIso || h.filename}</span>
                  <span
                    className={`font-bold px-1.5 py-0.2 rounded ${
                      h.healthScore >= 80
                        ? 'bg-emerald-500/10 text-emerald-300'
                        : h.healthScore >= 60
                        ? 'bg-amber-500/10 text-amber-300'
                        : 'bg-rose-500/10 text-rose-300'
                    }`}
                  >
                    {h.healthScore}分
                  </span>
                </div>
                <p className="text-slate-300 line-clamp-2 leading-relaxed">{h.summary}</p>
                <div className="flex items-center justify-between text-[10px] text-slate-500 pt-1 border-t border-slate-900">
                  <span>{h.autoApplied ? '✅ 已自动落地' : '⏸️ 手动审查'}</span>
                  <span className="font-mono truncate">{h.filename}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 服务器配置指导卡片 */}
      <div className="p-4 sm:p-5 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
        <div className="flex items-center gap-2 text-indigo-400 font-bold text-xs uppercase tracking-wider">
          <Terminal className="w-4 h-4" />
          <span>服务端 DeepSeek API 环境变量配置指南 (仅在宿主机 .env 中维护，绝不暴露到前端)</span>
        </div>
        <p className="text-xs text-slate-300 leading-relaxed">
          若尚未配置 DeepSeek API Key，请在云服务器上编辑项目根目录下的 <code className="text-amber-300 bg-slate-900 px-1 py-0.5 rounded">.env</code> 填入密钥：
        </p>
        <pre className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
{`# 1. 打开服务端配置文件
nano /root/FbNqTT/.env

# 2. 填入您的 DeepSeek API 密钥与运行模式
DEEPSEEK_API_KEY="sk-您的DeepSeek密钥"
DEEPSEEK_BASE_URL="https://api.deepseek.com"
DEEPSEEK_MODEL="deepseek-chat"                # 可选 deepseek-chat 或 deepseek-reasoner
DEEPSEEK_AUTO_OPTIMIZE_ENABLED=true           # true=每日自动安全微调，false=仅出报告
DEEPSEEK_OPTIMIZE_INTERVAL_HOURS=24           # 每日执行周期 (默认24小时)

# 3. 重启前后端进程生效
pm2 restart xau-web xau-bot && pm2 save`}
        </pre>
      </div>
    </div>
  );
};
