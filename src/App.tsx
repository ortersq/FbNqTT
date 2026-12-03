import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  BotLiveState,
  Candle,
  DEFAULT_CONFIG,
  LiveClosedTradesResponse,
  Signal,
  StrategyConfig,
  BacktestSummary,
  ServerConnectionStatus,
  WsTelemetry,
} from './types/trading';
import {
  fetchServerStatus,
  fetchBinanceKlines,
  fetchBotState,
  fetchLiveClosedTrades,
  sendTelegramNotification,
  sendTelegramTest,
  subscribeKlineStream,
  updateMonitoredSymbols,
} from './engine/binanceApi';
import { buildTelegramPayloadFromSignal } from './engine/signalNotifier';
import {
  DEFAULT_MONITORED_SYMBOLS,
  normalizeSymbolList,
} from './engine/symbolUtils';
import {
  extractFeatures,
  generateCandidateSignals,
  resample5mTo15m,
  resolveMaxConcurrentPositions,
} from './engine/fibonacciEngine';
import {
  optimizeSignalParameters,
  runWalkForwardEvolution,
  simulatePortfolio,
} from './engine/mlEvolver';
import { summarizeLiveOrders } from './engine/liveOrders';
import { TopBar, MainNavTab } from './components/TopBar';
export type { MainNavTab };
import { SymbolMonitorBar } from './components/SymbolMonitorBar';
import { CandleChart } from './components/CandleChart';
import { EvolutionPanel } from './components/EvolutionPanel';
import { LiveSignalCard } from './components/LiveSignalCard';
import { TradeHistoryTable } from './components/TradeHistoryTable';
import { StrategyConfigModal } from './components/StrategyConfigModal';
import { BotLiveFeedPanel } from './components/BotLiveFeedPanel';
import { DeepSeekOptimizerPanel } from './components/DeepSeekOptimizerPanel';
import {
  Shield,
  ShieldCheck,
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

function runBacktestPipeline(candles: Candle[], config: StrategyConfig) {
  const is15mMode = config.timeframeMode === '15m';
  const workCandles = is15mMode ? resample5mTo15m(candles) : candles;
  const workConfig: StrategyConfig = is15mMode
    ? { ...config, maxHoldBars: Math.max(12, Math.round(config.maxHoldBars / 3)) }
    : config;

  const { optimizedConfig: effectiveConfig, snapshot: adaptiveSnapshot } =
    optimizeSignalParameters(workCandles, workConfig);

  const { features, atr, microZz, ema50, ema200, ema600 } = extractFeatures(
    workCandles,
    effectiveConfig
  );

  const rawSignals = generateCandidateSignals(
    workCandles,
    features,
    atr,
    microZz,
    effectiveConfig,
    false
  );

  const trainBars = is15mMode
    ? Math.min(480, Math.floor(workCandles.length * 0.45))
    : Math.min(1200, Math.floor(workCandles.length * 0.45));
  const stepBars = is15mMode
    ? Math.max(60, Math.floor(workCandles.length * 0.1))
    : Math.max(150, Math.floor(workCandles.length * 0.1));

  const { evolvedSignals, slices, currentThreshold, baseThreshold, valExpectancyR } = runWalkForwardEvolution(
    workCandles,
    features,
    rawSignals,
    effectiveConfig,
    trainBars,
    stepBars,
    effectiveConfig.maxHoldBars
  );

  const baseSummary = simulatePortfolio(evolvedSignals, effectiveConfig, false, '三引擎规则基准');
  const mlSummary = simulatePortfolio(evolvedSignals, effectiveConfig, true, '自适应多引擎 AI');

  return {
    candles: workCandles,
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
    adaptiveSnapshot: {
      ...adaptiveSnapshot,
      baseThreshold,
      effectiveThreshold: currentThreshold,
      valExpectancyR,
    },
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<MainNavTab>('chart');
  const [config, setConfig] = useState<StrategyConfig>(DEFAULT_CONFIG);
  const [monitoredSymbols, setMonitoredSymbols] = useState<string[]>([...DEFAULT_MONITORED_SYMBOLS]);
  const [activeSymbol, setActiveSymbol] = useState<string>(DEFAULT_MONITORED_SYMBOLS[0]);
  const [serverStatus, setServerStatus] = useState<ServerConnectionStatus>({
    configured: false,
    isTestnet: true,
    symbol: DEFAULT_MONITORED_SYMBOLS[0],
    symbols: [...DEFAULT_MONITORED_SYMBOLS],
    interval: '5m',
  });
  const [statusLoaded, setStatusLoaded] = useState<boolean>(false);
  const [candlesBySymbol, setCandlesBySymbol] = useState<Record<string, Candle[]>>({});
  const [liveTickBySymbol, setLiveTickBySymbol] = useState<Record<string, Candle | null>>({});
  const [fetchErrorsBySymbol, setFetchErrorsBySymbol] = useState<Record<string, string>>({});
  const [dataSource, setDataSource] = useState<'live' | 'unconfigured' | 'error'>('unconfigured');
  const [fetchError, setFetchError] = useState<string>('');
  const [isFetching, setIsFetching] = useState<boolean>(false);
  const [isLearning, setIsLearning] = useState<boolean>(false);
  const [isConfigOpen, setIsConfigOpen] = useState<boolean>(false);
  const [, setSelectedSignal] = useState<Signal | null>(null);
  const [wsLive, setWsLive] = useState<boolean>(false);
  const [wsTelemetry, setWsTelemetry] = useState<WsTelemetry>({
    wsConnected: false,
    wsPacketCount: 0,
    wsHeartbeatIntervalMs: 25000,
    wsLastMessageAt: null,
  });
  const [botState, setBotState] = useState<BotLiveState | null>(null);
  const [closedTradesData, setClosedTradesData] = useState<LiveClosedTradesResponse | null>(null);
  const [closedTradesDays, setClosedTradesDays] = useState<number>(7);
  const [nowClockMs, setNowClockMs] = useState<number>(() => Date.now());
  const lastWsClosedBarRef = useRef<{ symbol: string; ts: number } | null>(null);
  const notifiedSignalKeysRef = useRef<Set<string>>(new Set());

  const activeSymbolRef = useRef(activeSymbol);
  activeSymbolRef.current = activeSymbol;
  const configRef = useRef(config);
  configRef.current = config;
  const botStateRef = useRef(botState);
  botStateRef.current = botState;
  const closedTradesDaysRef = useRef(closedTradesDays);
  closedTradesDaysRef.current = closedTradesDays;

  const candles = candlesBySymbol[activeSymbol] ?? [];
  const liveTickCandle = liveTickBySymbol[activeSymbol] ?? null;

  const refreshBotStateOnly = useCallback(async (overrideDays?: number) => {
    const days = overrideDays ?? closedTradesDaysRef.current;
    const [nextBotState, nextClosed] = await Promise.all([
      fetchBotState(),
      fetchLiveClosedTrades(days),
    ]);
    if (nextBotState) {
      setBotState(nextBotState);
    }
    setClosedTradesData(nextClosed);
  }, []);

  const handleChangeClosedTradesDays = useCallback(
    async (days: number) => {
      setClosedTradesDays(days);
      closedTradesDaysRef.current = days;
      const nextClosed = await fetchLiveClosedTrades(days);
      setClosedTradesData(nextClosed);
    },
    []
  );

  const notifyClosedSignals = useCallback(
    (
      sym: string,
      closedTs: number,
      signals: Signal[],
      finalEquity: number,
      netReturnPct: number
    ) => {
      const cfg = configRef.current;
      const curBot = botStateRef.current;
      const symPos = curBot?.symbolStates?.[sym]?.position ?? (curBot?.symbol === sym ? curBot.position : undefined);
      const eq = finalEquity || cfg.initialCapital;
      const accountPnl = symPos?.hasPos ? symPos.pnl : eq - cfg.initialCapital;

      for (const sig of signals) {
        if (!sig.mlApproved) continue;

        if (sig.timestamp === closedTs) {
          const openKey = `ws-open-${sym}-${sig.id}-${closedTs}`;
          if (!notifiedSignalKeysRef.current.has(openKey)) {
            notifiedSignalKeysRef.current.add(openKey);
            void sendTelegramNotification(
              buildTelegramPayloadFromSignal({
                signal: sig,
                symbol: sym,
                action: 'OPEN',
                accountPnl,
                accountPnlPct: netReturnPct,
                accountEquity: eq,
              })
            );
          }
        }

        if (sig.exitTimestamp === closedTs) {
          const closeKey = `ws-close-${sym}-${sig.id}-${closedTs}`;
          if (!notifiedSignalKeysRef.current.has(closeKey)) {
            notifiedSignalKeysRef.current.add(closeKey);
            void sendTelegramNotification(
              buildTelegramPayloadFromSignal({
                signal: sig,
                symbol: sym,
                action: 'CLOSE',
                accountPnl,
                accountPnlPct: netReturnPct,
                accountEquity: eq,
              })
            );
          }
        }
      }
    },
    []
  );

  const loadSymbolKlines = useCallback(async (sym: string) => {
    const res = await fetchBinanceKlines(sym, 4500);
    if (res.source === 'live') {
      setCandlesBySymbol((prev) => ({ ...prev, [sym]: res.candles }));
      setFetchErrorsBySymbol((prev) => {
        const next = { ...prev };
        delete next[sym];
        return next;
      });
    } else {
      setFetchErrorsBySymbol((prev) => ({
        ...prev,
        [sym]: res.error || `无法从币安拉取 ${sym} 真实行情`,
      }));
    }
    return res;
  }, []);

  // 向服务端查询配置状态并在已配置时拉取全部监控币种的真实 K线与实盘机器人战报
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
      const syms = normalizeSymbolList(status.symbols);
      setMonitoredSymbols(syms);
      const targetSym = syms.includes(activeSymbolRef.current)
        ? activeSymbolRef.current
        : syms[0];
      if (targetSym !== activeSymbolRef.current) {
        setActiveSymbol(targetSym);
      }

      if (latestBotState) {
        setBotState(latestBotState);
      }
      setWsTelemetry({
        wsConnected: Boolean(status.wsConnected),
        wsPacketCount: status.wsPacketCount ?? 0,
        wsHeartbeatIntervalMs: status.wsHeartbeatIntervalMs ?? 25000,
        wsLastMessageAt: status.wsLastMessageAt ?? null,
        symbolTelemetry: status.symbolTelemetry,
      });

      if (!status.configured) {
        setDataSource('unconfigured');
        setCandlesBySymbol({});
        setClosedTradesData(null);
        return;
      }

      void fetchLiveClosedTrades(closedTradesDaysRef.current).then((res) => {
        setClosedTradesData(res);
      });

      const activeRes = await loadSymbolKlines(targetSym);
      setDataSource(activeRes.source);
      if (activeRes.source !== 'live') {
        setFetchError(activeRes.error || `无法从币安拉取 ${targetSym} 真实行情`);
      } else {
        setFetchError('');
      }

      // 并行预热其余监控币种 K线（确保切换币种卡片秒开，且实时监控所有币种价格与收盘信号）
      const siblingSymbols = syms.filter((s) => s !== targetSym);
      if (siblingSymbols.length > 0) {
        void Promise.all(siblingSymbols.map((s) => loadSymbolKlines(s)));
      }
    } catch (e: any) {
      setDataSource('error');
      setFetchError(e?.message || '服务端连接异常');
    } finally {
      setIsFetching(false);
    }
  }, [loadSymbolKlines]);

  useEffect(() => {
    handleRefreshData();
  }, [handleRefreshData]);

  const handleSelectSymbol = useCallback(
    (sym: string) => {
      setActiveSymbol(sym);
      setFetchError(fetchErrorsBySymbol[sym] || '');
      if (serverStatus.configured && (!candlesBySymbol[sym] || candlesBySymbol[sym].length === 0)) {
        setIsFetching(true);
        void loadSymbolKlines(sym).then((res) => {
          setDataSource(res.source);
          if (res.source !== 'live') {
            setFetchError(res.error || `无法从币安拉取 ${sym} 真实行情`);
          }
          setIsFetching(false);
        });
      }
    },
    [candlesBySymbol, fetchErrorsBySymbol, loadSymbolKlines, serverStatus.configured]
  );

  const handleUpdateSymbols = useCallback(
    async (nextSymbols: string[]) => {
      const res = await updateMonitoredSymbols(nextSymbols);
      if (!res.ok) {
        return { ok: false, error: res.error || '更新监控列表失败' };
      }
      setMonitoredSymbols(res.symbols);
      const added = res.symbols.filter(
        (s) => !candlesBySymbol[s] || candlesBySymbol[s].length === 0
      );
      if (serverStatus.configured && added.length > 0) {
        void Promise.all(added.map((s) => loadSymbolKlines(s)));
      }
      return { ok: true };
    },
    [candlesBySymbol, loadSymbolKlines, serverStatus.configured]
  );

  // 本地每秒刷新一次相对时间，用于实时显示距上次接收 K 线包的秒数
  useEffect(() => {
    if (!serverStatus.configured) return;
    const timer = setInterval(() => {
      setNowClockMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [serverStatus.configured]);

  // 切换到「实盘真实开仓与订单 (live_orders)」时立刻拉取最新 botState，并保持轻量轮询兜底
  useEffect(() => {
    if (!serverStatus.configured || activeTab !== 'live_orders') return;
    void refreshBotStateOnly();
    const timer = setInterval(() => {
      void refreshBotStateOnly();
    }, 8000);
    return () => clearInterval(timer);
  }, [serverStatus.configured, activeTab, refreshBotStateOnly]);

  // 订阅后端共享 Binance 组合 WebSocket 的 SSE 多币种实时行情与战报流
  useEffect(() => {
    if (!serverStatus.configured) return;

    const unsubscribe = subscribeKlineStream(
      ({ symbol, isFinal, candle }) => {
        if (isFinal) {
          lastWsClosedBarRef.current = { symbol, ts: candle.timestamp };
          setLiveTickBySymbol((prev) => ({ ...prev, [symbol]: null }));
          setCandlesBySymbol((prev) => {
            const cur = prev[symbol] ?? [];
            let nextList: Candle[];
            if (cur.length === 0) {
              nextList = [candle];
            } else {
              const last = cur[cur.length - 1];
              if (last.timestamp === candle.timestamp) {
                nextList = [...cur.slice(0, -1), candle];
              } else if (candle.timestamp > last.timestamp) {
                const appended = [...cur, candle];
                nextList = appended.length > 4500 ? appended.slice(appended.length - 4500) : appended;
              } else {
                nextList = cur;
              }
            }

            // 若后台非当前选中币种刚刚完成 5m 收盘，也在后台扫描一次是否产生新开/平仓信号以推送 Telegram
            if (symbol !== activeSymbolRef.current && nextList.length >= 220) {
              const snapshotList = nextList;
              setTimeout(() => {
                try {
                  const bgPipe = runBacktestPipeline(snapshotList, configRef.current);
                  notifyClosedSignals(
                    symbol,
                    candle.timestamp,
                    bgPipe.signals,
                    bgPipe.mlSummary.finalEquity,
                    bgPipe.mlSummary.netReturnPct
                  );
                } catch {
                  // ignore background signal scan failure
                }
              }, 0);
            }

            return { ...prev, [symbol]: nextList };
          });
        } else {
          setLiveTickBySymbol((prev) => ({ ...prev, [symbol]: candle }));
        }
      },
      (connected) => setWsLive(connected),
      (telemetry) => setWsTelemetry(telemetry),
      (nextBotState) => setBotState(nextBotState)
    );

    return () => {
      unsubscribe();
    };
  }, [serverStatus.configured, notifyClosedSignals]);

  // 基于当前激活币种的真实 K线计算双层自适应参数、斐波那契特征与 Walk-Forward 滚动进化模型
  const pipeline = useMemo(() => {
    if (candles.length < 50) return null;
    return runBacktestPipeline(candles, config);
  }, [candles, config]);

  // 当当前激活币种的 WebSocket 最新收盘 K 线触发开/平仓信号时推送到 Telegram
  useEffect(() => {
    if (!serverStatus.configured || !pipeline) return;
    const closed = lastWsClosedBarRef.current;
    if (!closed || closed.symbol !== activeSymbol) return;
    notifyClosedSignals(
      closed.symbol,
      closed.ts,
      pipeline.signals,
      pipeline.mlSummary.finalEquity,
      pipeline.mlSummary.netReturnPct
    );
  }, [pipeline, serverStatus.configured, activeSymbol, notifyClosedSignals]);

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
  const safeThreshold = pipeline?.currentThreshold ?? 0.46;
  const effectiveConfigBase = pipeline?.effectiveConfig ?? config;
  const effectiveMaxConcurrentPositions = resolveMaxConcurrentPositions(
    monitoredSymbols.length,
    effectiveConfigBase
  );
  const effectiveConfig = useMemo(
    () => ({
      ...effectiveConfigBase,
      maxConcurrentPositions: effectiveMaxConcurrentPositions,
    }),
    [effectiveConfigBase, effectiveMaxConcurrentPositions]
  );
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
    if (liveTickCandle && config.timeframeMode !== '15m') return liveTickCandle;
    const srcCandles = pipeline?.candles ?? candles;
    return srcCandles.length > 0
      ? srcCandles[srcCandles.length - 1]
      : { timestamp: Date.now(), open: 0, high: 0, low: 0, close: 0, volume: 0 };
  }, [candles, liveTickCandle, pipeline?.candles, config.timeframeMode]);

  const pricesBySymbol = useMemo(() => {
    const map: Record<string, number> = {};
    for (const sym of monitoredSymbols) {
      const tick = liveTickBySymbol[sym];
      const list = candlesBySymbol[sym];
      if (tick && tick.close > 0) {
        map[sym] = tick.close;
      } else if (list && list.length > 0) {
        map[sym] = list[list.length - 1].close;
      } else if (wsTelemetry.symbolTelemetry?.[sym]?.lastPrice) {
        map[sym] = wsTelemetry.symbolTelemetry[sym].lastPrice!;
      }
    }
    return map;
  }, [monitoredSymbols, liveTickBySymbol, candlesBySymbol, wsTelemetry.symbolTelemetry]);

  const candleCountBySymbol = useMemo(() => {
    const map: Record<string, number> = {};
    for (const sym of monitoredSymbols) {
      map[sym] = candlesBySymbol[sym]?.length ?? 0;
    }
    return map;
  }, [monitoredSymbols, candlesBySymbol]);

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

  const liveOrderSummary = useMemo(
    () => summarizeLiveOrders(botState, monitoredSymbols),
    [botState, monitoredSymbols]
  );

  const streamLabel = monitoredSymbols.map((s) => `${s.toLowerCase()}@kline_5m`).join(' · ');

  return (
    <div className="flex flex-col min-h-screen md:h-screen w-full bg-slate-950 text-slate-100 overflow-x-hidden md:overflow-hidden font-sans antialiased">
      {/* 顶部导航与服务端连接状态 */}
      <TopBar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        activeSymbol={activeSymbol}
        monitoredCount={monitoredSymbols.length}
        timeframeLabel={
          config.timeframeMode === '15m'
            ? '15m'
            : config.timeframeMode === 'auto_mtf'
              ? '15m+5m'
              : '5m'
        }
        liveEventCount={liveOrderSummary.badgeCount}
        dataSource={dataSource}
        serverStatus={serverStatus}
        wsLive={wsLive && wsTelemetry.wsConnected}
        isFetching={isFetching}
        onRefreshData={handleRefreshData}
        onOpenConfig={() => setIsConfigOpen(true)}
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
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`p-1.5 rounded-lg border shrink-0 ${
                      isWsHealthy
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                        : wsTelemetry.wsConnected
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-400'
                    }`}
                  >
                    <Activity className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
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
                    <p className="text-[11px] text-slate-400 font-mono truncate" title={streamLabel}>
                      币安组合流: {streamLabel}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono shrink-0">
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

            {/* 多币种实时监控矩阵（支持同时查看 XAUUSDT / BTCUSDT / ETHUSDT 等并自由增删切换） */}
            <SymbolMonitorBar
              symbols={monitoredSymbols}
              activeSymbol={activeSymbol}
              onSelectSymbol={handleSelectSymbol}
              onUpdateSymbols={handleUpdateSymbols}
              pricesBySymbol={pricesBySymbol}
              candleCountBySymbol={candleCountBySymbol}
              symbolTelemetry={wsTelemetry.symbolTelemetry}
              botState={botState}
              maxConcurrentPositions={effectiveMaxConcurrentPositions}
            />

            <BotLiveFeedPanel
              activeSymbol={activeSymbol}
              botState={botState}
              onRefreshBotState={refreshBotStateOnly}
              onOpenLiveOrders={() => setActiveTab('live_orders')}
              onOpenDeepSeek={() => setActiveTab('deepseek_ai')}
              onSendTelegramTest={async () => {
                const res = await sendTelegramTest();
                await refreshBotStateOnly();
                return res;
              }}
            />
          </>
        )}

        <div className="flex-1 md:min-h-0 md:overflow-hidden relative">
          {!statusLoaded ? (
            <div className="h-full flex flex-col items-center justify-center p-6 space-y-4">
              <RefreshCw className="w-10 h-10 text-amber-400 animate-spin" />
              <h3 className="text-base font-semibold text-white">
                正在检测服务端连接状态...
              </h3>
              <p className="text-xs text-slate-400 max-w-md text-center">
                所有密钥与行情请求均由后端服务端代理执行，前台不缓存或暴露任何凭证。
              </p>
            </div>
          ) : !serverStatus.configured ? (
            /* 服务端尚未配置密钥时的安全说明空状态 */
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

                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5 text-xs">
                  <div className="flex items-center gap-2 text-amber-400 font-semibold">
                    <Terminal className="w-4 h-4" />
                    <span>OpenCloudOS 9 服务器配置步骤（仅在后端执行）：</span>
                  </div>
                  <pre className="text-slate-300 font-mono overflow-x-auto leading-relaxed py-1">
{`# 1. 编辑服务端配置文件 (仅宿主机 root 可读)
nano /root/FbNqTT/.env

# 2. 填入币安 API 密钥、多币种监控列表与 Telegram Bot Token
BINANCE_API_KEY="您的币安API_KEY"
BINANCE_API_SECRET="您的币安API_SECRET"
SYMBOLS=XAUUSDT,BTCUSDT,ETHUSDT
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
                </div>

                <div className="pt-4 border-t border-slate-800">
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">
                    策略运行四大核心机制 (多币种动态进化架构)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-slate-950 border border-slate-800/80">
                      <div className="font-semibold text-amber-400 mb-1 flex items-center gap-1.5">
                        <TrendingUp className="w-3.5 h-3.5" />
                        <span>1. 因果 ATR-ZigZag 波段锚定</span>
                      </div>
                      <p className="text-slate-400 leading-relaxed">
                        严格消除人为主观画线，按动态 ATR 识别多标的 5m 真实波段高低点与结构起点。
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
                        为每个监控币种独立训练与滚动校准分类器，动态调谐开仓胜率门槛。
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-950 border border-slate-800/80">
                      <div className="font-semibold text-amber-400 mb-1 flex items-center gap-1.5">
                        <Shield className="w-3.5 h-3.5" />
                        <span>4. 1.05 结构止损与防扫损风控</span>
                      </div>
                      <p className="text-slate-400 leading-relaxed">
                        单笔严格限制 1% 资金风险，止损外加 0.60 ATR 防扫损缓冲，严控总并发持仓上限。
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : activeTab === 'deepseek_ai' ? (
            <DeepSeekOptimizerPanel onRefreshAll={handleRefreshData} />
          ) : activeTab === 'live_orders' ? (
            /* 实盘订单选项卡直接读取 botState 渲染，不因 K 线仍在加载或拉取失败而阻塞展示 */
            <TradeHistoryTable
              symbol={activeSymbol}
              monitoredSymbols={monitoredSymbols}
              signals={safeSignals}
              botState={botState}
              closedTradesData={closedTradesData}
              closedTradesDays={closedTradesDays}
              onChangeClosedTradesDays={handleChangeClosedTradesDays}
              activeView="live"
              onRefreshBotState={refreshBotStateOnly}
              onViewChange={(v) => {
                if (v === 'backtest') setActiveTab('trades');
              }}
              onSelectSignal={sig => {
                setSelectedSignal(sig);
                setActiveTab('chart');
              }}
            />
          ) : isFetching && candles.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center p-6 space-y-4">
              <RefreshCw className="w-10 h-10 text-amber-400 animate-spin" />
              <h3 className="text-base font-semibold text-white">
                正在同步 {activeSymbol} 币安真实行情...
              </h3>
              <p className="text-xs text-slate-400 max-w-md text-center">
                您可直接点击顶部「实盘真实开仓与订单」实时查看机器人持仓与交易所挂单。
              </p>
            </div>
          ) : candles.length === 0 ? (
            /* 服务端已配置密钥但网络请求失败 */
            <div className="h-full flex flex-col items-center justify-center p-6 space-y-4">
              <div className="p-3 rounded-2xl bg-rose-500/10 text-rose-400 border border-rose-500/20">
                <AlertCircle className="w-8 h-8" />
              </div>
              <h3 className="text-base font-semibold text-white">
                服务端拉取 {activeSymbol} 币安真实数据失败
              </h3>
              <p className="text-xs text-slate-400 max-w-lg text-center leading-relaxed">
                {fetchError || fetchErrorsBySymbol[activeSymbol] || '请检查服务端网络连通性及 .env 中币安 API 密钥权限。新加坡节点可直连币安接口。'}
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
                    symbol={activeSymbol}
                    candles={pipeline?.candles ?? candles}
                    signals={safeSignals}
                    activeWaves={safeWaves}
                    ema50={safeEma50}
                    ema200={safeEma200}
                    ema600={safeEma600}
                    features={pipeline?.features}
                    config={effectiveConfig}
                    adaptiveSnapshot={adaptiveSnapshot}
                    onSelectSignal={sig => {
                      setSelectedSignal(sig);
                    }}
                  />

                  {/* 紧凑快捷概览条 */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs font-mono tabular-nums">
                    <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-[11px] text-slate-400">
                        {activeSymbol} AI 门槛 · {adaptiveSnapshot ? adaptiveSnapshot.regimeLabel : '均衡震荡'}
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
                      <div className="text-[11px] text-slate-400">{activeSymbol} 回测净收益 / 盈亏比</div>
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
                      <div className="text-sm font-semibold text-white mt-0.5">{activeSymbol} 信号雷达与流水</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('live_orders')}
                      className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-emerald-500/30 text-left transition-colors cursor-pointer"
                    >
                      <div className="text-[11px] text-emerald-400">
                        {liveOrderSummary.activePositions.length} 持仓 · {liveOrderSummary.openOrders.length} 挂单 &rarr;
                      </div>
                      <div className="text-sm font-semibold text-white mt-0.5">实盘真实开仓与订单</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('deepseek_ai')}
                      className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-indigo-500/30 text-left transition-colors cursor-pointer"
                    >
                      <div className="text-[11px] text-indigo-400">🤖 DeepSeek 每日自进化 &rarr;</div>
                      <div className="text-sm font-semibold text-white mt-0.5">智能归因与自适应调优</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('trades')}
                      className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left transition-colors cursor-pointer"
                    >
                      <div className="text-[11px] text-amber-400">共 {safeSignals.filter(s => s.mlApproved).length} 笔回测精选 &rarr;</div>
                      <div className="text-sm font-semibold text-white mt-0.5">{activeSymbol} 历史回测明细</div>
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
                  symbol={activeSymbol}
                  latestCandle={latestCandle}
                  latestFeature={latestFeature}
                  activeWave={latestWave}
                  activeSignal={latestSignal}
                  currentThreshold={safeThreshold}
                  config={effectiveConfig}
                  accountEquity={mlSummary.finalEquity || config.initialCapital}
                  botState={botState}
                  adaptiveSnapshot={adaptiveSnapshot}
                  monitoredCount={monitoredSymbols.length}
                />
              )}

              {activeTab === 'trades' && (
                <TradeHistoryTable
                  symbol={activeSymbol}
                  monitoredSymbols={monitoredSymbols}
                  signals={safeSignals}
                  botState={botState}
                  closedTradesData={closedTradesData}
                  closedTradesDays={closedTradesDays}
                  onChangeClosedTradesDays={handleChangeClosedTradesDays}
                  activeView="backtest"
                  onRefreshBotState={refreshBotStateOnly}
                  onViewChange={(v) => {
                    if (v === 'live') setActiveTab('live_orders');
                  }}
                  onSelectSignal={sig => {
                    setSelectedSignal(sig);
                    setActiveTab('chart');
                  }}
                />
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
        monitoredCount={monitoredSymbols.length}
      />
    </div>
  );
}
