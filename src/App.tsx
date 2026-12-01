import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  BotLiveState,
  Candle,
  DEFAULT_CONFIG,
  Signal,
  StrategyConfig,
  BacktestSummary,
  ServerConnectionStatus,
  WsTelemetry,
} from './types/trading';
import {
  fetchServerStatus,
  fetchBinanceXauKlines,
  fetchBotState,
  sendTelegramNotification,
  sendTelegramTest,
  subscribeKlineStream,
} from './engine/binanceApi';
import { buildTelegramPayloadFromSignal } from './engine/signalNotifier';
import {
  extractFeatures,
  generateCandidateSignals,
} from './engine/fibonacciEngine';
import {
  optimizeSignalParameters,
  runWalkForwardEvolution,
  simulatePortfolio,
} from './engine/mlEvolver';
import { TopBar } from './components/TopBar';
import { CandleChart } from './components/CandleChart';
import { EvolutionPanel } from './components/EvolutionPanel';
import { LiveSignalCard } from './components/LiveSignalCard';
import { TradeHistoryTable } from './components/TradeHistoryTable';
import { PythonCodeModal } from './components/PythonCodeModal';
import { StrategyConfigModal } from './components/StrategyConfigModal';
import { BotLiveFeedPanel } from './components/BotLiveFeedPanel';
import {
  Shield,
  ShieldCheck,
  Server,
  TrendingUp,
  Cpu,
  Layers,
  RefreshCw,
  AlertCircle,
  Terminal,
  Activity,
  Radio,
  Clock,
} from 'lucide-react';

export default function App() {
  const [activeTab, setActiveTab] = useState<'chart' | 'evolution' | 'signal' | 'trades' | 'python'>('chart');
  const [config, setConfig] = useState<StrategyConfig>(DEFAULT_CONFIG);
  const [serverStatus, setServerStatus] = useState<ServerConnectionStatus>({
    configured: false,
    isTestnet: true,
    symbol: 'XAUUSDT',
    interval: '5m',
  });
  const [statusLoaded, setStatusLoaded] = useState<boolean>(false);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [dataSource, setDataSource] = useState<'live' | 'unconfigured' | 'error'>('unconfigured');
  const [fetchError, setFetchError] = useState<string>('');
  const [isFetching, setIsFetching] = useState<boolean>(false);
  const [isLearning, setIsLearning] = useState<boolean>(false);
  const [isConfigOpen, setIsConfigOpen] = useState<boolean>(false);
  const [isPythonModalOpen, setIsPythonModalOpen] = useState<boolean>(false);
  const [selectedSignal, setSelectedSignal] = useState<Signal | null>(null);
  const [wsLive, setWsLive] = useState<boolean>(false);
  const [liveTickCandle, setLiveTickCandle] = useState<Candle | null>(null);
  const [wsTelemetry, setWsTelemetry] = useState<WsTelemetry>({
    wsConnected: false,
    wsPacketCount: 0,
    wsHeartbeatIntervalMs: 25000,
    wsLastMessageAt: null,
  });
  const [botState, setBotState] = useState<BotLiveState | null>(null);
  const [nowClockMs, setNowClockMs] = useState<number>(() => Date.now());
  const lastWsClosedBarTsRef = useRef<number | null>(null);
  const notifiedSignalKeysRef = useRef<Set<string>>(new Set());

  const refreshBotStateOnly = useCallback(async () => {
    const nextBotState = await fetchBotState();
    if (nextBotState) {
      setBotState(nextBotState);
    }
  }, []);

  // 向服务端查询配置状态并在已配置时拉取真实 K线与实盘机器人战报
  const handleRefreshData = useCallback(async () => {
    setIsFetching(true);
    setFetchError('');
    try {
      const [status, latestBotState] = await Promise.all([
        fetchServerStatus(),
        fetchBotState(),
      ]);
      setServerStatus(status);
      setStatusLoaded(true);
      if (latestBotState) {
        setBotState(latestBotState);
      }
      setWsTelemetry({
        wsConnected: Boolean(status.wsConnected),
        wsPacketCount: status.wsPacketCount ?? 0,
        wsHeartbeatIntervalMs: status.wsHeartbeatIntervalMs ?? 25000,
        wsLastMessageAt: status.wsLastMessageAt ?? null,
      });

      if (!status.configured) {
        setDataSource('unconfigured');
        setCandles([]);
        return;
      }

      const res = await fetchBinanceXauKlines(4500);
      setDataSource(res.source);
      if (res.source === 'live') {
        setCandles(res.candles);
        setFetchError('');
      } else {
        setCandles([]);
        setFetchError(res.error || '无法从币安拉取真实行情');
      }
    } catch (e: any) {
      setDataSource('error');
      setFetchError(e?.message || '服务端连接异常');
    } finally {
      setIsFetching(false);
    }
  }, []);

  useEffect(() => {
    handleRefreshData();
  }, [handleRefreshData]);

  // 本地每秒刷新一次相对时间，用于实时显示距上次接收 K 线包的秒数
  useEffect(() => {
    if (!serverStatus.configured) return;
    const timer = setInterval(() => {
      setNowClockMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [serverStatus.configured]);

  // 订阅后端共享 Binance WebSocket 的 SSE 实时行情推送与实盘战报流，彻底告别前端轮询
  useEffect(() => {
    if (!serverStatus.configured) return;

    const unsubscribe = subscribeKlineStream(
      ({ isFinal, candle }) => {
        if (isFinal) {
          lastWsClosedBarTsRef.current = candle.timestamp;
          setLiveTickCandle(null);
          setCandles((prev) => {
            if (prev.length === 0) return [candle];
            const last = prev[prev.length - 1];
            if (last.timestamp === candle.timestamp) {
              return [...prev.slice(0, -1), candle];
            }
            if (candle.timestamp > last.timestamp) {
              const next = [...prev, candle];
              return next.length > 4500 ? next.slice(next.length - 4500) : next;
            }
            return prev;
          });
        } else {
          setLiveTickCandle(candle);
        }
      },
      (connected) => setWsLive(connected),
      (telemetry) => setWsTelemetry(telemetry),
      (nextBotState) => setBotState(nextBotState)
    );

    return () => {
      unsubscribe();
    };
  }, [serverStatus.configured]);

  // 基于真实 K线同步计算双层自适应参数、斐波那契特征与 Walk-Forward 滚动进化模型
  const pipeline = useMemo(() => {
    if (candles.length < 50) return null;

    const { optimizedConfig: effectiveConfig, snapshot: adaptiveSnapshot } = optimizeSignalParameters(candles, config);

    const {
      features,
      atr,
      microZz,
      ema50,
      ema200,
      ema600,
    } = extractFeatures(candles, effectiveConfig);

    const rawSignals = generateCandidateSignals(candles, features, atr, microZz, effectiveConfig, false);

    const trainBars = Math.min(1200, Math.floor(candles.length * 0.45));
    const stepBars = Math.max(150, Math.floor(candles.length * 0.1));

    const { evolvedSignals, slices, currentThreshold } = runWalkForwardEvolution(
      candles,
      features,
      rawSignals,
      effectiveConfig,
      trainBars,
      stepBars,
      effectiveConfig.maxHoldBars
    );

    const baseSummary = simulatePortfolio(evolvedSignals, effectiveConfig, false, '纯斐波那契规则');
    const mlSummary = simulatePortfolio(evolvedSignals, effectiveConfig, true, '自适应进化 AI');

    return {
      features,
      atr,
      activeWaves: microZz.activeWaves,
      ema50,
      ema200,
      ema600,
      signals: evolvedSignals,
      slices,
      currentThreshold,
      baseSummary,
      mlSummary,
      effectiveConfig,
      adaptiveSnapshot,
    };
  }, [candles, config]);

  // WebSocket 收盘新信号检测：当最新 WebSocket 收盘 K 线触发开仓或平仓信号时自动推送到 Telegram
  useEffect(() => {
    if (!serverStatus.configured || !pipeline) return;
    const closedTs = lastWsClosedBarTsRef.current;
    if (closedTs === null) return;

    const eq = pipeline.mlSummary.finalEquity || config.initialCapital;
    const accountPnl = botState?.position?.hasPos
      ? botState.position.pnl
      : eq - config.initialCapital;
    const accountPnlPct = pipeline.mlSummary.netReturnPct;

    for (const sig of pipeline.signals) {
      if (!sig.mlApproved) continue;

      if (sig.timestamp === closedTs) {
        const openKey = `ws-open-${sig.id}-${closedTs}`;
        if (!notifiedSignalKeysRef.current.has(openKey)) {
          notifiedSignalKeysRef.current.add(openKey);
          void sendTelegramNotification(
            buildTelegramPayloadFromSignal({
              signal: sig,
              symbol: serverStatus.symbol || 'XAUUSDT',
              action: 'OPEN',
              accountPnl,
              accountPnlPct,
              accountEquity: eq,
            })
          );
        }
      }

      if (sig.exitTimestamp === closedTs) {
        const closeKey = `ws-close-${sig.id}-${closedTs}`;
        if (!notifiedSignalKeysRef.current.has(closeKey)) {
          notifiedSignalKeysRef.current.add(closeKey);
          void sendTelegramNotification(
            buildTelegramPayloadFromSignal({
              signal: sig,
              symbol: serverStatus.symbol || 'XAUUSDT',
              action: 'CLOSE',
              accountPnl,
              accountPnlPct,
              accountEquity: eq,
            })
          );
        }
      }
    }
  }, [pipeline, serverStatus.configured, serverStatus.symbol, botState, config.initialCapital]);

  const handleTriggerRelearn = () => {
    setIsLearning(true);
    handleRefreshData().finally(() => {
      setIsLearning(false);
    });
  };

  const handleSaveConfig = (newCfg: StrategyConfig) => {
    setConfig(newCfg);
  };

  const safeSignals = pipeline?.signals || [];
  const safeWaves = pipeline?.activeWaves || [];
  const safeEma50 = pipeline?.ema50 || [];
  const safeEma200 = pipeline?.ema200 || [];
  const safeEma600 = pipeline?.ema600 || [];
  const safeSlices = pipeline?.slices || [];
  const safeThreshold = pipeline?.currentThreshold ?? 0.42;
  const effectiveConfig = pipeline?.effectiveConfig ?? config;
  const adaptiveSnapshot = pipeline?.adaptiveSnapshot ?? null;

  const defaultSummary: BacktestSummary = {
    name: '等待数据',
    initialCapital: 10000,
    finalEquity: 10000,
    netReturnPct: 0,
    maxDrawdownPct: 0,
    annualizedSharpe: 0,
    totalTrades: 0,
    winRatePct: 0,
    profitFactor: 1,
    avgR: 0,
    totalFeesPaid: 0,
    tpCount: 0,
    slCount: 0,
    timeoutCount: 0,
    equityCurve: [],
    trades: [],
  };

  const baseSummary = pipeline?.baseSummary || defaultSummary;
  const mlSummary = pipeline?.mlSummary || defaultSummary;

  const latestCandle = useMemo(() => {
    if (liveTickCandle) return liveTickCandle;
    return candles.length > 0
      ? candles[candles.length - 1]
      : { timestamp: Date.now(), open: 0, high: 0, low: 0, close: 0, volume: 0 };
  }, [candles, liveTickCandle]);

  const latestFeature = useMemo(() => {
    const fList = pipeline?.features || [];
    return fList.length > 0
      ? fList[fList.length - 1]
      : {
          fibRatio: 0.5,
          minFibDist: 0.0,
          waveHeightAtr: 3.0,
          waveDir: 1,
          mesoFibRatio: 0.5,
          fibAligned: 1,
          bodyRatio: 0.4,
          upperWick: 0.1,
          lowerWick: 0.4,
          candleSizeAtr: 1.0,
          prevBodyRatio: -0.2,
          volRatio: 1.2,
          takerBuyRatio: 0.52,
          atrPct: 0.0015,
          ema50Dist: 0.5,
          ema200Dist: 1.0,
          ema600Dist: 1.5,
          rsi: 50,
          adx: 22,
          hourSin: 0.5,
          hourCos: 0.8,
          isWeekend: 0,
          rrr: 2.0,
        };
  }, [pipeline?.features]);

  const latestWave = useMemo(() => {
    if (safeWaves.length === 0) return null;
    return safeWaves[safeWaves.length - 1];
  }, [safeWaves]);

  const latestSignal = useMemo(() => {
    if (safeSignals.length === 0) return null;
    return safeSignals[safeSignals.length - 1];
  }, [safeSignals]);

  const lastMsgAgeSec =
    wsTelemetry.wsLastMessageAt !== null
      ? Math.max(0, Math.floor((nowClockMs - wsTelemetry.wsLastMessageAt) / 1000))
      : null;

  const isWsHealthy =
    wsTelemetry.wsConnected &&
    wsLive &&
    lastMsgAgeSec !== null &&
    lastMsgAgeSec <= 60;

  return (
    <div className="flex flex-col min-h-screen md:h-screen w-full bg-slate-950 text-slate-100 overflow-x-hidden md:overflow-hidden font-sans antialiased">
      {/* 顶部导航与服务端连接状态 */}
      <TopBar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        dataSource={dataSource}
        serverStatus={serverStatus}
        wsLive={wsLive && wsTelemetry.wsConnected}
        isFetching={isFetching}
        onRefreshData={handleRefreshData}
        onOpenConfig={() => setIsConfigOpen(true)}
        onOpenPython={() => setIsPythonModalOpen(true)}
      />

      {/* 主视图区域 */}
      <main className="flex-1 flex flex-col md:overflow-hidden relative">
        {serverStatus.configured && (
          <>
            <section
              aria-label="系统吞吐监控"
              className="mx-3 sm:mx-4 mt-3 px-3 sm:px-4 py-2.5 bg-slate-900/90 border border-slate-800 rounded-xl shrink-0"
            >
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 shrink-0">
                  <div
                    className={`p-1.5 rounded-lg border ${
                      isWsHealthy
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                        : wsTelemetry.wsConnected
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-400'
                    }`}
                  >
                    <Activity className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-xs font-semibold text-white">系统吞吐监控</h2>
                      <span
                        className={`text-[11px] font-mono px-1.5 py-0.5 rounded ${
                          isWsHealthy
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : wsTelemetry.wsConnected && lastMsgAgeSec === null
                              ? 'bg-sky-500/15 text-sky-400'
                              : wsTelemetry.wsConnected
                                ? 'bg-amber-500/15 text-amber-400'
                                : 'bg-rose-500/15 text-rose-400'
                        }`}
                      >
                        {isWsHealthy
                          ? '数据源健康'
                          : wsTelemetry.wsConnected && lastMsgAgeSec === null
                            ? '等待首包到达'
                            : wsTelemetry.wsConnected
                              ? '推送静默告警'
                              : 'WS 重连中'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 font-mono">
                      币安 /market/ws/xauusdt@kline_5m 实时行情链路诊断
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                  <div className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800/80 flex items-center gap-2">
                    <Radio
                      className={`w-3.5 h-3.5 shrink-0 ${
                        wsTelemetry.wsConnected && wsLive
                          ? 'text-emerald-400'
                          : wsTelemetry.wsConnected
                            ? 'text-amber-400'
                            : 'text-rose-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500">WebSocket 状态</div>
                      <div
                        className={`font-semibold truncate ${
                          wsTelemetry.wsConnected && wsLive
                            ? 'text-emerald-400'
                            : wsTelemetry.wsConnected
                              ? 'text-amber-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {wsTelemetry.wsConnected && wsLive
                          ? '已连接 (实时推送)'
                          : wsTelemetry.wsConnected
                            ? '上游已连 / SSE重连中'
                            : '未连接 / 重连中'}
                      </div>
                    </div>
                  </div>

                  <div className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800/80 flex items-center gap-2">
                    <Layers className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500">累计接收 K 线包</div>
                      <div className="font-semibold text-white truncate">
                        {wsTelemetry.wsPacketCount.toLocaleString()} 包
                      </div>
                    </div>
                  </div>

                  <div className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800/80 flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500">心跳保活间隔</div>
                      <div className="font-semibold text-slate-200 truncate">
                        {(wsTelemetry.wsHeartbeatIntervalMs / 1000).toFixed(0)} 秒
                      </div>
                    </div>
                  </div>

                  <div className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800/80 flex items-center gap-2">
                    <Clock
                      className={`w-3.5 h-3.5 shrink-0 ${
                        lastMsgAgeSec === null
                          ? 'text-slate-400'
                          : lastMsgAgeSec <= 30
                            ? 'text-emerald-400'
                            : lastMsgAgeSec <= 60
                              ? 'text-amber-400'
                              : 'text-rose-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-500">最后接收时间</div>
                      <div className="font-semibold text-slate-200 truncate">
                        {wsTelemetry.wsLastMessageAt !== null
                          ? `${new Date(wsTelemetry.wsLastMessageAt).toLocaleTimeString([], {
                              hour12: false,
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })} (${lastMsgAgeSec}s前)`
                          : '等待首包到达'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <BotLiveFeedPanel
              botState={botState}
              onRefreshBotState={refreshBotStateOnly}
              onSendTelegramTest={async () => {
                const res = await sendTelegramTest();
                await refreshBotStateOnly();
                return res;
              }}
            />
          </>
        )}

        <div className="flex-1 md:min-h-0 md:overflow-hidden relative">
        {!statusLoaded || (isFetching && candles.length === 0) ? (
          <div className="h-full flex flex-col items-center justify-center p-6 space-y-4">
            <RefreshCw className="w-10 h-10 text-amber-400 animate-spin" />
            <h3 className="text-base font-semibold text-white">
              正在检查服务端状态并同步币安真实行情...
            </h3>
            <p className="text-xs text-slate-400 max-w-md text-center">
              所有密钥与行情请求均由后端服务端代理执行，前台不缓存或暴露任何凭证。
            </p>
          </div>
        ) : !serverStatus.configured ? (
          /* 服务端尚未配置密钥时的安全说明空状态（不在前台提供密钥维护框） */
          <div className="h-full overflow-y-auto p-6 flex flex-col items-center justify-center">
            <div className="max-w-2xl w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl space-y-6">
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-7 h-7" />
                </div>
                <div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-semibold mb-1">
                    <Shield className="w-3.5 h-3.5" />
                    <span>密钥后端隔离模式 · 严禁前台录入或展示密钥</span>
                  </div>
                  <h2 className="text-xl font-bold text-white">
                    请在服务端环境变量中维护币安 API 密钥
                  </h2>
                </div>
              </div>

              <p className="text-sm text-slate-300 leading-relaxed">
                为确保账户与资产安全，本系统<strong>不在浏览器前台收集、存储或展示任何 API Key / Secret</strong>，同时也<strong>彻底关闭了所有假数据与模拟行情</strong>。当前服务端检测到尚未配置币安密钥，因此暂不展示行情图表与交易信号。
              </p>

              {/* 服务器 .env 配置指引 */}
              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5 text-xs">
                <div className="flex items-center gap-2 text-amber-400 font-semibold">
                  <Terminal className="w-4 h-4" />
                  <span>OpenCloudOS 9 服务器配置步骤（仅在后端执行）：</span>
                </div>
                <pre className="text-slate-300 font-mono overflow-x-auto leading-relaxed py-1">
{`# 1. 编辑服务端配置文件 (仅宿主机 root 可读)
nano /root/FbNqTT/.env

# 2. 填入币安 API 密钥与 Telegram 通知机器人 Token (切勿勾选提现权限)
BINANCE_API_KEY="您的币安API_KEY"
BINANCE_API_SECRET="您的币安API_SECRET"
DEMO_MODE=true   # true=模拟盘, false=实盘
TELEGRAM_BOT_TOKEN="您的Telegram机器人Token"

# 3. 通过 PM2 重启前后端守护进程生效
pm2 restart xau-web xau-bot && pm2 save`}
                </pre>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={handleRefreshData}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-900 text-sm font-semibold transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>配置完成后点此检测服务端状态</span>
                </button>

                <button
                  onClick={() => setIsPythonModalOpen(true)}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition-colors border border-slate-700 cursor-pointer"
                >
                  <Server className="w-4 h-4 text-amber-400" />
                  <span>查看一键部署脚本与 PM2 配置</span>
                </button>
              </div>

              {/* 策略核心运行思路导览 */}
              <div className="pt-4 border-t border-slate-800">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">
                  策略运行四大核心机制 (动态进化架构)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800/80">
                    <div className="font-semibold text-amber-400 mb-1 flex items-center gap-1.5">
                      <TrendingUp className="w-3.5 h-3.5" />
                      <span>1. 因果 ATR-ZigZag 波段锚定</span>
                    </div>
                    <p className="text-slate-400 leading-relaxed">
                      严格消除人为主观画线，按 1.5x ATR 动态识别 5m 真实波段高低点与结构起点。
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800/80">
                    <div className="font-semibold text-amber-400 mb-1 flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5" />
                      <span>2. 0.5/0.618 黄金口袋回踩</span>
                    </div>
                    <p className="text-slate-400 leading-relaxed">
                      捕捉 Pinbar 探针形态与订单流主动买盘失衡，只顺应大周期 EMA200 趋势入局。
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800/80">
                    <div className="font-semibold text-amber-400 mb-1 flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5" />
                      <span>3. Walk-Forward 滚动机器学习</span>
                    </div>
                    <p className="text-slate-400 leading-relaxed">
                      每周滚动校准分类器，动态调谐开仓胜率门槛，自动剔除假突破。
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800/80">
                    <div className="font-semibold text-amber-400 mb-1 flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5" />
                      <span>4. 1.000 结构止损与以损定仓</span>
                    </div>
                    <p className="text-slate-400 leading-relaxed">
                      单笔严格限制 1% 资金风险，止损外加 0.20 ATR 防插针缓冲，最大名义杠杆严控 5x。
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : candles.length === 0 ? (
          /* 服务端已配置密钥但网络请求失败 */
          <div className="h-full flex flex-col items-center justify-center p-6 space-y-4">
            <div className="p-3 rounded-2xl bg-rose-500/10 text-rose-400 border border-rose-500/20">
              <AlertCircle className="w-8 h-8" />
            </div>
            <h3 className="text-base font-semibold text-white">服务端拉取币安真实数据失败</h3>
            <p className="text-xs text-slate-400 max-w-lg text-center leading-relaxed">
              {fetchError || '请检查服务端网络连通性及 .env 中币安 API 密钥权限。新加坡节点可直连币安接口。'}
            </p>
            <button
              onClick={handleRefreshData}
              className="px-4 py-2 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors cursor-pointer"
            >
              重试同步真实数据
            </button>
          </div>
        ) : (
          /* 服务端正常返回真实数据后的完整量化工作台 */
          <>
            {activeTab === 'chart' && (
              <div className="p-3 sm:p-4 md:h-full md:overflow-y-auto flex flex-col gap-3">
                <CandleChart
                  candles={candles}
                  signals={safeSignals}
                  activeWaves={safeWaves}
                  ema50={safeEma50}
                  ema200={safeEma200}
                  ema600={safeEma600}
                  onSelectSignal={sig => {
                    setSelectedSignal(sig);
                  }}
                />

                {/* 紧凑快捷概览条：手机端不用大面积翻图即可直达信号雷达与进化指标 */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
                  <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                    <div className="text-[11px] text-slate-400">
                      AI 门槛 · {adaptiveSnapshot ? adaptiveSnapshot.regimeLabel : '均衡震荡'}
                    </div>
                    <div className="text-sm font-bold text-amber-400 mt-0.5">
                      {(safeThreshold * 100).toFixed(1)}%
                      {adaptiveSnapshot && (
                        <span className="text-[11px] font-normal text-slate-400 ml-1.5">
                          ({adaptiveSnapshot.activeConfig.microMinWaveAtr}ATR · RRR{adaptiveSnapshot.activeConfig.minRrr})
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                    <div className="text-[11px] text-slate-400">回测净收益率 / 盈亏比</div>
                    <div className={`text-sm font-bold mt-0.5 ${mlSummary.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {mlSummary.netReturnPct >= 0 ? '+' : ''}{mlSummary.netReturnPct.toFixed(2)}% · PF {mlSummary.profitFactor.toFixed(2)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('signal')}
                    className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left transition-colors cursor-pointer"
                  >
                    <div className="text-[11px] text-sky-400">点击查看详情 &rarr;</div>
                    <div className="text-sm font-semibold text-white mt-0.5">实时信号雷达与触发流水</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('trades')}
                    className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left transition-colors cursor-pointer"
                  >
                    <div className="text-[11px] text-emerald-400">共 {safeSignals.filter(s => s.mlApproved).length} 笔回测精选 &rarr;</div>
                    <div className="text-sm font-semibold text-white mt-0.5">历史回测交易明细</div>
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'evolution' && (
              <EvolutionPanel
                baselineSummary={baseSummary}
                mlSummary={mlSummary}
                slices={safeSlices}
                onTriggerRelearn={handleTriggerRelearn}
                isLearning={isLearning}
                adaptiveSnapshot={adaptiveSnapshot}
              />
            )}

            {activeTab === 'signal' && (
              <LiveSignalCard
                latestCandle={latestCandle}
                latestFeature={latestFeature}
                activeWave={latestWave}
                activeSignal={latestSignal}
                currentThreshold={safeThreshold}
                config={effectiveConfig}
                accountEquity={mlSummary.finalEquity || config.initialCapital}
                botState={botState}
                adaptiveSnapshot={adaptiveSnapshot}
              />
            )}

            {activeTab === 'trades' && (
              <TradeHistoryTable
                signals={safeSignals}
                onSelectSignal={sig => {
                  setSelectedSignal(sig);
                  setActiveTab('chart');
                }}
              />
            )}

            {activeTab === 'python' && (
              <div className="h-full flex items-center justify-center p-6">
                <div className="max-w-xl text-center space-y-4">
                  <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 mx-auto flex items-center justify-center">
                    <Shield className="w-8 h-8" />
                  </div>
                  <h2 className="text-xl font-bold text-white">生产级 Python 实盘机器人与 PM2 部署包</h2>
                  <p className="text-sm text-slate-400 leading-relaxed">
                    包含币安 USDS-M 永续合约数据增量下载器、因果双周期斐波那契特征工程、滚动训练进化算法、实盘守护进程以及 OpenCloudOS 9 + PM2 一键部署脚本。
                  </p>
                  <button
                    onClick={() => setIsPythonModalOpen(true)}
                    className="px-6 py-2.5 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors shadow-lg cursor-pointer"
                  >
                    打开完整部署文件与一键脚本
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        </div>
      </main>

      {/* 策略参数配置弹窗 */}
      <StrategyConfigModal
        isOpen={isConfigOpen}
        onClose={() => setIsConfigOpen(false)}
        config={config}
        onSaveConfig={handleSaveConfig}
      />

      {/* Python 代码与部署脚本弹窗 */}
      <PythonCodeModal
        isOpen={isPythonModalOpen}
        onClose={() => setIsPythonModalOpen(false)}
      />
    </div>
  );
}
