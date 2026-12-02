import React, { useRef, useEffect, useState, useMemo } from 'react';
import {
  AdaptiveParamsSnapshot,
  Candle,
  CandleFeatures,
  Signal,
  StrategyConfig,
  ZigZagWave,
} from '../types/trading';
import { computeFibLevels, getEngineShortLabel } from '../engine/fibonacciEngine';
import { formatSymbolPrice, getAssetUnit, roundSymbolPrice } from '../engine/symbolUtils';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Maximize2,
  Minimize2,
  ChevronUp,
  ChevronDown,
  Layers,
  Sparkles,
  TrendingUp,
  Target,
  Compass,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';

interface CandleChartProps {
  symbol?: string;
  candles: Candle[];
  signals: Signal[];
  activeWaves: (ZigZagWave | null)[];
  ema50: number[];
  ema200: number[];
  ema600: number[];
  features?: CandleFeatures[];
  config?: StrategyConfig;
  adaptiveSnapshot?: AdaptiveParamsSnapshot | null;
  onSelectSignal?: (signal: Signal) => void;
}

export const CandleChart: React.FC<CandleChartProps> = ({
  symbol = 'XAUUSDT',
  candles,
  signals,
  activeWaves,
  ema50,
  ema200,
  ema600,
  features,
  config,
  adaptiveSnapshot,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // 视口管理（移动端默认 60 根，桌面端 120 根）
  const [viewCount, setViewCount] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 60 : 120
  );
  const [offsetRight, setOffsetRight] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStartX, setDragStartX] = useState<number>(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [chartMode, setChartMode] = useState<'compact' | 'expanded' | 'collapsed'>('compact');
  const [containerVersion, setContainerVersion] = useState<number>(0);

  // 策略底层思路图层显隐控制
  const [showFib, setShowFib] = useState<boolean>(true); // 1. 斐波那契伏击区与黄金口袋
  const [showZigZag, setShowZigZag] = useState<boolean>(true); // 2. 因果波段向量与拐点锚定
  const [showTrendRibbon, setShowTrendRibbon] = useState<boolean>(true); // 3. EMA50/200 顺势能量带与生命线
  const [showPinbars, setShowPinbars] = useState<boolean>(true); // 4. K线反转探针识别
  const [showRrBoxes, setShowRrBoxes] = useState<boolean>(true); // 5. 盈亏比结构与预期投影框
  const [showEma, setShowEma] = useState<boolean>(true); // EMA 均线组
  const [showSignals, setShowSignals] = useState<boolean>(true); // 成交信号标记
  const [showVolume, setShowVolume] = useState<boolean>(true); // 成交量柱
  const [showBlueprint, setShowBlueprint] = useState<boolean>(false); // 展开底层思路图解说明

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      setContainerVersion((v) => v + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [chartMode]);

  const n = candles.length;
  const startIndex = Math.max(0, n - viewCount - offsetRight);
  const endIndex = Math.min(n, n - offsetRight);
  const visibleCandles = useMemo(
    () => candles.slice(startIndex, endIndex),
    [candles, startIndex, endIndex]
  );

  const handleZoom = (delta: number) => {
    setViewCount((prev) => Math.max(35, Math.min(400, prev + delta)));
  };

  const handleReset = () => {
    setViewCount(typeof window !== 'undefined' && window.innerWidth < 640 ? 60 : 120);
    setOffsetRight(0);
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.deltaY < 0) {
      handleZoom(-15);
    } else {
      handleZoom(15);
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    setIsDragging(true);
    setDragStartX(e.clientX);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const rightMargin = rect.width < 520 ? 54 : 70;
    const chartWidth = Math.max(120, rect.width - rightMargin);
    const barWidth = chartWidth / (visibleCandles.length || 1);
    const relIndex = Math.floor(x / barWidth);

    if (relIndex >= 0 && relIndex < visibleCandles.length) {
      setHoverIndex(startIndex + relIndex);
    } else {
      setHoverIndex(null);
    }

    if (isDragging) {
      const dx = e.clientX - dragStartX;
      const barsShift = Math.round(dx / barWidth);
      if (barsShift !== 0) {
        setOffsetRight((prev) => Math.max(0, Math.min(n - viewCount, prev + barsShift)));
        setDragStartX(e.clientX);
      }
    }
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      setIsDragging(true);
      setDragStartX(e.touches[0].clientX);
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isDragging || e.touches.length !== 1 || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const chartWidth = Math.max(120, rect.width - 56);
    const barWidth = chartWidth / (visibleCandles.length || 1);
    const clientX = e.touches[0].clientX;
    const dx = clientX - dragStartX;
    const barsShift = Math.round(dx / barWidth);
    if (barsShift !== 0) {
      setOffsetRight((prev) => Math.max(0, Math.min(Math.max(0, n - viewCount), prev + barsShift)));
      setDragStartX(clientX);
    }
  };

  const handleTouchEnd = () => {
    setIsDragging(false);
  };

  // 获取当前生效策略参数
  const activeParams = useMemo(() => {
    const baseSnap = adaptiveSnapshot?.activeConfig;
    return {
      microRevAtr: baseSnap?.microRevAtr ?? config?.microRevAtr ?? 1.6,
      microMinWaveAtr: baseSnap?.microMinWaveAtr ?? config?.microMinWaveAtr ?? 2.8,
      fibMin: baseSnap?.fibMin ?? config?.fibMin ?? 0.382,
      fibMax: baseSnap?.fibMax ?? config?.fibMax ?? 0.786,
      slFibLevel: baseSnap?.slFibLevel ?? config?.slFibLevel ?? 1.05,
      slAtrBuffer: baseSnap?.slAtrBuffer ?? config?.slAtrBuffer ?? 0.60,
      tpFibExt: baseSnap?.tpFibExt ?? config?.tpFibExt ?? 0.20,
      minRrr: baseSnap?.minRrr ?? config?.minRrr ?? 1.08,
      minSlPct: baseSnap?.minSlPct ?? config?.minSlPct ?? 0.0020,
    };
  }, [adaptiveSnapshot?.activeConfig, config]);

  // 画布主渲染循环
  useEffect(() => {
    if (chartMode === 'collapsed') return;
    const canvas = canvasRef.current;
    if (!canvas || visibleCandles.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    const isNarrow = width < 520;
    const rightMargin = isNarrow ? 56 : 74;
    const topMargin = isNarrow ? 18 : 24;
    const bottomMargin = 22;
    const chartWidth = width - rightMargin;
    const mainChartHeight = showVolume
      ? (height - topMargin - bottomMargin) * 0.75
      : height - topMargin - bottomMargin;
    const volumeChartTop = mainChartHeight + topMargin + 8;
    const volumeChartHeight = Math.max(12, height - volumeChartTop - bottomMargin);

    // 背景底色
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, width, height);

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    let maxVolume = 0;

    for (let i = startIndex; i < endIndex; i++) {
      const c = candles[i];
      if (c.low < minPrice) minPrice = c.low;
      if (c.high > maxPrice) maxPrice = c.high;
      if (c.volume > maxVolume) maxVolume = c.volume;

      if (showEma) {
        if (ema50[i] && ema50[i] > 0) {
          minPrice = Math.min(minPrice, ema50[i]);
          maxPrice = Math.max(maxPrice, ema50[i]);
        }
        if (ema200[i] && ema200[i] > 0) {
          minPrice = Math.min(minPrice, ema200[i]);
          maxPrice = Math.max(maxPrice, ema200[i]);
        }
      }
    }

    // 寻找当前最靠近视口尾部的有效波段，用于绘制斐波那契伏击区与实时盈亏比投影
    let curWave: ZigZagWave | null = null;
    for (let i = endIndex - 1; i >= startIndex; i--) {
      if (activeWaves[i]) {
        curWave = activeWaves[i];
        break;
      }
    }
    if (!curWave && activeWaves.length > 0) {
      curWave = activeWaves[activeWaves.length - 1];
    }

    // 扩展价格纵坐标以容纳止损/止盈与黄金分割
    if (curWave && showFib) {
      minPrice = Math.min(minPrice, curWave.startPrice, curWave.endPrice);
      maxPrice = Math.max(maxPrice, curWave.startPrice, curWave.endPrice);
    }

    const priceRange = maxPrice - minPrice || 1;
    minPrice -= priceRange * 0.06;
    maxPrice += priceRange * 0.06;
    const paddedRange = maxPrice - minPrice;

    const priceToY = (price: number) => {
      return topMargin + (1 - (price - minPrice) / paddedRange) * mainChartHeight;
    };

    const numBars = visibleCandles.length;
    const barWidth = chartWidth / numBars;
    const candleWidth = Math.max(1.5, barWidth * 0.72);

    const indexToX = (idx: number) => {
      return (idx - startIndex) * barWidth + barWidth / 2;
    };

    // 1. 水平价格参考网格
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#1e293b';
    ctx.fillStyle = '#64748b';
    ctx.font = isNarrow ? '9px JetBrains Mono, monospace' : '10px JetBrains Mono, monospace';
    ctx.textAlign = 'left';

    const gridSteps = isNarrow ? 4 : 6;
    for (let i = 0; i <= gridSteps; i++) {
      const p = minPrice + (paddedRange * i) / gridSteps;
      const y = priceToY(p);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(chartWidth, y);
      ctx.stroke();

      ctx.fillText(formatSymbolPrice(p, isNarrow), chartWidth + 5, y + 3);
    }

    // 2. 垂直时间刻度线
    const timeStep = Math.max(1, Math.floor(numBars / 6));
    for (let i = 0; i < numBars; i += timeStep) {
      const c = visibleCandles[i];
      const x = i * barWidth + barWidth / 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height - bottomMargin);
      ctx.stroke();

      const timeStr = new Date(c.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const textX = Math.max(4, Math.min(chartWidth - 46, x - 15));
      ctx.fillText(timeStr, textX, height - 8);
    }

    // 3. 【策略图层 1】：EMA50 与 EMA200 顺势能量带 (Trend Ribbon & Lifeline)
    if (showTrendRibbon && ema50.length > 0 && ema200.length > 0) {
      for (let i = startIndex; i < endIndex - 1; i++) {
        const e50_1 = ema50[i];
        const e200_1 = ema200[i];
        const e50_2 = ema50[i + 1];
        const e200_2 = ema200[i + 1];

        if (e50_1 > 0 && e200_1 > 0 && e50_2 > 0 && e200_2 > 0) {
          const x1 = indexToX(i);
          const x2 = indexToX(i + 1);
          const y50_1 = priceToY(e50_1);
          const y200_1 = priceToY(e200_1);
          const y50_2 = priceToY(e50_2);
          const y200_2 = priceToY(e200_2);

          const isBullTrend = e50_1 >= e200_1;
          ctx.fillStyle = isBullTrend
            ? 'rgba(16, 185, 129, 0.08)' // 多头顺势能量带
            : 'rgba(244, 63, 94, 0.08)'; // 空头顺势能量带

          ctx.beginPath();
          ctx.moveTo(x1, y50_1);
          ctx.lineTo(x2, y50_2);
          ctx.lineTo(x2, y200_2);
          ctx.lineTo(x1, y200_1);
          ctx.closePath();
          ctx.fill();
        }
      }
    }

    // 4. 【策略图层 2】：斐波那契伏击区与黄金口袋 (Fibonacci Golden Pocket Ambush Zone)
    if (showFib && curWave) {
      const fibs = computeFibLevels(curWave.startPrice, curWave.endPrice, curWave.direction);
      const waveRange = Math.abs(curWave.endPrice - curWave.startPrice);
      const estAtr = waveRange / Math.max(1, curWave.heightAtr);

      // 计算结构止损位（slFibLevel + slAtrBuffer 防扫损缓冲）与结构止盈位
      let slPrice = 0;
      let tpPrice = 0;
      if (curWave.direction === 1) {
        slPrice = curWave.endPrice - activeParams.slFibLevel * waveRange - activeParams.slAtrBuffer * estAtr;
        tpPrice = curWave.endPrice + activeParams.tpFibExt * waveRange;
      } else {
        slPrice = curWave.endPrice + activeParams.slFibLevel * waveRange + activeParams.slAtrBuffer * estAtr;
        tpPrice = curWave.endPrice - activeParams.tpFibExt * waveRange;
      }

      const waveApexX = Math.max(0, indexToX(curWave.endIdx));
      const zoneStartX = Math.min(chartWidth - 40, waveApexX);

      // 4.1 黄金口袋区间高亮 (0.500 ~ 0.618)
      const y500 = priceToY(fibs.level500);
      const y618 = priceToY(fibs.level618);
      const pocketTop = Math.min(y500, y618);
      const pocketHeight = Math.abs(y618 - y500);

      // 渐变填充伏击口袋
      const pocketGrad = ctx.createLinearGradient(zoneStartX, 0, chartWidth, 0);
      pocketGrad.addColorStop(0, 'rgba(245, 158, 11, 0.20)');
      pocketGrad.addColorStop(1, 'rgba(245, 158, 11, 0.08)');
      ctx.fillStyle = pocketGrad;
      ctx.fillRect(zoneStartX, pocketTop, chartWidth - zoneStartX, pocketHeight);

      // 4.2 止损防插针缓冲区高亮 (1.000 ~ SL)
      const y1000 = priceToY(fibs.level1000);
      const ySl = priceToY(slPrice);
      const slTop = Math.min(y1000, ySl);
      const slHeight = Math.max(3, Math.abs(ySl - y1000));
      ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
      ctx.fillRect(zoneStartX, slTop, chartWidth - zoneStartX, slHeight);

      // 4.3 斐波那契各级别水平线与标签
      const fibLines = [
        { name: '0.000 极值位', price: fibs.level0, color: '#94a3b8', dash: [4, 4] },
        { name: '0.382 浅次回踩', price: fibs.level382, color: '#38bdf8', dash: [3, 3] },
        { name: '0.500 黄金口袋', price: fibs.level500, color: '#fbbf24', dash: [5, 3] },
        { name: '0.618 黄金口袋', price: fibs.level618, color: '#f59e0b', dash: [5, 3] },
        { name: '0.786 极限防守', price: fibs.level786, color: '#fb7185', dash: [3, 3] },
        { name: '1.000 结构基准', price: fibs.level1000, color: '#c084fc', dash: [4, 4] },
        { name: `SL 防扫损(${activeParams.slFibLevel.toFixed(2)}+${activeParams.slAtrBuffer.toFixed(2)}ATR)`, price: slPrice, color: '#ef4444', dash: [6, 3] },
        { name: `TP 结构止盈(+${activeParams.tpFibExt.toFixed(2)})`, price: tpPrice, color: '#10b981', dash: [6, 3] },
      ];

      fibLines.forEach((line) => {
        if (line.price >= minPrice && line.price <= maxPrice) {
          const y = priceToY(line.price);
          ctx.setLineDash(line.dash);
          ctx.strokeStyle = line.color;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(zoneStartX, y);
          ctx.lineTo(chartWidth, y);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.font = isNarrow ? '9px JetBrains Mono, monospace' : '10px JetBrains Mono, monospace';
          const labelTxt = isNarrow
            ? `${line.name.split(' ')[0]} ${formatSymbolPrice(line.price, true)}`
            : `${line.name} ${formatSymbolPrice(line.price)}`;
          const textMetrics = ctx.measureText(labelTxt);
          ctx.fillStyle = 'rgba(9, 13, 22, 0.85)';
          ctx.fillRect(zoneStartX + 6, y - 12, textMetrics.width + 6, 13);
          ctx.fillStyle = line.color;
          ctx.fillText(labelTxt, zoneStartX + 9, y - 2);
        }
      });
    }

    // 5. 【策略图层 3】：因果 ATR-ZigZag 波段向量与拐点锚定 (Causal Wave Vectors & Swing Pivots)
    if (showZigZag) {
      // 收集可见区间内所有的波段拐点
      const distinctWaves: ZigZagWave[] = [];
      const seenWaveKeys = new Set<string>();
      for (let i = startIndex; i < endIndex; i++) {
        const w = activeWaves[i];
        if (w) {
          const key = `${w.direction}_${w.startIdx}_${w.endIdx}`;
          if (!seenWaveKeys.has(key)) {
            seenWaveKeys.add(key);
            distinctWaves.push(w);
          }
        }
      }

      distinctWaves.forEach((w) => {
        const xStart = indexToX(w.startIdx);
        const yStart = priceToY(w.startPrice);
        const xEnd = indexToX(w.endIdx);
        const yEnd = priceToY(w.endPrice);
        const isBull = w.direction === 1;
        const waveColor = isBull ? '#38bdf8' : '#fb7185';

        // 绘制波段主驱动浪折线
        ctx.strokeStyle = waveColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(xStart, yStart);
        ctx.lineTo(xEnd, yEnd);
        ctx.stroke();

        // 起点与顶点圆形锚点
        if (xStart >= 0 && xStart <= chartWidth) {
          ctx.fillStyle = '#0f172a';
          ctx.beginPath();
          ctx.arc(xStart, yStart, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = waveColor;
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.fillStyle = waveColor;
          ctx.font = '9px JetBrains Mono, monospace';
          ctx.fillText(`起点`, xStart - 10, isBull ? yStart + 13 : yStart - 6);
        }

        if (xEnd >= 0 && xEnd <= chartWidth) {
          ctx.fillStyle = waveColor;
          ctx.beginPath();
          ctx.arc(xEnd, yEnd, 4, 0, Math.PI * 2);
          ctx.fill();

          // 顶点标注及波段高度 ATR
          const tag = `${isBull ? '高' : '低'} ${w.heightAtr.toFixed(1)}x ATR`;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
          const tm = ctx.measureText(tag);
          ctx.fillRect(xEnd - tm.width / 2 - 3, isBull ? yEnd - 16 : yEnd + 6, tm.width + 6, 12);
          ctx.fillStyle = '#f8fafc';
          ctx.font = '9px JetBrains Mono, monospace';
          ctx.fillText(tag, xEnd - tm.width / 2, isBull ? yEnd - 7 : yEnd + 15);
        }
      });
    }

    // 6. 移动平均线组 (EMA50 / EMA200 / EMA600)
    if (showEma) {
      const drawEmaLine = (arr: number[], color: string, widthPx: number, labelName?: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = widthPx;
        ctx.beginPath();
        let started = false;
        let lastVisibleX = 0;
        let lastVisibleY = 0;

        for (let i = startIndex; i < endIndex; i++) {
          if (arr[i] && arr[i] > 0) {
            const x = indexToX(i);
            const y = priceToY(arr[i]);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
            lastVisibleX = x;
            lastVisibleY = y;
          }
        }
        ctx.stroke();

        if (labelName && started && lastVisibleX > chartWidth - 80) {
          ctx.font = '9px JetBrains Mono, monospace';
          ctx.fillStyle = color;
          ctx.fillText(labelName, lastVisibleX - 42, lastVisibleY - 4);
        }
      };

      drawEmaLine(ema50, '#38bdf8', 1.2, 'EMA50');
      drawEmaLine(ema200, '#eab308', 1.8, 'EMA200'); // 多空分水岭加粗
      drawEmaLine(ema600, '#ec4899', 1.2, 'EMA600');
    }

    // 7. 【策略图层 4】：盈亏比结构与预期推演框 (仅对 AI 放行信号高亮盈亏通道，避免被 AI 拦截单误导)
    if (showRrBoxes) {
      // 7.1 历史已触发信号的实际盈亏通道
      const visibleSignals = signals.filter((s) => s.idx >= startIndex && s.idx < endIndex && s.mlApproved);
      visibleSignals.forEach((sig) => {
        const xStart = indexToX(sig.idx);
        const holdBars = Math.min(numBars - (sig.idx - startIndex), sig.holdingBars || 18);
        const xEnd = Math.min(chartWidth, xStart + holdBars * barWidth);
        const yEntry = priceToY(sig.entryPrice);
        const ySl = priceToY(sig.slPrice);
        const yTp = priceToY(sig.tpPrice);

        // 止盈收益框 (绿)
        ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
        ctx.fillRect(xStart, Math.min(yEntry, yTp), xEnd - xStart, Math.abs(yTp - yEntry));

        // 止损风险框 (红)
        ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
        ctx.fillRect(xStart, Math.min(yEntry, ySl), xEnd - xStart, Math.abs(ySl - yEntry));

        // 出场结果标签
        if (sig.exitReason) {
          const isTp = sig.exitReason === 'TP';
          const isTrail = sig.exitReason === 'TRAIL';
          const isPositive = isTp || (isTrail && (sig.pnlR ?? 0) > 0);
          ctx.fillStyle = isTp ? '#10b981' : isTrail ? '#22d3ee' : '#f43f5e';
          ctx.font = '9px JetBrains Mono, monospace';
          const outcomeText = isTp
            ? `+${(sig.pnlR ?? sig.rrr).toFixed(1)}R 止盈`
            : isTrail
              ? `${(sig.pnlR ?? 0) > 0 ? '+' : ''}${(sig.pnlR ?? 0).toFixed(1)}R ${(sig.pnlR ?? 0) > 0.2 ? '追踪' : '保本'}`
              : sig.exitReason === 'SL'
                ? `-1.0R 止损`
                : `超时出场`;
          ctx.fillText(outcomeText, xEnd - 42, yEntry + (isPositive ? -4 : 12));
        }
      });

      // 7.2 当前正在回撤时的实时盈亏比方案前瞻投影 (Live Projection)
      if (curWave && visibleCandles.length > 0) {
        const lastBar = visibleCandles[visibleCandles.length - 1];
        const lastX = indexToX(endIndex - 1);
        const projWidth = Math.min(chartWidth - lastX, barWidth * 10);

        if (projWidth > 12) {
          const waveRange = Math.abs(curWave.endPrice - curWave.startPrice);
          const estAtr = waveRange / Math.max(1, curWave.heightAtr);
          const entryP = lastBar.close;

          let slP = 0;
          let tpP = 0;
          if (curWave.direction === 1) {
            slP = curWave.endPrice - activeParams.slFibLevel * waveRange - activeParams.slAtrBuffer * estAtr;
            tpP = curWave.endPrice + activeParams.tpFibExt * waveRange;
          } else {
            slP = curWave.endPrice + activeParams.slFibLevel * waveRange + activeParams.slAtrBuffer * estAtr;
            tpP = curWave.endPrice - activeParams.tpFibExt * waveRange;
          }

          const riskDist = Math.abs(entryP - slP);
          const rewardDist = Math.abs(tpP - entryP);
          const liveRrr = riskDist > 0 ? rewardDist / riskDist : 0;

          const yEnt = priceToY(entryP);
          const ySl = priceToY(slP);
          const yTp = priceToY(tpP);

          // 止盈推演区
          ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
          ctx.fillRect(lastX, Math.min(yEnt, yTp), projWidth, Math.abs(yTp - yEnt));

          // 止损推演区
          ctx.fillStyle = 'rgba(239, 68, 68, 0.16)';
          ctx.fillRect(lastX, Math.min(yEnt, ySl), projWidth, Math.abs(ySl - yEnt));

          // 边框轮廓
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 2]);
          ctx.strokeRect(lastX, Math.min(yTp, ySl), projWidth, Math.abs(yTp - ySl));
          ctx.setLineDash([]);

          // 盈亏比数值标签
          ctx.fillStyle = '#fef08a';
          ctx.font = '9px JetBrains Mono, monospace';
          ctx.fillText(`推演 RRR ${liveRrr.toFixed(2)}:1`, lastX + 4, yEnt - 4);
        }
      }
    }

    // 8. 绘制蜡烛线与成交量柱
    for (let i = 0; i < numBars; i++) {
      const c = visibleCandles[i];
      const x = i * barWidth + barWidth / 2;
      const isUp = c.close >= c.open;
      const color = isUp ? '#10b981' : '#f43f5e';

      // 影线
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, priceToY(c.high));
      ctx.lineTo(x, priceToY(c.low));
      ctx.stroke();

      // 实体
      const openY = priceToY(c.open);
      const closeY = priceToY(c.close);
      const bodyTop = Math.min(openY, closeY);
      const bodyHeight = Math.max(1.5, Math.abs(closeY - openY));

      ctx.fillStyle = color;
      ctx.fillRect(x - candleWidth / 2, bodyTop, candleWidth, bodyHeight);

      // 成交量柱
      if (showVolume && maxVolume > 0) {
        const vHeight = (c.volume / maxVolume) * volumeChartHeight;
        const vTop = volumeChartTop + volumeChartHeight - vHeight;
        ctx.fillStyle = isUp ? 'rgba(16, 185, 129, 0.4)' : 'rgba(244, 63, 94, 0.4)';
        ctx.fillRect(x - candleWidth / 2, vTop, candleWidth, vHeight);
      }
    }

    // 9. 【策略图层 5】：K线反转探针识别标记 (Reversal Pinbar Markers)
    if (showPinbars) {
      for (let i = 0; i < numBars; i++) {
        const c = visibleCandles[i];
        const x = i * barWidth + barWidth / 2;
        const cLen = Math.max(c.high - c.low, 1e-12);
        const lowerWick = (Math.min(c.open, c.close) - c.low) / cLen;
        const upperWick = (c.high - Math.max(c.open, c.close)) / cLen;

        // 看涨长下影探针 (吸筹止跌)
        if (lowerWick >= 0.34) {
          const yLow = priceToY(c.low);
          ctx.fillStyle = '#10b981';
          ctx.beginPath();
          ctx.arc(x, yLow + 6, 2.5, 0, Math.PI * 2);
          ctx.fill();

          if (barWidth >= 10 && !isNarrow) {
            ctx.font = '8px JetBrains Mono, monospace';
            ctx.fillStyle = '#34d399';
            ctx.fillText(`▲`, x - 3, yLow + 14);
          }
        }
        // 看跌长上影探针 (抛压受阻)
        else if (upperWick >= 0.34) {
          const yHigh = priceToY(c.high);
          ctx.fillStyle = '#f43f5e';
          ctx.beginPath();
          ctx.arc(x, yHigh - 6, 2.5, 0, Math.PI * 2);
          ctx.fill();

          if (barWidth >= 10 && !isNarrow) {
            ctx.font = '8px JetBrains Mono, monospace';
            ctx.fillStyle = '#fb7185';
            ctx.fillText(`▼`, x - 3, yHigh - 8);
          }
        }
      }
    }

    // 10. 成交信号开仓箭头标记（实心高亮=AI放行，空心浅灰=AI已拦截候选）
    if (showSignals) {
      const visibleSignals = signals.filter((s) => s.idx >= startIndex && s.idx < endIndex);
      visibleSignals.forEach((sig) => {
        const x = indexToX(sig.idx);
        const isLong = sig.direction === 1;
        const baseColor = isLong ? '#10b981' : '#f43f5e';

        ctx.beginPath();
        if (isLong) {
          ctx.moveTo(x, priceToY(candles[sig.idx].low) + 16);
          ctx.lineTo(x - 6, priceToY(candles[sig.idx].low) + 26);
          ctx.lineTo(x + 6, priceToY(candles[sig.idx].low) + 26);
        } else {
          ctx.moveTo(x, priceToY(candles[sig.idx].high) - 16);
          ctx.lineTo(x - 6, priceToY(candles[sig.idx].high) - 26);
          ctx.lineTo(x + 6, priceToY(candles[sig.idx].high) - 26);
        }
        ctx.closePath();

        if (sig.mlApproved) {
          ctx.fillStyle = baseColor;
          ctx.fill();
        } else {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      });
    }

    // 11. 十字准星与价格吸附提示
    if (hoverIndex !== null && hoverIndex >= 0 && hoverIndex < n) {
      const relIdx = hoverIndex - startIndex;
      if (relIdx >= 0 && relIdx < numBars) {
        const hoverCandle = candles[hoverIndex];
        const hx = relIdx * barWidth + barWidth / 2;
        const hy = priceToY(hoverCandle.close);

        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, 0);
        ctx.lineTo(hx, height - bottomMargin);
        ctx.moveTo(0, hy);
        ctx.lineTo(chartWidth, hy);
        ctx.stroke();
        ctx.setLineDash([]);

        const boxWidth = isNarrow ? 50 : 64;
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(chartWidth + 2, hy - 9, boxWidth, 18);
        ctx.strokeStyle = '#475569';
        ctx.strokeRect(chartWidth + 2, hy - 9, boxWidth, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.font = isNarrow ? '9px JetBrains Mono, monospace' : '10px JetBrains Mono, monospace';
        ctx.fillText(formatSymbolPrice(hoverCandle.close, isNarrow), chartWidth + 4, hy + 3);
      }
    }
  }, [
    visibleCandles,
    candles,
    signals,
    activeWaves,
    ema50,
    ema200,
    ema600,
    startIndex,
    endIndex,
    showEma,
    showTrendRibbon,
    showFib,
    showZigZag,
    showPinbars,
    showRrBoxes,
    showSignals,
    showVolume,
    hoverIndex,
    viewCount,
    chartMode,
    containerVersion,
    activeParams,
  ]);

  const canvasHeightClass =
    chartMode === 'expanded'
      ? 'h-[400px] sm:h-[500px] lg:h-[580px]'
      : 'h-[250px] sm:h-[330px] lg:h-[390px]';

  const activeHoverCandle = hoverIndex !== null ? candles[hoverIndex] : null;
  const activeHoverSignal = hoverIndex !== null ? signals.find((s) => s.idx === hoverIndex) : null;
  const activeHoverFeature = hoverIndex !== null && features ? features[hoverIndex] : null;
  const latestBar = candles.length > 0 ? candles[candles.length - 1] : null;

  return (
    <div className="flex flex-col bg-slate-950 text-slate-100 rounded-xl border border-slate-800 overflow-hidden shrink-0">
      {/* 顶部行情工具条（多策略图层一键切换） */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 bg-slate-900 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex flex-wrap items-center gap-2 font-mono">
            <span className="font-bold text-amber-400">
              {getAssetUnit(symbol)}/USDT{' '}
              {config?.timeframeMode === '15m'
                ? '15M'
                : config?.timeframeMode === 'auto_mtf'
                  ? '15M+5M'
                  : '5M'}
            </span>
            {activeHoverCandle ? (
              <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-slate-300 text-[11px] sm:text-xs">
                <span>
                  开: <strong className="text-white">{formatSymbolPrice(activeHoverCandle.open)}</strong>
                </span>
                <span className="hidden sm:inline">
                  高: <strong className="text-white">{formatSymbolPrice(activeHoverCandle.high)}</strong>
                </span>
                <span className="hidden sm:inline">
                  低: <strong className="text-white">{formatSymbolPrice(activeHoverCandle.low)}</strong>
                </span>
                <span>
                  收:{' '}
                  <strong
                    className={
                      activeHoverCandle.close >= activeHoverCandle.open
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }
                  >
                    {formatSymbolPrice(activeHoverCandle.close)}
                  </strong>
                </span>
                <span className="hidden lg:inline text-slate-400">
                  量: {Math.round(activeHoverCandle.volume).toLocaleString()}
                </span>
              </div>
            ) : latestBar ? (
              <span className="text-slate-300 text-[11px] sm:text-xs">
                现价{' '}
                <strong
                  className={
                    latestBar.close >= latestBar.open ? 'text-emerald-400' : 'text-rose-400'
                  }
                >
                  {formatSymbolPrice(latestBar.close)}
                </strong>
                <span className="hidden sm:inline text-slate-500 ml-2">左右滑动查看明细</span>
              </span>
            ) : (
              <span className="text-slate-400">5分钟 K线</span>
            )}
          </div>
        </div>

        {/* 策略底层思路可视化图层控制按钮群 */}
        <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
          {chartMode !== 'collapsed' && (
            <>
              {/* 1. 斐波那契伏击区 */}
              <button
                type="button"
                onClick={() => setShowFib(!showFib)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showFib
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 font-semibold'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
                title="斐波那契回撤线与黄金口袋伏击区"
              >
                斐波伏击
              </button>

              {/* 2. 因果波段向量 */}
              <button
                type="button"
                onClick={() => setShowZigZag(!showZigZag)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showZigZag
                    ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 font-semibold'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
                title="因果 ATR-ZigZag 驱动浪折线与高低点拐点锚定"
              >
                波段轨迹
              </button>

              {/* 3. EMA 顺势能量带 */}
              <button
                type="button"
                onClick={() => setShowTrendRibbon(!showTrendRibbon)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showTrendRibbon
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40 font-semibold'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
                title="EMA50 与 EMA200 顺势能量带及多空生命线"
              >
                趋势能量带
              </button>

              {/* 4. 探针形态标记 */}
              <button
                type="button"
                onClick={() => setShowPinbars(!showPinbars)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showPinbars
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-semibold'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
                title="K线长影线探针 (Pinbar) 与反转信号标记"
              >
                探针形态
              </button>

              {/* 5. 盈亏比方案推演框 */}
              <button
                type="button"
                onClick={() => setShowRrBoxes(!showRrBoxes)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showRrBoxes
                    ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40 font-semibold'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
                title="止损/止盈盈亏比结构框与实时开仓推演方案"
              >
                盈亏比框
              </button>

              <button
                type="button"
                onClick={() => setShowSignals(!showSignals)}
                className={`px-2 py-1 rounded text-[11px] transition-colors hidden sm:inline-block cursor-pointer ${
                  showSignals
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                信号
              </button>

              <button
                type="button"
                onClick={() => setShowVolume(!showVolume)}
                className={`px-2 py-1 rounded text-[11px] transition-colors hidden md:inline-block cursor-pointer ${
                  showVolume ? 'bg-slate-800 text-slate-200' : 'text-slate-500 hover:bg-slate-800'
                }`}
              >
                量
              </button>

              {/* 底层思路图解展开开关 */}
              <button
                type="button"
                onClick={() => setShowBlueprint(!showBlueprint)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showBlueprint
                    ? 'bg-amber-400 text-slate-950 font-bold shadow-sm'
                    : 'bg-amber-500/10 text-amber-300 border border-amber-500/30 hover:bg-amber-500/20'
                }`}
                title="点击展开/收起 5 大策略底层思路图解说明"
              >
                <Sparkles className="w-3 h-3" />
                <span>底层思路图解</span>
              </button>

              <div className="h-3.5 w-px bg-slate-800 mx-0.5 hidden sm:block" />

              <button
                type="button"
                onClick={() => handleZoom(-20)}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
                title="放大视图"
                aria-label="放大视图"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleZoom(20)}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
                title="缩小视图"
                aria-label="缩小视图"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
                title="重置缩放"
                aria-label="重置缩放"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {chartMode !== 'collapsed' && (
            <button
              type="button"
              onClick={() => setChartMode((m) => (m === 'expanded' ? 'compact' : 'expanded'))}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
              title={chartMode === 'expanded' ? '切换紧凑高度' : '放大图表高度'}
            >
              {chartMode === 'expanded' ? (
                <>
                  <Minimize2 className="w-3 h-3" />
                  <span>紧凑</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-3 h-3" />
                  <span>大图</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setChartMode((m) => (m === 'collapsed' ? 'compact' : 'collapsed'))}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
            aria-expanded={chartMode !== 'collapsed'}
          >
            {chartMode === 'collapsed' ? (
              <>
                <ChevronDown className="w-3 h-3" />
                <span>展开K线</span>
              </>
            ) : (
              <>
                <ChevronUp className="w-3 h-3" />
                <span>收起</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 策略底层思路图解说明卡片（可收起展开，点击对应模块可联动高亮图层） */}
      {showBlueprint && chartMode !== 'collapsed' && (
        <div className="px-3 sm:px-4 py-3 bg-slate-900/95 border-b border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs font-mono">
          {/* 思路 1 */}
          <div
            onClick={() => setShowZigZag(!showZigZag)}
            className={`p-2.5 rounded-lg border transition-all cursor-pointer ${
              showZigZag
                ? 'bg-indigo-500/10 border-indigo-500/40 text-slate-200'
                : 'bg-slate-950 border-slate-800 text-slate-500'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="font-bold text-indigo-400 flex items-center gap-1">
                <Compass className="w-3.5 h-3.5" />
                <span>1. 波段锚定</span>
              </span>
              <span className="text-[10px] text-slate-400">{showZigZag ? '图层已开' : '已隐藏'}</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-snug">
              因果 ATR 动态寻峰，前高/前低锁定主驱动浪向量，无未来函数。
            </p>
          </div>

          {/* 思路 2 */}
          <div
            onClick={() => setShowFib(!showFib)}
            className={`p-2.5 rounded-lg border transition-all cursor-pointer ${
              showFib
                ? 'bg-amber-500/10 border-amber-500/40 text-slate-200'
                : 'bg-slate-950 border-slate-800 text-slate-500'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="font-bold text-amber-400 flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5" />
                <span>2. 黄金口袋伏击</span>
              </span>
              <span className="text-[10px] text-slate-400">{showFib ? '图层已开' : '已隐藏'}</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-snug">
              严禁追高，仅在 0.500~0.618 黄金分割区间伏击机构回踩。
            </p>
          </div>

          {/* 思路 3 */}
          <div
            onClick={() => setShowTrendRibbon(!showTrendRibbon)}
            className={`p-2.5 rounded-lg border transition-all cursor-pointer ${
              showTrendRibbon
                ? 'bg-sky-500/10 border-sky-500/40 text-slate-200'
                : 'bg-slate-950 border-slate-800 text-slate-500'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="font-bold text-sky-400 flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5" />
                <span>3. EMA200 顺势大局</span>
              </span>
              <span className="text-[10px] text-slate-400">
                {showTrendRibbon ? '图层已开' : '已隐藏'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-snug">
              EMA200 之上只做多、之下只做空，顺势能量带消除逆势接刀。
            </p>
          </div>

          {/* 思路 4 */}
          <div
            onClick={() => setShowPinbars(!showPinbars)}
            className={`p-2.5 rounded-lg border transition-all cursor-pointer ${
              showPinbars
                ? 'bg-emerald-500/10 border-emerald-500/40 text-slate-200'
                : 'bg-slate-950 border-slate-800 text-slate-500'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="font-bold text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>4. 探针形态确认</span>
              </span>
              <span className="text-[10px] text-slate-400">{showPinbars ? '图层已开' : '已隐藏'}</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-snug">
              影线 &gt; 34% 探针或强吞没，确认大单吸收与假突破防守。
            </p>
          </div>

          {/* 思路 5 */}
          <div
            onClick={() => setShowRrBoxes(!showRrBoxes)}
            className={`p-2.5 rounded-lg border transition-all cursor-pointer ${
              showRrBoxes
                ? 'bg-purple-500/10 border-purple-500/40 text-slate-200'
                : 'bg-slate-950 border-slate-800 text-slate-500'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="font-bold text-purple-400 flex items-center gap-1">
                <Target className="w-3.5 h-3.5" />
                <span>5. 以损定仓与防扫损</span>
              </span>
              <span className="text-[10px] text-slate-400">{showRrBoxes ? '图层已开' : '已隐藏'}</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-snug">
              {activeParams.slFibLevel.toFixed(2)} 结构止损 + {activeParams.slAtrBuffer.toFixed(2)} ATR 防扫损缓冲，RRR &ge; {activeParams.minRrr}。
            </p>
          </div>
        </div>
      )}

      {/* 核心画布区 */}
      {chartMode !== 'collapsed' && (
        <>
          <div
            ref={containerRef}
            className={`relative w-full ${canvasHeightClass} cursor-crosshair select-none transition-all duration-200`}
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          >
            <canvas ref={canvasRef} className="w-full h-full block" />

            {/* 鼠标悬停时的信号 / 特征详情卡片 */}
            {(activeHoverSignal || activeHoverFeature) && (
              <div className="absolute top-3 left-3 p-3 bg-slate-900/95 border border-slate-700 rounded-lg shadow-xl text-xs backdrop-blur pointer-events-none z-10 font-mono space-y-1.5">
                {activeHoverSignal && (
                  <>
                    <div className="flex items-center gap-2 pb-1.5 border-b border-slate-800">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          activeHoverSignal.direction === 1
                            ? 'bg-emerald-500/20 text-emerald-400'
                            : 'bg-rose-500/20 text-rose-400'
                        }`}
                      >
                        {activeHoverSignal.direction === 1 ? '做多 (LONG)' : '做空 (SHORT)'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-cyan-300 border border-slate-700">
                        {getEngineShortLabel(activeHoverSignal.strategyEngine)}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          activeHoverSignal.mlApproved
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {activeHoverSignal.mlApproved ? 'AI 放行' : 'AI 拦截'}
                      </span>
                      <span className="text-slate-400">
                        回撤: {activeHoverSignal.fibRatio}
                      </span>
                      <span className="text-amber-400 font-semibold">
                        RRR {activeHoverSignal.rrr.toFixed(2)}:1
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-slate-300 text-[11px]">
                      <div>
                        入场价: <strong className="text-white">{formatSymbolPrice(activeHoverSignal.entryPrice)}</strong>
                      </div>
                      <div>
                        AI 胜率: <strong className="text-emerald-400">{(activeHoverSignal.mlProbability * 100).toFixed(1)}%</strong>
                      </div>
                      <div>
                        结构止损: <strong className="text-rose-400">{formatSymbolPrice(activeHoverSignal.slPrice)}</strong>
                      </div>
                      <div>
                        结构止盈: <strong className="text-emerald-400">{formatSymbolPrice(activeHoverSignal.tpPrice)}</strong>
                      </div>
                      <div>
                        出场结果:{' '}
                        <strong
                          className={
                            activeHoverSignal.exitReason === 'TP'
                              ? 'text-emerald-400'
                              : activeHoverSignal.exitReason === 'TRAIL'
                                ? 'text-cyan-400'
                                : activeHoverSignal.exitReason === 'SL'
                                  ? 'text-rose-400'
                                  : 'text-slate-400'
                          }
                        >
                          {activeHoverSignal.exitReason === 'TRAIL'
                            ? '追踪锁盈 (TRAIL)'
                            : activeHoverSignal.exitReason || '持仓中'}
                        </strong>
                      </div>
                    </div>
                  </>
                )}

                {activeHoverFeature && !activeHoverSignal && (
                  <div className="space-y-1 text-[11px] text-slate-300">
                    <div className="flex items-center gap-2 text-amber-300 font-semibold pb-1 border-b border-slate-800">
                      <span>K 线策略特征诊断</span>
                      <span className="text-[10px] text-slate-400">
                        {activeHoverFeature.regime || 'BALANCED'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                      <div>
                        回撤 Fib: <strong>{activeHoverFeature.fibRatio.toFixed(3)}</strong>
                      </div>
                      <div>
                        波段 ATR: <strong>{activeHoverFeature.waveHeightAtr.toFixed(1)}x</strong>
                      </div>
                      <div>
                        EMA200 偏离:{' '}
                        <strong className={activeHoverFeature.ema200Dist > 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          {activeHoverFeature.ema200Dist >= 0 ? '+' : ''}
                          {activeHoverFeature.ema200Dist.toFixed(2)} ATR
                        </strong>
                      </div>
                      <div>
                        下影线占比:{' '}
                        <strong className={activeHoverFeature.lowerWick > 0.34 ? 'text-emerald-400' : 'text-slate-300'}>
                          {(activeHoverFeature.lowerWick * 100).toFixed(1)}%
                        </strong>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 底部指标图例与策略底层思路说明 */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 bg-slate-900/80 border-t border-slate-800 text-[11px] text-slate-400 font-mono">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-sky-400 inline-block" />
                <span>EMA50 均线</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-amber-400 inline-block" />
                <span>EMA200 多空分水岭</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-2 rounded bg-amber-500/25 border border-amber-500/40 inline-block" />
                <span>黄金口袋 (0.500~0.618)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-2 rounded bg-sky-500/20 inline-block" />
                <span>顺势能量带</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" />
                <span>探针 Pinbar 识别</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-2 rounded bg-purple-500/20 border border-purple-500/40 inline-block" />
                <span>盈亏比推演框</span>
              </div>
            </div>

            <div className="hidden sm:block text-slate-500">
              当前视窗 {visibleCandles.length} 根 ({startIndex}~{endIndex} / {candles.length})
            </div>
          </div>
        </>
      )}
    </div>
  );
};
