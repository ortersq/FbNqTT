import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Candle,
  CandleFeatures,
  DEFAULT_CONFIG,
  Signal,
  StrategyConfig,
  WalkForwardSlice,
  ZigZagWave,
  BacktestSummary,
  BinanceApiConfig,
} from './types/trading';
import {
  fetchBinanceXauKlines,
  loadSavedApiConfig,
  saveApiConfig,
  clearApiConfig,
} from './engine/binanceApi';
import {
  extractFeatures,
  generateCandidateSignals,
} from './engine/fibonacciEngine';
import {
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
import { ApiKeyModal } from './components/ApiKeyModal';
import {
  Shield,
  KeyRound,
  Server,
  TrendingUp,
  Cpu,
  Layers,
  ArrowRight,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';

export default function App() {
  const [activeTab, setActiveTab] = useState<'chart' | 'evolution' | 'signal' | 'trades' | 'python'>('chart');
  const [config, setConfig] = useState<StrategyConfig>(DEFAULT_CONFIG);
  const [apiConfig, setApiConfig] = useState<BinanceApiConfig>(() => loadSavedApiConfig());
  const [candles, setCandles] = useState<Candle[]>([]);
  const [dataSource, setDataSource] = useState<'live' | 'unconfigured' | 'error'>(() =>
    apiConfig.configured ? 'live' : 'unconfigured'
  );
  const [fetchError, setFetchError] = useState<string>('');
  const [isFetching, setIsFetching] = useState<boolean>(false);
  const [isLearning, setIsLearning] = useState<boolean>(false);
  const [isConfigOpen, setIsConfigOpen] = useState<boolean>(false);
  const [isPythonModalOpen, setIsPythonModalOpen] = useState<boolean>(false);
  const [isApiKeyOpen, setIsApiKeyOpen] = useState<boolean>(false);
  const [lastUpdated, setLastUpdated] = useState<number>(() => Date.now());
  const [selectedSignal, setSelectedSignal] = useState<Signal | null>(null);

  // 拉取币安真实数据
  const handleRefreshData = useCallback(async (currentCfg: BinanceApiConfig) => {
    if (!currentCfg.configured || !currentCfg.apiKey.trim()) {
      setDataSource('unconfigured');
      setCandles([]);
      setIsApiKeyOpen(true);
      return;
    }

    setIsFetching(true);
    setFetchError('');
    try {
      const res = await fetchBinanceXauKlines(currentCfg, 1500);
      setDataSource(res.source);
      if (res.source === 'live') {
        setCandles(res.candles);
        setFetchError('');
      } else {
        setCandles([]);
        setFetchError(res.error || '无法拉取行情数据');
      }
      setLastUpdated(Date.now());
    } catch (e: any) {
      setDataSource('error');
      setFetchError(e?.message || '网络连接超时');
    } finally {
      setIsFetching(false);
    }
  }, []);

  // 初始加载检查：若已配置则直接拉取真实数据
  useEffect(() => {
    if (apiConfig.configured && apiConfig.apiKey.trim()) {
      handleRefreshData(apiConfig);
    }
  }, [apiConfig, handleRefreshData]);

  // 保存 API Key
  const handleSaveApiKey = (newCfg: BinanceApiConfig) => {
    setApiConfig(newCfg);
    saveApiConfig(newCfg);
    handleRefreshData(newCfg);
  };

  // 清除 API Key
  const handleClearApiKey = () => {
    const cleared: BinanceApiConfig = {
      apiKey: '',
      apiSecret: '',
      isTestnet: false,
      configured: false,
    };
    clearApiConfig();
    setApiConfig(cleared);
    setCandles([]);
    setDataSource('unconfigured');
    setFetchError('');
  };

  // 计算量化特征与自适应进化（基于真实数据）
  const pipeline = useMemo(() => {
    if (candles.length < 50) return null;

    // 1. 特征工程与因果 ZigZag 波段提取
    const {
      features,
      atr,
      microZz,
      ema50,
      ema200,
      ema600,
    } = extractFeatures(candles, config);

    // 2. 候选信号识别与三重障碍标签
    const rawSignals = generateCandidateSignals(candles, features, atr, microZz, config, false);

    // 3. Walk-Forward 滚动窗口自动进化与概率校准
    const { evolvedSignals, slices, currentThreshold } = runWalkForwardEvolution(
      candles,
      features,
      rawSignals,
      config,
      350,
      100,
      config.maxHoldBars
    );

    // 4. 投资组合模拟回测（基准规则 vs AI 进化）
    const baseSummary = simulatePortfolio(evolvedSignals, config, false, '纯斐波那契规则');
    const mlSummary = simulatePortfolio(evolvedSignals, config, true, '自适应进化 AI');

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
    };
  }, [candles, config]);

  // 触发手动重训/滚动进化
  const handleTriggerRelearn = () => {
    if (!apiConfig.configured) {
      setIsApiKeyOpen(true);
      return;
    }
    setIsLearning(true);
    handleRefreshData(apiConfig).finally(() => {
      setIsLearning(false);
    });
  };

  const handleSaveConfig = (newCfg: StrategyConfig) => {
    setConfig(newCfg);
    setLastUpdated(Date.now());
  };

  // 安全回退
  const safeSignals = pipeline?.signals || [];
  const safeWaves = pipeline?.activeWaves || [];
  const safeEma50 = pipeline?.ema50 || [];
  const safeEma200 = pipeline?.ema200 || [];
  const safeEma600 = pipeline?.ema600 || [];
  const safeSlices = pipeline?.slices || [];
  const safeThreshold = pipeline?.currentThreshold ?? 0.42;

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
    return candles.length > 0
      ? candles[candles.length - 1]
      : { timestamp: Date.now(), open: 0, high: 0, low: 0, close: 0, volume: 0 };
  }, [candles]);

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

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden font-sans antialiased">
      {/* 顶部导航与状态栏 */}
      <TopBar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        dataSource={dataSource}
        apiConfig={apiConfig}
        isFetching={isFetching}
        onRefreshData={() => handleRefreshData(apiConfig)}
        onOpenConfig={() => setIsConfigOpen(true)}
        onOpenPython={() => setIsPythonModalOpen(true)}
        onOpenApiKey={() => setIsApiKeyOpen(true)}
        lastUpdated={lastUpdated}
      />

      {/* 主视图区域 */}
      <main className="flex-1 overflow-hidden relative">
        {/* 未配置币安 Key 时的真实数据引导空状态 */}
        {!apiConfig.configured ? (
          <div className="h-full overflow-y-auto p-6 flex flex-col items-center justify-center">
            <div className="max-w-2xl w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl space-y-6">
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
                  <KeyRound className="w-7 h-7" />
                </div>
                <div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-semibold mb-1">
                    <Shield className="w-3.5 h-3.5" />
                    <span>严格真实数据模式 · 零模拟假数据</span>
                  </div>
                  <h2 className="text-xl font-bold text-white">
                    配置币安 API 密钥以展示真实实盘行情
                  </h2>
                </div>
              </div>

              <p className="text-sm text-slate-300 leading-relaxed">
                根据您的安全与量化实盘要求，本系统已<strong>彻底关闭模拟合成数据与假数据</strong>。系统仅在您维护币安官方 API Key 后，通过加密通道直接拉取 <strong>Binance USDS-M 永续合约 XAUUSDT 5分钟真实 K线</strong>，驱动因果斐波那契网格与 Walk-Forward 滚动机器学习算法。
              </p>

              {/* 核心操作按钮 */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  onClick={() => setIsApiKeyOpen(true)}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-900 text-sm font-semibold transition-colors shadow-lg shadow-amber-500/10 cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>立即配置币安 API 密钥 (支持实盘/测试网)</span>
                </button>

                <button
                  onClick={() => setIsPythonModalOpen(true)}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition-colors border border-slate-700 cursor-pointer"
                >
                  <Server className="w-4 h-4 text-amber-400" />
                  <span>查看新加坡/OpenCloudOS 9 一键部署脚本</span>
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
                      每周滚动校准 LightGBM 分类器，动态调谐开仓胜率门槛，自动剔除假突破。
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800/80">
                    <div className="font-semibold text-amber-400 mb-1 flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5" />
                      <span>4. 0.886 结构止损与以损定仓</span>
                    </div>
                    <p className="text-slate-400 leading-relaxed">
                      单笔严格限制 1% 资金风险，前高/前低 (1.000) 止盈，最大名义杠杆严控 5x。
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : isFetching && candles.length === 0 ? (
          /* 正在拉取真实数据时的加载状态 */
          <div className="h-full flex flex-col items-center justify-center p-6 space-y-4">
            <RefreshCw className="w-10 h-10 text-amber-400 animate-spin" />
            <h3 className="text-base font-semibold text-white">
              正在直连币安 USDS-M 永续合约接口...
            </h3>
            <p className="text-xs text-slate-400 max-w-md text-center">
              正在同步 XAUUSDT 5分钟真实 K线并计算双周期因果斐波那契网格，请稍候。
            </p>
          </div>
        ) : candles.length === 0 ? (
          /* 已配置 Key 但拉取失败时的友好提示 */
          <div className="h-full flex flex-col items-center justify-center p-6 space-y-4">
            <div className="p-3 rounded-2xl bg-rose-500/10 text-rose-400 border border-rose-500/20">
              <AlertCircle className="w-8 h-8" />
            </div>
            <h3 className="text-base font-semibold text-white">暂未拉取到币安真实数据</h3>
            <p className="text-xs text-slate-400 max-w-lg text-center leading-relaxed">
              {fetchError || '可能由于当前浏览器网络环境受到跨域或地理限制。您部署在新加坡服务器上的程序将通过原生网络直接畅通访问币安接口。'}
            </p>
            <div className="flex items-center gap-3">
              <button
                onClick={() => handleRefreshData(apiConfig)}
                className="px-4 py-2 text-xs font-semibold text-slate-900 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors cursor-pointer"
              >
                重试同步真实数据
              </button>
              <button
                onClick={() => setIsApiKeyOpen(true)}
                className="px-4 py-2 text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
              >
                检查 API 密钥设置
              </button>
            </div>
          </div>
        ) : (
          /* 真实数据正常展示模式 */
          <>
            {activeTab === 'chart' && (
              <div className="h-full p-4 flex flex-col">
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
              </div>
            )}

            {activeTab === 'evolution' && (
              <EvolutionPanel
                baselineSummary={baseSummary}
                mlSummary={mlSummary}
                slices={safeSlices}
                onTriggerRelearn={handleTriggerRelearn}
                isLearning={isLearning}
              />
            )}

            {activeTab === 'signal' && (
              <LiveSignalCard
                latestCandle={latestCandle}
                latestFeature={latestFeature}
                activeWave={latestWave}
                activeSignal={latestSignal}
                currentThreshold={safeThreshold}
                config={config}
                accountEquity={mlSummary.finalEquity || config.initialCapital}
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
                  <h2 className="text-xl font-bold text-white">生产级 Python 实盘机器人部署包</h2>
                  <p className="text-sm text-slate-400 leading-relaxed">
                    包含币安 USDS-M 永续合约数据增量下载器、因果双周期斐波那契特征工程、滚动训练进化算法、以及带 2026 条件单新规兼容的实盘守护进程与 OpenCloudOS 9 一键部署脚本。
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
      </main>

      {/* 策略参数配置弹窗 */}
      <StrategyConfigModal
        isOpen={isConfigOpen}
        onClose={() => setIsConfigOpen(false)}
        config={config}
        onSaveConfig={handleSaveConfig}
      />

      {/* 币安 API 密钥配置弹窗 */}
      <ApiKeyModal
        isOpen={isApiKeyOpen}
        onClose={() => setIsApiKeyOpen(false)}
        config={apiConfig}
        onSave={handleSaveApiKey}
        onClear={handleClearApiKey}
      />

      {/* Python 代码与部署脚本弹窗 */}
      <PythonCodeModal
        isOpen={isPythonModalOpen}
        onClose={() => setIsPythonModalOpen(false)}
      />
    </div>
  );
}
