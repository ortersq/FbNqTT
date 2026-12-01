import React, { useRef, useEffect, useState, useMemo } from 'react';
import { Candle, Signal, ZigZagWave } from '../types/trading';
import { computeFibLevels } from '../engine/fibonacciEngine';
import { formatSymbolPrice, getAssetUnit } from '../engine/symbolUtils';
import { ZoomIn, ZoomOut, RotateCcw, Maximize2, Minimize2, ChevronUp, ChevronDown } from 'lucide-react';

interface CandleChartProps {
  symbol?: string;
  candles: Candle[];
  signals: Signal[];
  activeWaves: (ZigZagWave | null)[];
  ema50: number[];
  ema200: number[];
  ema600: number[];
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
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // 视口管理（移动端默认展示更清晰的 60 根 K 线，桌面端 120 根）
  const [viewCount, setViewCount] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 60 : 120
  );
  const [offsetRight, setOffsetRight] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStartX, setDragStartX] = useState<number>(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [chartMode, setChartMode] = useState<'compact' | 'expanded' | 'collapsed'>('compact');
  const [containerVersion, setContainerVersion] = useState<number>(0);

  // 指标图层显隐控制
  const [showEma, setShowEma] = useState<boolean>(true);
  const [showFib, setShowFib] = useState<boolean>(true);
  const [showZigZag, setShowZigZag] = useState<boolean>(true);
  const [showSignals, setShowSignals] = useState<boolean>(true);
  const [showVolume, setShowVolume] = useState<boolean>(true);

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
  const visibleCandles = useMemo(() => candles.slice(startIndex, endIndex), [candles, startIndex, endIndex]);

  const handleZoom = (delta: number) => {
    setViewCount(prev => Math.max(35, Math.min(400, prev + delta)));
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
        setOffsetRight(prev => Math.max(0, Math.min(n - viewCount, prev + barsShift)));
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
    const rightMargin = isNarrow ? 54 : 70;
    const topMargin = isNarrow ? 16 : 22;
    const bottomMargin = 22;
    const chartWidth = width - rightMargin;
    const mainChartHeight = showVolume
      ? (height - topMargin - bottomMargin) * 0.74
      : height - topMargin - bottomMargin;
    const volumeChartTop = mainChartHeight + topMargin + 8;
    const volumeChartHeight = Math.max(12, height - volumeChartTop - bottomMargin);

    // 背景色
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

    const priceRange = maxPrice - minPrice || 1;
    minPrice -= priceRange * 0.05;
    maxPrice += priceRange * 0.05;
    const paddedRange = maxPrice - minPrice;

    const priceToY = (price: number) => {
      return topMargin + (1 - (price - minPrice) / paddedRange) * mainChartHeight;
    };

    const numBars = visibleCandles.length;
    const barWidth = chartWidth / numBars;
    const candleWidth = Math.max(1.5, barWidth * 0.72);

    // 水平价格参考线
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

      ctx.fillText(formatSymbolPrice(p, isNarrow), chartWidth + (isNarrow ? 4 : 6), y + 3);
    }

    // 垂直时间刻度线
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

    // 绘制斐波那契黄金分割网格
    if (showFib && endIndex > 0) {
      const lastVisibleIdx = endIndex - 1;
      const curWave = activeWaves[lastVisibleIdx];

      if (curWave) {
        const fibs = computeFibLevels(curWave.startPrice, curWave.endPrice, curWave.direction);
        const fibLines = [
          { name: '0.0 (波段极点)', price: fibs.level0, color: '#94a3b8' },
          { name: '0.382 (弱回踩位)', price: fibs.level382, color: '#38bdf8' },
          { name: '0.500 (中次回踩)', price: fibs.level500, color: '#fbbf24' },
          { name: '0.618 (黄金分割)', price: fibs.level618, color: '#f59e0b' },
          { name: '0.786 (深次回撤)', price: fibs.level786, color: '#fb7185' },
          { name: '0.886 (风控止损位)', price: fibs.level886, color: '#ef4444' },
          { name: '1.0 (波段起点)', price: fibs.level1000, color: '#a855f7' },
        ];

        // 黄金口袋区间着色 (0.500 ~ 0.618)
        const y500 = priceToY(fibs.level500);
        const y618 = priceToY(fibs.level618);
        ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
        ctx.fillRect(0, Math.min(y500, y618), chartWidth, Math.abs(y618 - y500));

        fibLines.forEach(line => {
          if (line.price >= minPrice && line.price <= maxPrice) {
            const y = priceToY(line.price);
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = line.color;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(chartWidth, y);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.font = isNarrow ? '9px JetBrains Mono, monospace' : '10px JetBrains Mono, monospace';
            const labelTxt = isNarrow
              ? `${line.name.split(' ')[0]} ${formatSymbolPrice(line.price, true)}`
              : `Fib ${line.name} ${formatSymbolPrice(line.price)}`;
            const textMetrics = ctx.measureText(labelTxt);
            ctx.fillStyle = 'rgba(9, 13, 22, 0.78)';
            ctx.fillRect(4, y - 12, textMetrics.width + 6, 12);
            ctx.fillStyle = line.color;
            ctx.fillText(labelTxt, 6, y - 3);
          }
        });
      }
    }

    // 绘制因果波段折线 (ZigZag)
    if (showZigZag) {
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;

      for (let i = startIndex; i < endIndex; i++) {
        const wave = activeWaves[i];
        if (wave) {
          const x = (i - startIndex) * barWidth + barWidth / 2;
          const y = priceToY(candles[i].close);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
      }
      ctx.stroke();
    }

    // 绘制移动平均线组
    if (showEma) {
      const drawEmaLine = (arr: number[], color: string, widthPx: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = widthPx;
        ctx.beginPath();
        let started = false;
        for (let i = startIndex; i < endIndex; i++) {
          if (arr[i] && arr[i] > 0) {
            const x = (i - startIndex) * barWidth + barWidth / 2;
            const y = priceToY(arr[i]);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        ctx.stroke();
      };

      drawEmaLine(ema50, '#38bdf8', 1.2); // 天蓝 EMA50
      drawEmaLine(ema200, '#eab308', 1.5); // 琥珀 EMA200
      drawEmaLine(ema600, '#ec4899', 1.8); // 粉红 EMA600
    }

    // 绘制蜡烛线与成交量柱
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

    // 绘制交易信号、止盈止损通道
    if (showSignals) {
      const visibleSignals = signals.filter(s => s.idx >= startIndex && s.idx < endIndex);

      visibleSignals.forEach(sig => {
        const x = (sig.idx - startIndex) * barWidth + barWidth / 2;
        const isLong = sig.direction === 1;

        // 开仓箭头标记
        ctx.fillStyle = isLong ? '#10b981' : '#f43f5e';
        ctx.beginPath();
        if (isLong) {
          ctx.moveTo(x, priceToY(candles[sig.idx].low) + 18);
          ctx.lineTo(x - 6, priceToY(candles[sig.idx].low) + 28);
          ctx.lineTo(x + 6, priceToY(candles[sig.idx].low) + 28);
        } else {
          ctx.moveTo(x, priceToY(candles[sig.idx].high) - 18);
          ctx.lineTo(x - 6, priceToY(candles[sig.idx].high) - 28);
          ctx.lineTo(x + 6, priceToY(candles[sig.idx].high) - 28);
        }
        ctx.closePath();
        ctx.fill();

        // 止损与止盈虚线段
        const forwardBars = Math.min(numBars - (sig.idx - startIndex), sig.holdingBars || 20);
        const xEnd = x + forwardBars * barWidth;

        // 止损红虚线
        const slY = priceToY(sig.slPrice);
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#ef4444';
        ctx.beginPath();
        ctx.moveTo(x, slY);
        ctx.lineTo(xEnd, slY);
        ctx.stroke();

        // 止盈绿实线
        const tpY = priceToY(sig.tpPrice);
        ctx.strokeStyle = '#10b981';
        ctx.beginPath();
        ctx.moveTo(x, tpY);
        ctx.lineTo(xEnd, tpY);
        ctx.stroke();
        ctx.setLineDash([]);
      });
    }

    // 十字准星与价格吸附提示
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

        const boxWidth = isNarrow ? 50 : 62;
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
    showFib,
    showZigZag,
    showSignals,
    showVolume,
    hoverIndex,
    viewCount,
    chartMode,
    containerVersion,
  ]);

  const canvasHeightClass =
    chartMode === 'expanded'
      ? 'h-[380px] sm:h-[480px] lg:h-[560px]'
      : 'h-[230px] sm:h-[310px] lg:h-[370px]';

  const activeHoverCandle = hoverIndex !== null ? candles[hoverIndex] : null;
  const activeHoverSignal = hoverIndex !== null ? signals.find(s => s.idx === hoverIndex) : null;
  const latestBar = candles.length > 0 ? candles[candles.length - 1] : null;

  return (
    <div className="flex flex-col bg-slate-950 text-slate-100 rounded-xl border border-slate-800 overflow-hidden shrink-0">
      {/* 顶部行情工具条（适配移动端自动换行与紧凑缩放） */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 bg-slate-900 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex flex-wrap items-center gap-2 font-mono">
            <span className="font-bold text-amber-400">{getAssetUnit(symbol)}/USDT 5M</span>
            {activeHoverCandle ? (
              <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-slate-300 text-[11px] sm:text-xs">
                <span>开: <strong className="text-white">{formatSymbolPrice(activeHoverCandle.open)}</strong></span>
                <span className="hidden sm:inline">高: <strong className="text-white">{formatSymbolPrice(activeHoverCandle.high)}</strong></span>
                <span className="hidden sm:inline">低: <strong className="text-white">{formatSymbolPrice(activeHoverCandle.low)}</strong></span>
                <span>收: <strong className={activeHoverCandle.close >= activeHoverCandle.open ? 'text-emerald-400' : 'text-rose-400'}>{formatSymbolPrice(activeHoverCandle.close)}</strong></span>
                <span className="hidden lg:inline text-slate-400">量: {Math.round(activeHoverCandle.volume).toLocaleString()}</span>
              </div>
            ) : latestBar ? (
              <span className="text-slate-300 text-[11px] sm:text-xs">
                现价 <strong className={latestBar.close >= latestBar.open ? 'text-emerald-400' : 'text-rose-400'}>{formatSymbolPrice(latestBar.close)}</strong>
                <span className="hidden sm:inline text-slate-500 ml-2">左右滑动查看明细</span>
              </span>
            ) : (
              <span className="text-slate-400">5分钟 K线</span>
            )}
          </div>
        </div>

        {/* 图层、缩放与高度模式切换 */}
        <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
          {chartMode !== 'collapsed' && (
            <>
              <button
                onClick={() => setShowFib(!showFib)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showFib ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                斐波
              </button>
              <button
                onClick={() => setShowZigZag(!showZigZag)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showZigZag ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30' : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                波段
              </button>
              <button
                onClick={() => setShowEma(!showEma)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showEma ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30' : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                均线
              </button>
              <button
                onClick={() => setShowSignals(!showSignals)}
                className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  showSignals ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                信号
              </button>
              <button
                onClick={() => setShowVolume(!showVolume)}
                className={`px-2 py-1 rounded text-[11px] transition-colors hidden sm:inline-block cursor-pointer ${
                  showVolume ? 'bg-slate-800 text-slate-200' : 'text-slate-500 hover:bg-slate-800'
                }`}
              >
                量
              </button>

              <div className="h-3.5 w-px bg-slate-800 mx-0.5 hidden sm:block" />

              <button
                onClick={() => handleZoom(-20)}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
                title="放大视图"
                aria-label="放大视图"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => handleZoom(20)}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
                title="缩小视图"
                aria-label="缩小视图"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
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
              onClick={() =>
                setChartMode((m) => (m === 'expanded' ? 'compact' : 'expanded'))
              }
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
            onClick={() =>
              setChartMode((m) => (m === 'collapsed' ? 'compact' : 'collapsed'))
            }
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

      {/* 核心画布区（收起时不占高度） */}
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

            {/* 鼠标悬停时的信号详情卡片 */}
            {activeHoverSignal && (
              <div className="absolute top-3 left-3 p-2.5 bg-slate-900/95 border border-slate-700 rounded-lg shadow-xl text-xs backdrop-blur pointer-events-none z-10 font-mono">
                <div className="flex items-center gap-2 mb-1.5">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${activeHoverSignal.direction === 1 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}`}>
                    {activeHoverSignal.direction === 1 ? '做多 (LONG)' : '做空 (SHORT)'}
                  </span>
                  <span className="text-slate-400">回撤深度: {activeHoverSignal.fibRatio}</span>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-slate-300">
                  <div>入场价: <strong className="text-white">{formatSymbolPrice(activeHoverSignal.entryPrice)}</strong></div>
                  <div>盈亏比: <strong className="text-amber-400">{activeHoverSignal.rrr.toFixed(2)}</strong></div>
                  <div>结构止损位: <strong className="text-rose-400">{formatSymbolPrice(activeHoverSignal.slPrice)}</strong></div>
                  <div>结构止盈位: <strong className="text-emerald-400">{formatSymbolPrice(activeHoverSignal.tpPrice)}</strong></div>
                  <div>AI 预测胜率: <strong className={activeHoverSignal.mlProbability >= activeHoverSignal.threshold ? 'text-emerald-400' : 'text-slate-400'}>{(activeHoverSignal.mlProbability * 100).toFixed(1)}%</strong></div>
                  <div>执行结果: <strong className={activeHoverSignal.exitReason === 'TP' ? 'text-emerald-400' : activeHoverSignal.exitReason === 'SL' ? 'text-rose-400' : 'text-slate-400'}>{activeHoverSignal.exitReason || '持仓中'}</strong></div>
                </div>
              </div>
            )}
          </div>

          {/* 底部指标图例说明 */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-1.5 bg-slate-900/80 border-t border-slate-800 text-[11px] text-slate-400 font-mono">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-sky-400 inline-block" />
                <span>EMA50</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-amber-400 inline-block" />
                <span>EMA200</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-pink-500 inline-block" />
                <span>EMA600</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-500/40 inline-block" />
                <span>黄金口袋 (0.5-0.618)</span>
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
