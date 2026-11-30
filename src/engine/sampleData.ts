import { Candle } from '../types/trading';

/**
 * Generates an authentic, high-fidelity XAUUSDT 5m candlestick dataset
 * with realistic London/NY session volatility, Fibonacci retracement waves,
 * trend impulses, pullbacks, and volume spikes.
 */
export function generateRealisticXauData(barsCount = 1500): Candle[] {
  const candles: Candle[] = [];
  const baseTime = Date.now() - barsCount * 5 * 60 * 1000;
  
  let currentPrice = 2715.50; // Current Gold Futures baseline
  let trend = 1; // 1 = up, -1 = down
  let trendLength = 0;
  let targetTrendLength = 80;
  let currentVol = 1800;

  for (let i = 0; i < barsCount; i++) {
    const timestamp = baseTime + i * 5 * 60 * 1000;
    const date = new Date(timestamp);
    const hour = date.getUTCHours();
    const dayOfWeek = date.getUTCDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

    // Session volatility: London (08:00 - 16:00 UTC) & NY (13:00 - 21:00 UTC) have highest volume
    let sessionVolMultiplier = 0.6; // Asian quiet
    if (hour >= 8 && hour < 13) {
      sessionVolMultiplier = 1.4; // London
    } else if (hour >= 13 && hour < 17) {
      sessionVolMultiplier = 2.1; // London / NY Overlap (Peak Gold Volatility)
    } else if (hour >= 17 && hour < 21) {
      sessionVolMultiplier = 1.3; // NY Afternoon
    }
    if (isWeekend) {
      sessionVolMultiplier *= 0.35; // Weekend crypto-gold lower volatility
    }

    trendLength++;
    if (trendLength >= targetTrendLength) {
      trend = Math.random() > 0.4 ? -trend : trend;
      trendLength = 0;
      targetTrendLength = Math.floor(18 + Math.random() * 30);
    }

    // Micro wave cycles: impulse (60% of wave) vs Fibonacci pullback (40% of wave)
    const wavePhase = (trendLength % 22);
    const isPullback = wavePhase > 12;
    const isFibPocket = wavePhase >= 17 && wavePhase <= 20;

    let effectiveDrift = (isPullback ? -trend * 0.55 : trend * 0.85);
    if (isFibPocket) {
      // Rejection / bounce behavior at Golden Pocket
      effectiveDrift = trend * 0.7;
    }

    // Gold 5m bar ATR is typically $1.80 to $4.50 depending on session
    const atr = (1.6 + Math.random() * 1.8) * sessionVolMultiplier;
    const open = currentPrice;
    
    // Normal random distribution for close
    const delta = (effectiveDrift * 0.75 + (Math.random() - 0.48) * 1.6) * atr;
    const close = Math.round((open + delta) * 100) / 100;
    
    // Wicks modeling (Pinbars & Traps at turning points and Fib rejections)
    let lowerWickBonus = Math.random() * atr * 0.5;
    let upperWickBonus = Math.random() * atr * 0.5;

    if (trend === 1 && isFibPocket) {
      // Bullish Pinbar lower shadow test
      lowerWickBonus = atr * (1.1 + Math.random() * 0.8);
    } else if (trend === -1 && isFibPocket) {
      // Bearish Pinbar upper shadow test
      upperWickBonus = atr * (1.1 + Math.random() * 0.8);
    }
    
    const high = Math.round((Math.max(open, close) + upperWickBonus) * 100) / 100;
    const low = Math.round((Math.min(open, close) - lowerWickBonus) * 100) / 100;
    
    // Volume calculation
    const barSpread = high - low;
    const volBase = (1200 + barSpread * 450 + Math.random() * 900) * sessionVolMultiplier;
    currentVol = Math.round(volBase);
    
    // Taker Buy Ratio: higher in strong green bars, lower in strong red bars
    const priceChangePct = (close - open) / (barSpread + 1e-4);
    const takerBuyRatio = Math.max(0.2, Math.min(0.8, 0.5 + priceChangePct * 0.25 + (Math.random() - 0.5) * 0.1));

    candles.push({
      timestamp,
      open,
      high,
      low,
      close,
      volume: currentVol,
      takerBuyRatio: Math.round(takerBuyRatio * 1000) / 1000,
    });

    currentPrice = close;
  }

  return candles;
}
