import {
  AdaptiveActiveParams,
  BotLastBar,
  BotPosition,
  CandleFeatures,
  DEFAULT_CONFIG,
  StrategyConfig,
  StrategyEngineId,
  ZigZagWave,
} from '../types/trading';
import { evaluateMlSignalApproval } from './mlEvolver';

export interface TriEngineCardState {
  engine: StrategyEngineId;
  title: string;
  enabled: boolean;
  status: 'triggered' | 'standby' | 'disabled';
  statusLabel: string;
  directionLabel: string;
  summary: string;
  slStrategy: string;
}

export interface TriEngineOverview {
  timeframeLabel: string;
  htfBias: 1 | -1 | 0;
  htfBiasLabel: string;
  trailingStopEnabled: boolean;
  trailingPlanLabel: string;
  activeEngine: StrategyEngineId | null;
  activeEngineLabel: string;
  cards: TriEngineCardState[];
}

export type DecisionStepStatus = 'passed' | 'blocked' | 'pending';

export interface DecisionFlowStep {
  id: 'wave' | 'fib_zone' | 'trend_adx' | 'candle_pattern' | 'rrr_sl' | 'ai_gate';
  order: string;
  title: string;
  status: DecisionStepStatus;
  statusLabel: string;
  currentValue: string;
  thresholdValue: string;
  detail: string;
}

export interface FeatureDiagnosticItem {
  key: 'fibAligned' | 'rsi' | 'ema200Dist' | 'waveHeightAtr' | 'fibRatio' | 'adx' | 'takerBuyRatio';
  label: string;
  role: '硬性入场门槛' | '硬门槛 + AI 特征' | 'AI 权重特征';
  currentValue: string;
  requirement: string;
  status: 'ok' | 'fail' | 'neutral';
  statusText: string;
}

export interface SignalDecisionFlow {
  symbol: string;
  directionLabel: string;
  headline: string;
  blockingStepId: DecisionFlowStep['id'] | 'holding_position' | null;
  blockingReason: string;
  dataSourceLabel: string;
  baseThreshold: number;
  effectiveThreshold: number;
  valExpectancyR: number;
  thresholdAdjustmentLabel: string;
  steps: DecisionFlowStep[];
  featureDiagnostics: FeatureDiagnosticItem[];
}

export interface BuildDecisionFlowInput {
  symbol: string;
  latestPrice: number;
  latestCandleTimestamp: number;
  latestFeature: CandleFeatures;
  activeWave: ZigZagWave | null;
  activeParams: AdaptiveActiveParams;
  estRrr: number;
  estSlPrice: number;
  mlProbability: number | null;
  mlApproved: boolean;
  baseThreshold: number;
  effectiveThreshold: number;
  valExpectancyR: number;
  regimeLabel: string;
  livePosition: BotPosition;
  botLastBar?: BotLastBar | null;
}

function fmtPct(v: number, digits = 1): string {
  return `${(v * 100).toFixed(digits)}%`;
}

export function buildSignalDecisionFlow(input: BuildDecisionFlowInput): SignalDecisionFlow {
  const {
    symbol,
    latestPrice,
    latestCandleTimestamp,
    latestFeature,
    activeWave,
    activeParams,
    estRrr,
    estSlPrice,
    mlProbability,
    mlApproved,
    baseThreshold,
    effectiveThreshold,
    valExpectancyR,
    regimeLabel,
    livePosition,
    botLastBar,
  } = input;

  // 若实盘 bot_state 中有较新的收盘扫描快照，优先融合其实盘收盘特征，避免前后端微小时差导致的误解
  const hasRecentBotBar =
    Boolean(botLastBar) &&
    botLastBar !== null &&
    botLastBar !== undefined &&
    Math.abs(latestCandleTimestamp - botLastBar.timestamp) <= 15 * 60 * 1000;

  const waveDir =
    hasRecentBotBar && botLastBar
      ? botLastBar.waveDir
      : activeWave?.direction ?? latestFeature.waveDir;

  const waveHeightAtr =
    hasRecentBotBar && botLastBar?.waveHeightAtr !== undefined
      ? botLastBar.waveHeightAtr
      : activeWave?.heightAtr ?? latestFeature.waveHeightAtr;

  const fibRatio: number | null =
    hasRecentBotBar && botLastBar
      ? botLastBar.fibRatio
      : activeWave
        ? latestFeature.fibRatio
        : null;

  const ema200Dist =
    hasRecentBotBar && botLastBar?.ema200Dist !== undefined
      ? botLastBar.ema200Dist
      : latestFeature.ema200Dist;

  const rsi =
    hasRecentBotBar && botLastBar?.rsi !== undefined
      ? botLastBar.rsi
      : latestFeature.rsi;

  const adx =
    hasRecentBotBar && botLastBar?.adx !== undefined
      ? botLastBar.adx
      : latestFeature.adx;

  const fibAligned =
    hasRecentBotBar && botLastBar?.fibAligned !== undefined
      ? botLastBar.fibAligned
      : latestFeature.fibAligned;

  const lowerWick =
    hasRecentBotBar && botLastBar?.lowerWick !== undefined
      ? botLastBar.lowerWick
      : latestFeature.lowerWick;

  const upperWick =
    hasRecentBotBar && botLastBar?.upperWick !== undefined
      ? botLastBar.upperWick
      : latestFeature.upperWick;

  const bodyRatio =
    hasRecentBotBar && botLastBar?.bodyRatio !== undefined
      ? botLastBar.bodyRatio
      : latestFeature.bodyRatio;

  const prevBodyRatio =
    hasRecentBotBar && botLastBar?.prevBodyRatio !== undefined
      ? botLastBar.prevBodyRatio
      : latestFeature.prevBodyRatio;

  const takerBuyRatio =
    hasRecentBotBar && botLastBar?.takerBuyRatio !== undefined
      ? botLastBar.takerBuyRatio
      : latestFeature.takerBuyRatio;

  const effectiveRrr =
    hasRecentBotBar && botLastBar?.rrr !== null && botLastBar?.rrr !== undefined
      ? botLastBar.rrr
      : estRrr;

  const refPrice = hasRecentBotBar && botLastBar ? botLastBar.close : latestPrice;
  const slRef =
    hasRecentBotBar && botLastBar?.slPrice !== null && botLastBar?.slPrice !== undefined
      ? botLastBar.slPrice
      : estSlPrice;
  const slDistPct =
    refPrice > 0 && slRef > 0 ? Math.abs(refPrice - slRef) / refPrice : 0;

  const effBaseTh =
    hasRecentBotBar && botLastBar?.baseThreshold !== undefined
      ? botLastBar.baseThreshold
      : baseThreshold;
  const effLiveTh =
    hasRecentBotBar && botLastBar?.effectiveThreshold !== undefined
      ? botLastBar.effectiveThreshold
      : effectiveThreshold;
  const effValExpR =
    hasRecentBotBar && botLastBar?.valExpectancyR !== undefined
      ? botLastBar.valExpectancyR
      : valExpectancyR;

  const directionLabel =
    waveDir === 1 ? '多头回踩 (LONG)' : waveDir === -1 ? '空头反弹 (SHORT)' : '震荡观望 (无主波段)';

  // Step 1: 波段幅度检查
  const hasWave = waveDir !== 0 && waveHeightAtr >= activeParams.microMinWaveAtr;
  const step1: DecisionFlowStep = {
    id: 'wave',
    order: '01',
    title: 'ZigZag 波段确认',
    status: hasWave ? 'passed' : 'blocked',
    statusLabel: hasWave ? '已满足' : '未满足 · 拦截',
    currentValue:
      waveDir === 0
        ? '无有效波段'
        : `${waveDir === 1 ? '多头' : '空头'} ${waveHeightAtr.toFixed(2)}x ATR`,
    thresholdValue: `波段 >= ${activeParams.microMinWaveAtr.toFixed(2)}x ATR`,
    detail: hasWave
      ? `已锁定${waveDir === 1 ? '上涨' : '下跌'}推动浪 (${waveHeightAtr.toFixed(2)}x ATR)`
      : waveDir === 0
        ? '尚未形成满足反转幅度的因果 ZigZag 波段'
        : `波段振幅 ${waveHeightAtr.toFixed(2)}x ATR 小于门槛 ${activeParams.microMinWaveAtr.toFixed(2)}x ATR`,
  };

  // Step 2: 黄金分割回调区检查
  const inFib =
    hasWave &&
    fibRatio !== null &&
    fibRatio >= activeParams.fibMin &&
    fibRatio <= activeParams.fibMax;
  const step2: DecisionFlowStep = {
    id: 'fib_zone',
    order: '02',
    title: '斐波那契伏击区',
    status: !hasWave ? 'pending' : inFib ? 'passed' : 'blocked',
    statusLabel: !hasWave ? '等待前序' : inFib ? '已满足' : '未满足 · 拦截',
    currentValue: fibRatio !== null ? fibRatio.toFixed(3) : '--',
    thresholdValue: `[${activeParams.fibMin.toFixed(3)} ~ ${activeParams.fibMax.toFixed(3)}]`,
    detail: !hasWave
      ? '等待有效波段确认后计算回撤位'
      : inFib
        ? `当前回撤 ${fibRatio!.toFixed(3)} 精准落入黄金分割伏击区`
        : fibRatio === null
          ? '价格已超出有效回撤跟踪区间'
          : fibRatio < activeParams.fibMin
            ? `回撤过浅 (${fibRatio.toFixed(3)} < ${activeParams.fibMin.toFixed(3)})，尚未给到理想接盘价格`
            : `回撤过深 (${fibRatio.toFixed(3)} > ${activeParams.fibMax.toFixed(3)})，波段结构趋弱`,
  };

  // Step 3: EMA200 顺势 + ADX >= 24 效率 + 主动盘口流过滤
  const trendAligned =
    (waveDir === 1 && ema200Dist > 0) ||
    (waveDir === -1 && ema200Dist < 0);
  const adxOk = adx >= 24;
  const takerAligned =
    waveDir === 1 ? takerBuyRatio >= 0.50 : waveDir === -1 ? takerBuyRatio <= 0.50 : true;
  const trendAndAdxOk = trendAligned && adxOk && takerAligned;
  const step3PriorOk = hasWave && inFib;
  const step3: DecisionFlowStep = {
    id: 'trend_adx',
    order: '03',
    title: '顺势 EMA200 · ADX≥24 · 盘口流',
    status: !step3PriorOk ? 'pending' : trendAndAdxOk ? 'passed' : 'blocked',
    statusLabel: !step3PriorOk ? '等待前序' : trendAndAdxOk ? '已满足' : '未满足 · 拦截',
    currentValue: `${ema200Dist >= 0 ? '+' : ''}${ema200Dist.toFixed(2)} ATR · ADX ${adx.toFixed(1)} · 买${fmtPct(takerBuyRatio, 0)}`,
    thresholdValue: `${waveDir === 1 ? 'EMA200>0 & 买盘≥50%' : waveDir === -1 ? 'EMA200<0 & 买盘≤50%' : '严格顺势'} & ADX≥24`,
    detail: !step3PriorOk
      ? trendAndAdxOk
        ? `大势、动能与盘口全达标 (EMA200 ${ema200Dist >= 0 ? '+' : ''}${ema200Dist.toFixed(2)} ATR)`
        : !trendAligned
          ? `当前价格与波段方向逆势 (EMA200 ${ema200Dist >= 0 ? '+' : ''}${ema200Dist.toFixed(2)} ATR)`
          : !adxOk
            ? `ADX (${adx.toFixed(1)}) < 24，低效震荡禁止入场`
            : `主动盘口(${fmtPct(takerBuyRatio, 1)})与方向背离`
      : trendAndAdxOk
        ? `严格顺应 EMA200 (${ema200Dist >= 0 ? '+' : ''}${ema200Dist.toFixed(2)} ATR)、ADX ${adx.toFixed(1)} ≥ 24 且盘口顺向`
        : !trendAligned
          ? `${waveDir === 1 ? '多头波段但价格跌破 EMA200' : '空头波段但价格站上 EMA200'}，禁止逆势接刀`
          : !adxOk
            ? `ADX 趋势效率仅 ${adx.toFixed(1)} (需 ≥ 24，避开低效磨刀震荡)`
            : `主动买盘占比 ${fmtPct(takerBuyRatio, 1)} 与 ${waveDir === 1 ? '做多(≥50%)' : '做空(≤50%)'} 方向冲突`,
  };

  // Step 4: 反转 K 线探针或吞没形态
  const bullCandle =
    (lowerWick > 0.34 && bodyRatio > -0.15) ||
    bodyRatio > 0.38 ||
    (bodyRatio > 0.20 && prevBodyRatio < -0.20);
  const bearCandle =
    (upperWick > 0.34 && bodyRatio < 0.15) ||
    bodyRatio < -0.38 ||
    (bodyRatio < -0.20 && prevBodyRatio > 0.20);
  const candleOk = waveDir === 1 ? bullCandle : waveDir === -1 ? bearCandle : false;
  const relevantWick = waveDir === -1 ? upperWick : lowerWick;
  const step4PriorOk = step3PriorOk && trendAndAdxOk;

  const step4: DecisionFlowStep = {
    id: 'candle_pattern',
    order: '04',
    title: 'K 线反转探针',
    status: !step4PriorOk ? 'pending' : candleOk ? 'passed' : 'blocked',
    statusLabel: !step4PriorOk ? '等待前序' : candleOk ? '已满足' : '未满足 · 拦截',
    currentValue: `${waveDir === -1 ? '上影' : '下影'} ${fmtPct(relevantWick, 0)} · 实体 ${fmtPct(bodyRatio, 0)}`,
    thresholdValue: '影线 > 34% 且不逆实体 或 强吞没',
    detail: !step4PriorOk
      ? candleOk
        ? '当前 K 线已出现止跌/受阻形态'
        : '等待价格在回撤区出现探针或吞没反转信号'
      : candleOk
        ? `触发有效${waveDir === 1 ? '看涨' : '看跌'}反转 K 线形态`
        : `${waveDir === 1 ? '下影线' : '上影线'} ${fmtPct(relevantWick, 0)} (需 >34% 且收稳) 或强吞没未确认`,
  };

  // Step 5: 结构盈亏比与防扫损止损距
  const slFibVal = activeParams.slFibLevel ?? DEFAULT_CONFIG.slFibLevel;
  const slBufVal = activeParams.slAtrBuffer ?? DEFAULT_CONFIG.slAtrBuffer;
  const slOk = slDistPct <= 0 ? false : slDistPct >= activeParams.minSlPct;
  const rrrOk = effectiveRrr >= activeParams.minRrr;
  const rrrAndSlOk = slOk && rrrOk;
  const step5PriorOk = step4PriorOk && candleOk;

  const step5: DecisionFlowStep = {
    id: 'rrr_sl',
    order: '05',
    title: '盈亏比与防扫损 SL',
    status: !step5PriorOk ? 'pending' : rrrAndSlOk ? 'passed' : 'blocked',
    statusLabel: !step5PriorOk ? '等待前序' : rrrAndSlOk ? '已满足' : '未满足 · 拦截',
    currentValue: `RRR ${effectiveRrr > 0 ? effectiveRrr.toFixed(2) : '--'}:1 · SL ${fmtPct(slDistPct, 2)}`,
    thresholdValue: `RRR >= ${activeParams.minRrr.toFixed(2)} & SL >= ${fmtPct(activeParams.minSlPct, 2)}`,
    detail: !step5PriorOk
      ? `止损 ${slFibVal.toFixed(2)}x+${slBufVal.toFixed(2)}ATR · 测算 RRR ${effectiveRrr > 0 ? effectiveRrr.toFixed(2) : '--'}:1`
      : rrrAndSlOk
        ? `盈亏比 ${effectiveRrr.toFixed(2)}:1 与防扫损止损距 ${fmtPct(slDistPct, 2)} (${slFibVal.toFixed(2)}x+${slBufVal.toFixed(2)}ATR) 均达标`
        : !slOk
          ? `止损距 ${fmtPct(slDistPct, 2)} 小于最小防磨损下限 ${fmtPct(activeParams.minSlPct, 2)}`
          : `结构盈亏比 ${effectiveRrr.toFixed(2)}:1 低于门槛 ${activeParams.minRrr.toFixed(2)}:1`,
  };

  // Step 6: AI 期望与动态门槛审批
  const candPassed = step5PriorOk && rrrAndSlOk;
  const probVal = mlProbability ?? 0;
  const { approved: evApproved, evR } = evaluateMlSignalApproval(
    probVal,
    effectiveRrr,
    effLiveTh,
    latestFeature.regime ?? 'BALANCED'
  );
  const aiPass = candPassed && (mlApproved || evApproved);

  let step6: DecisionFlowStep;
  if (livePosition.hasPos) {
    step6 = {
      id: 'ai_gate',
      order: '06',
      title: 'AI 期望门槛与持仓',
      status: 'blocked',
      statusLabel: '持仓跳过',
      currentValue: `持仓 ${livePosition.side?.toUpperCase() || ''}`,
      thresholdValue: `空仓 & P >= ${fmtPct(effLiveTh, 1)}`,
      detail: `${symbol} 当前已持有仓位，跳过重复开仓`,
    };
  } else if (!candPassed) {
    step6 = {
      id: 'ai_gate',
      order: '06',
      title: 'AI 期望门槛审批',
      status: 'pending',
      statusLabel: '待形态触发',
      currentValue: mlProbability !== null ? `P_Win ${fmtPct(probVal, 1)}` : '未触发候选',
      thresholdValue: `动态门槛 ${fmtPct(effLiveTh, 1)}`,
      detail: '需先通过 01~05 结构与防扫损门槛后，才由 AI + 期望收益裁决放行',
    };
  } else if (aiPass) {
    step6 = {
      id: 'ai_gate',
      order: '06',
      title: 'AI 期望门槛审批',
      status: 'passed',
      statusLabel: '审批放行',
      currentValue: `P_Win ${fmtPct(probVal, 1)} · EV ${evR >= 0 ? '+' : ''}${evR.toFixed(2)}R`,
      thresholdValue: `动态门槛 ${fmtPct(effLiveTh, 1)}`,
      detail:
        probVal >= effLiveTh
          ? `AI 预测胜率 ${fmtPct(probVal, 1)} >= 动态门槛 ${fmtPct(effLiveTh, 1)} (期望 ${evR >= 0 ? '+' : ''}${evR.toFixed(2)}R)，允许开仓`
          : `高盈亏比正期望放行：虽 P_Win ${fmtPct(probVal, 1)} 略低于门槛，但净期望 ${evR >= 0 ? '+' : ''}${evR.toFixed(2)}R >= +0.24R (RRR>=2.10)，允许开仓`,
    };
  } else {
    step6 = {
      id: 'ai_gate',
      order: '06',
      title: 'AI 期望门槛审批',
      status: 'blocked',
      statusLabel: 'AI 拦截',
      currentValue: `P_Win ${fmtPct(probVal, 1)} · EV ${evR >= 0 ? '+' : ''}${evR.toFixed(2)}R`,
      thresholdValue: `动态门槛 ${fmtPct(effLiveTh, 1)}`,
      detail: `候选形态已满足，但 AI 胜率 ${fmtPct(probVal, 1)} < 动态门槛 ${fmtPct(effLiveTh, 1)} (净期望 ${evR >= 0 ? '+' : ''}${evR.toFixed(2)}R)，防假突破拦截`,
    };
  }

  const steps: DecisionFlowStep[] = [step1, step2, step3, step4, step5, step6];

  const firstBlocked = steps.find((s) => s.status === 'blocked');
  let blockingStepId: SignalDecisionFlow['blockingStepId'] = null;
  let headline = '';
  let blockingReason = '';

  if (livePosition.hasPos) {
    blockingStepId = 'holding_position';
    headline = `${symbol} 当前正在持仓中，暂不叠加新单`;
    blockingReason = step6.detail;
  } else if (!firstBlocked && step6.status === 'passed') {
    blockingStepId = null;
    headline = `${symbol} 全链路 6 关均已通过，满足开仓触发条件`;
    blockingReason = step6.detail;
  } else if (firstBlocked) {
    blockingStepId = firstBlocked.id;
    headline = `暂未开仓 · 卡在 [${firstBlocked.order} ${firstBlocked.title}]`;
    blockingReason = firstBlocked.detail;
  } else {
    blockingStepId = 'wave';
    headline = `${symbol} 等待市场形成完整入场条件`;
    blockingReason = '继续实时扫描下一根 5m 收盘形态';
  }

  const delta = Math.round((effLiveTh - effBaseTh) * 1000) / 10;
  const thresholdAdjustmentLabel =
    delta > 0.05
      ? `${regimeLabel}${effValExpR <= 0 ? '+负期望防御' : ''} · 从严 +${delta.toFixed(1)}%`
      : delta < -0.05
        ? `${regimeLabel}(正期望) · 适度放宽 ${delta.toFixed(1)}%`
        : `${regimeLabel} · 维持 OOS 基准`;

  // 关键特征诊断明细（明确区分“硬性入场门槛”与“AI 权重特征”）
  const rsiStatus: FeatureDiagnosticItem['status'] =
    rsi >= 30 && rsi <= 70 ? 'ok' : 'neutral';
  const featureDiagnostics: FeatureDiagnosticItem[] = [
    {
      key: 'waveHeightAtr',
      label: 'waveHeightAtr (波段幅度)',
      role: '硬性入场门槛',
      currentValue: `${waveHeightAtr.toFixed(2)}x ATR`,
      requirement: `>= ${activeParams.microMinWaveAtr.toFixed(2)}x ATR`,
      status: hasWave ? 'ok' : 'fail',
      statusText: hasWave ? '达标' : '未达标',
    },
    {
      key: 'fibRatio',
      label: 'fibRatio (回撤深度)',
      role: '硬性入场门槛',
      currentValue: fibRatio !== null ? fibRatio.toFixed(3) : '无波段',
      requirement: `${activeParams.fibMin.toFixed(3)} ~ ${activeParams.fibMax.toFixed(3)}`,
      status: !hasWave ? 'neutral' : inFib ? 'ok' : 'fail',
      statusText: !hasWave ? '待波段' : inFib ? '区內' : '区外',
    },
    {
      key: 'ema200Dist',
      label: 'ema200Dist (均线趋势)',
      role: '硬性入场门槛',
      currentValue: `${ema200Dist >= 0 ? '+' : ''}${ema200Dist.toFixed(2)} ATR`,
      requirement:
        waveDir === 1
          ? '> 0 ATR (严格多头顺势)'
          : waveDir === -1
            ? '< 0 ATR (严格空头顺势)'
            : '多头>0 / 空头<0',
      status: waveDir === 0 ? 'neutral' : trendAligned ? 'ok' : 'fail',
      statusText: waveDir === 0 ? (ema200Dist > 0 ? '偏多' : '偏空') : trendAligned ? '顺势' : '逆势拦截',
    },
    {
      key: 'adx',
      label: 'adx (趋势动能)',
      role: '硬性入场门槛',
      currentValue: adx.toFixed(1),
      requirement: '>= 24.0',
      status: adxOk ? 'ok' : 'fail',
      statusText: adxOk ? '趋势达标' : '低效震荡',
    },
    {
      key: 'fibAligned',
      label: 'fibAligned (大小周期共振)',
      role: 'AI 权重特征',
      currentValue: fibAligned === 1 ? '1 (共振)' : '0 (单周期)',
      requirement: 'AI 加分项 (1=与中浪同向)',
      status: fibAligned === 1 ? 'ok' : 'neutral',
      statusText: fibAligned === 1 ? '大小浪同向' : 'AI 权重参照',
    },
    {
      key: 'rsi',
      label: 'rsi (14期强弱)',
      role: 'AI 权重特征',
      currentValue: rsi.toFixed(1),
      requirement: '常态 30~70 (AI 校准极端位)',
      status: rsiStatus,
      statusText: rsi > 70 ? '偏超买' : rsi < 30 ? '偏超卖' : '常态区间',
    },
    {
      key: 'takerBuyRatio',
      label: 'takerBuyRatio (主动买盘)',
      role: '硬门槛 + AI 特征',
      currentValue: fmtPct(takerBuyRatio, 1),
      requirement: '做多 >= 50% / 做空 <= 50%',
      status: waveDir === 0 ? 'neutral' : takerAligned ? 'ok' : 'fail',
      statusText: takerAligned ? (takerBuyRatio >= 0.52 ? '买盘占优' : takerBuyRatio <= 0.48 ? '卖盘占优' : '顺向确认') : '盘口背离',
    },
  ];

  return {
    symbol,
    directionLabel,
    headline,
    blockingStepId,
    blockingReason,
    dataSourceLabel: hasRecentBotBar ? '融合实盘 5m 收盘快照' : '基于前端最新 K 线实时推演',
    baseThreshold: effBaseTh,
    effectiveThreshold: effLiveTh,
    valExpectancyR: effValExpR,
    thresholdAdjustmentLabel,
    steps,
    featureDiagnostics,
  };
}

export function buildTriEngineOverview(params: {
  latestFeature: CandleFeatures;
  activeWave: ZigZagWave | null;
  activeParams: AdaptiveActiveParams;
  config: StrategyConfig;
  botLastBar?: BotLastBar | null;
  latestCandleTimestamp?: number;
}): TriEngineOverview {
  const {
    latestFeature,
    activeWave,
    activeParams,
    config,
    botLastBar,
    latestCandleTimestamp = Date.now(),
  } = params;

  const hasRecentBotBar =
    Boolean(botLastBar) &&
    botLastBar !== null &&
    botLastBar !== undefined &&
    Math.abs(latestCandleTimestamp - botLastBar.timestamp) <= 15 * 60 * 1000;

  const enableFib = config.enableFibEngine ?? true;
  const enableSqueeze = config.enableSqueezeEngine ?? true;
  const enableSweep = config.enableSweepEngine ?? true;
  const trailingStopEnabled = config.trailingStopEnabled ?? true;
  const tfMode = config.timeframeMode ?? 'auto_mtf';

  const htfRaw =
    hasRecentBotBar && botLastBar?.htfTrendDir !== undefined
      ? botLastBar.htfTrendDir
      : (latestFeature.htfTrendDir ?? 0);
  const htfBias: 1 | -1 | 0 = htfRaw > 0 ? 1 : htfRaw < 0 ? -1 : 0;
  const htfBiasLabel =
    htfBias === 1
      ? '15m 多头顺风'
      : htfBias === -1
        ? '15m 空头顺风'
        : '15m 震荡中性';

  const waveDir =
    hasRecentBotBar && botLastBar ? botLastBar.waveDir : activeWave?.direction ?? latestFeature.waveDir;
  const waveHeightAtr =
    hasRecentBotBar && botLastBar?.waveHeightAtr !== undefined
      ? botLastBar.waveHeightAtr
      : activeWave?.heightAtr ?? latestFeature.waveHeightAtr;
  const fibRatio =
    hasRecentBotBar && botLastBar ? botLastBar.fibRatio : latestFeature.fibRatio;
  const inFibZone =
    waveDir !== 0 &&
    waveHeightAtr >= activeParams.microMinWaveAtr &&
    fibRatio !== null &&
    fibRatio >= activeParams.fibMin &&
    fibRatio <= activeParams.fibMax;

  const squeezeOn =
    hasRecentBotBar && botLastBar?.squeezeOn !== undefined
      ? Boolean(botLastBar.squeezeOn)
      : (latestFeature.squeezeOn ?? 0) === 1;
  const squeezeBoDir =
    hasRecentBotBar && botLastBar?.squeezeBreakoutDir !== undefined
      ? botLastBar.squeezeBreakoutDir
      : (latestFeature.squeezeBreakoutDir ?? 0);
  const sweepDir =
    hasRecentBotBar && botLastBar?.sweepDir !== undefined
      ? botLastBar.sweepDir
      : (latestFeature.sweepDir ?? 0);

  const fibTriggered =
    enableFib &&
    ((hasRecentBotBar && botLastBar?.activeEngine === 'FIB_PULLBACK' && botLastBar.candSignal !== 0) ||
      inFibZone);
  const squeezeTriggered = enableSqueeze && squeezeBoDir !== 0;
  const sweepTriggered = enableSweep && sweepDir !== 0;

  let activeEngine: StrategyEngineId | null = null;
  if (hasRecentBotBar && botLastBar?.activeEngine && botLastBar.candSignal !== 0) {
    activeEngine = botLastBar.activeEngine as StrategyEngineId;
  } else if (fibTriggered) {
    activeEngine = 'FIB_PULLBACK';
  } else if (squeezeTriggered) {
    activeEngine = 'SQUEEZE_BREAKOUT';
  } else if (sweepTriggered) {
    activeEngine = 'LIQUIDITY_SWEEP';
  }

  const activeEngineLabel =
    activeEngine === 'FIB_PULLBACK'
      ? '黄金回踩 (Fib)'
      : activeEngine === 'SQUEEZE_BREAKOUT'
        ? '挤压突破 (Squeeze)'
        : activeEngine === 'LIQUIDITY_SWEEP'
          ? '扫损收回 (Sweep)'
          : '三引擎待机扫描中';

  const cards: TriEngineCardState[] = [
    {
      engine: 'FIB_PULLBACK',
      title: '1. 黄金口袋回踩 (Fib)',
      enabled: enableFib,
      status: !enableFib ? 'disabled' : fibTriggered ? 'triggered' : 'standby',
      statusLabel: !enableFib ? '已关闭' : fibTriggered ? '进入伏击区' : '蓄势跟踪',
      directionLabel:
        waveDir === 1 ? '多头浪' : waveDir === -1 ? '空头浪' : '待波段',
      summary: !enableFib
        ? '引擎已关闭'
        : waveDir === 0
          ? '等待 ZigZag 因果主浪确认'
          : `回撤 ${fibRatio !== null ? fibRatio.toFixed(3) : '--'} · 目标 [${activeParams.fibMin.toFixed(2)}~${activeParams.fibMax.toFixed(2)}]`,
      slStrategy: `结构 ${activeParams.slFibLevel?.toFixed(2) ?? '1.05'}x + ${(activeParams.slAtrBuffer ?? 0.6).toFixed(2)} ATR 防扫`,
    },
    {
      engine: 'SQUEEZE_BREAKOUT',
      title: '2. 挤压突破跟进 (Squeeze)',
      enabled: enableSqueeze,
      status: !enableSqueeze ? 'disabled' : squeezeTriggered ? 'triggered' : 'standby',
      statusLabel: !enableSqueeze
        ? '已关闭'
        : squeezeTriggered
          ? squeezeBoDir > 0
            ? '多头放量突破'
            : '空头放量跌破'
          : squeezeOn
            ? '波动收缩蓄力中'
            : '常态待机',
      directionLabel:
        squeezeBoDir > 0 ? '向上突破' : squeezeBoDir < 0 ? '向下跌破' : squeezeOn ? '窄幅挤压' : '待突破',
      summary: !enableSqueeze
        ? '引擎已关闭'
        : squeezeTriggered
          ? '布林挤压后放量击穿 20 周期箱体'
          : squeezeOn
            ? 'BB 窄于 KC，等待方向放量击穿前高/前低'
            : '监控波动率收缩与 20 根箱体突破',
      slStrategy: '箱体中轨/极值外扩 ATR 保护 + 移动追踪止损',
    },
    {
      engine: 'LIQUIDITY_SWEEP',
      title: '3. 假突破扫损收回 (Sweep)',
      enabled: enableSweep,
      status: !enableSweep ? 'disabled' : sweepTriggered ? 'triggered' : 'standby',
      statusLabel: !enableSweep
        ? '已关闭'
        : sweepTriggered
          ? sweepDir > 0
            ? '下扫多头收回'
            : '上扫空头收回'
          : '巡检插针陷阱',
      directionLabel:
        sweepDir > 0 ? '底扫收回 LONG' : sweepDir < 0 ? '顶扫收回 SHORT' : '监控 24K 极值',
      summary: !enableSweep
        ? '引擎已关闭'
        : sweepTriggered
          ? '刺穿 24 根极值后迅速收回并收出拒单影线'
          : '捕捉止损猎杀假突破后的反转收回机会',
      slStrategy: '扫损针尖外侧防扫宽损 (~0.80 ATR) · 顺势高盈亏比收回',
    },
  ];

  return {
    timeframeLabel:
      tfMode === 'auto_mtf' ? '15m定势 + 5m入场' : tfMode === '15m' ? '纯 15m 降噪' : '纯 5m 高敏',
    htfBias,
    htfBiasLabel,
    trailingStopEnabled,
    trailingPlanLabel: trailingStopEnabled
      ? '+1.75R 锁 +0.45R 净利 · +2.25R 启动 ATR 追踪锁盈'
      : '固定静态 TP/SL（已关闭追踪移动）',
    activeEngine,
    activeEngineLabel,
    cards,
  };
}

