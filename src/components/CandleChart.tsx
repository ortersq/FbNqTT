import React, { useRef, useEffect, useState, useMemo } from 'react';
import { Candle, Signal, ZigZagWave } from '../types/trading';
import { computeFibLevels } from '../engine/fibonacciEngine';
import { ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';

interface CandleChartProps {
  candles: Candle[];
  signals: Signal[];
  activeWaves: (ZigZagWave | null)[];
  ema50: number[];
  ema200: number[];
  ema600: number[];
  onSelectSignal?: (signal: Signal) => void;
}

export const CandleChart: React.FC<CandleChartProps> = ({
  candles,
  signals,
  activeWaves,
  ema50,
  ema200,
  ema600,
  onSelectSignal,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // 视口管理
  const [viewCount, setViewCount] = useState<number>(120);
  const [offsetRight, setOffsetRight] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStartX, setDragStartX] = useState<number>(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  // 指标图层显隐控制
  const [showEma, setShowEma] = useState<boolean>(true);
  const [showFib, setShowFib] = useState<boolean>(true);
  const [showZigZag, setShowZigZag] = useState<boolean>(true);
  const [showSignals, setShowSignals] = useState<boolean>(true);
  const [showVolume, setShowVolume] = useState<boolean>(true);

  const n = candles.length;
  const startIndex = Math.max(0, n - viewCount - offsetRight);
  const endIndex = Math.min(n, n - offsetRight);
  const visibleCandles = useMemo(() => candles.slice(startIndex, endIndex), [candles, startIndex, endIndex]);

  const handleZoom = (delta: number) => {
    setViewCount(prev => Math.max(35, Math.min(400, prev + delta)));
  };

  const handleReset = () => {
    setViewCount(120);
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
    const chartWidth = rect.width - 65;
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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || visibleCandles.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    const rightMargin = 70;
    const topMargin = 25;
    const bottomMargin = 25;
    const chartWidth = width - rightMargin;
    const mainChartHeight = showVolume ? height * 0.72 : height - topMargin - bottomMargin;
    const volumeChartTop = mainChartHeight + topMargin + 10;
    const volumeChartHeight = height - volumeChartTop - bottomMargin;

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
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.textAlign = 'left';

    const gridSteps = 6;
    for (let i = 0; i <= gridSteps; i++) {
      const p = minPrice + (paddedRange * i) / gridSteps;
      const y = priceToY(p);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(chartWidth, y);
      ctx.stroke();

      ctx.fillText(`$${p.toFixed(2)}`, chartWidth + 6, y + 3);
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
      ctx.fillText(timeStr, x - 15, height - 8);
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

            ctx.fillStyle = line.color;
            ctx.font = '10px JetBrains Mono, monospace';
            ctx.fillText(`Fib ${line.name} $${line.price.toFixed(2)}`, 8, y - 3);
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

        ctx.fillStyle = '#0f172a';
        ctx.fillRect(chartWidth + 2, hy - 9, 62, 18);
        ctx.strokeStyle = '#475569';
        ctx.strokeRect(chartWidth + 2, hy - 9, 62, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '10px JetBrains Mono, monospace';
        ctx.fillText(`$${hoverCandle.close.toFixed(2)}`, chartWidth + 6, hy + 4);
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
  ]);

  const activeHoverCandle = hoverIndex !== null && hoverIndex >= 0 && hoverIndex < n ? candles[hoverIndex] : null;
  const activeHoverSignal = hoverIndex !== null ? signals.find(s => s.idx === hoverIndex) : null;

  return (
    <div className="flex flex-col h-full bg-slate-950 text-slate-100 rounded-lg border border-slate-800 overflow-hidden">
      {/* 顶部行情工具条 */}
      <div className="flex items-center justify-between px-4 py-2 bg-slate-900 border-b border-slate-800 text-xs">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 font-mono">
            <span className="font-bold text-amber-400">XAU/USDT 5M</span>
            {activeHoverCandle ? (
              <div className="flex items-center gap-3 text-slate-300">
                <span>开: <strong className="text-white">${activeHoverCandle.open.toFixed(2)}</strong></span>
                <span>高: <strong className="text-white">${activeHoverCandle.high.toFixed(2)}</strong></span>
                <span>低: <strong className="text-white">${activeHoverCandle.low.toFixed(2)}</strong></span>
                <span>收: <strong className={activeHoverCandle.close >= activeHoverCandle.open ? 'text-emerald-400' : 'text-rose-400'}>${activeHoverCandle.close.toFixed(2)}</strong></span>
                <span className="hidden lg:inline text-slate-400">量: {Math.round(activeHoverCandle.volume).toLocaleString()}</span>
                <span className="hidden xl:inline text-slate-400">{new Date(activeHoverCandle.timestamp).toLocaleString()}</span>
              </div>
            ) : (
              <span className="text-slate-400">滑动或拖动图表查看 5分钟 K线明细</span>
            )}
          </div>
        </div>

        {/* 图层与缩放控制 */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowFib(!showFib)}
            className={`px-2 py-1 rounded text-xs transition-colors ${
              showFib ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'text-slate-400 hover:bg-slate-800'
            }`}
          >
            斐波网格
          </button>
          <button
            onClick={() => setShowZigZag(!showZigZag)}
            className={`px-2 py-1 rounded text-xs transition-colors ${
              showZigZag ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30' : 'text-slate-400 hover:bg-slate-800'
            }`}
          >
            波段折线
          </button>
          <button
            onClick={() => setShowEma(!showEma)}
            className={`px-2 py-1 rounded text-xs transition-colors ${
              showEma ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30' : 'text-slate-400 hover:bg-slate-800'
            }`}
          >
            趋势均线
          </button>
          <button
            onClick={() => setShowSignals(!showSignals)}
            className={`px-2 py-1 rounded text-xs transition-colors ${
              showSignals ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'text-slate-400 hover:bg-slate-800'
            }`}
          >
            开平信号
          </button>
          <button
            onClick={() => setShowVolume(!showVolume)}
            className={`px-2 py-1 rounded text-xs transition-colors ${
              showVolume ? 'bg-slate-800 text-slate-200' : 'text-slate-500 hover:bg-slate-800'
            }`}
          >
            成交量
          </button>

          <div className="h-4 w-px bg-slate-800 mx-1" />

          <button
            onClick={() => handleZoom(-20)}
            className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded"
            title="放大视图"
            aria-label="放大视图"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => handleZoom(20)}
            className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded"
            title="缩小视图"
            aria-label="缩小视图"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleReset}
            className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded"
            title="重置缩放"
            aria-label="重置缩放"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 核心画布区 */}
      <div
        ref={containerRef}
        className="flex-1 relative cursor-crosshair select-none"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />

        {/* 鼠标悬停时的信号详情卡片 */}
        {activeHoverSignal && (
          <div className="absolute top-4 left-4 p-3 bg-slate-900/95 border border-slate-700 rounded-lg shadow-xl text-xs backdrop-blur pointer-events-none z-10 font-mono">
            <div className="flex items-center gap-2 mb-1.5">
              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${activeHoverSignal.direction === 1 ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}`}>
                {activeHoverSignal.direction === 1 ? '做多 (LONG)' : '做空 (SHORT)'}
              </span>
              <span className="text-slate-400">回撤深度: {activeHoverSignal.fibRatio}</span>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-slate-300">
              <div>入场价: <strong className="text-white">${activeHoverSignal.entryPrice.toFixed(2)}</strong></div>
              <div>盈亏比: <strong className="text-amber-400">{activeHoverSignal.rrr.toFixed(2)}</strong></div>
              <div>止损位 (0.886): <strong className="text-rose-400">${activeHoverSignal.slPrice.toFixed(2)}</strong></div>
              <div>止盈位 (1.000): <strong className="text-emerald-400">${activeHoverSignal.tpPrice.toFixed(2)}</strong></div>
              <div>AI 预测胜率: <strong className={activeHoverSignal.mlProbability >= activeHoverSignal.threshold ? 'text-emerald-400' : 'text-slate-400'}>{(activeHoverSignal.mlProbability * 100).toFixed(1)}%</strong></div>
              <div>执行结果: <strong className={activeHoverSignal.exitReason === 'TP' ? 'text-emerald-400' : activeHoverSignal.exitReason === 'SL' ? 'text-rose-400' : 'text-slate-400'}>{activeHoverSignal.exitReason || '持仓中'}</strong></div>
            </div>
          </div>
        )}
      </div>

      {/* 底部指标图例说明 */}
      <div className="flex items-center justify-between px-4 py-1.5 bg-slate-900/80 border-t border-slate-800 text-[11px] text-slate-400 font-mono">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-sky-400 inline-block" />
            <span>EMA 50 (短波趋势)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-amber-400 inline-block" />
            <span>EMA 200 (多空分水岭)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-pink-500 inline-block" />
            <span>EMA 600 (大周期均线)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-500/40 inline-block" />
            <span>0.500-0.618 黄金口袋区间</span>
          </div>
        </div>

        <div className="text-slate-500">
          当前视窗显示 {visibleCandles.length} 根 5m 真实蜡烛线 (位置: {startIndex} ~ {endIndex} / 总计 {candles.length})
        </div>
      </div>
    </div>
  );
};
