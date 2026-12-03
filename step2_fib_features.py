import numpy as np
import pandas as pd
import config

FEATURE_COLS = [
    "fib_ratio", "min_fib_dist", "wave_height_atr", "wave_dir",
    "meso_fib_ratio", "meso_wave_dir", "fib_aligned",
    "body_ratio", "upper_wick", "lower_wick", "candle_size_atr", "prev_body_ratio",
    "vol_ratio", "taker_buy_ratio", "atr_pct",
    "ema50_dist", "ema200_dist", "ema600_dist", "ema50_gt_200", "ema50_slope_atr",
    "rsi", "adx", "hour_sin", "hour_cos", "is_weekend", "rrr",
    "htf_trend_dir", "squeeze_on", "sweep_score", "engine_id",
]

ENGINE_LABELS = {
    "FIB_PULLBACK": "黄金回踩 (Fib)",
    "SQUEEZE_BREAKOUT": "挤压突破 (Squeeze)",
    "LIQUIDITY_SWEEP": "扫损收回 (Sweep)",
}

REGIME_LABELS = {
    "BALANCED": "均衡震荡",
    "QUIET_RANGE": "窄幅低波",
    "TREND_EXPANSION": "单边趋势",
    "HIGH_VOL_CHOP": "高波防扫损",
}


def smart_round_price(val: float, ref_price: float | None = None) -> float:
    ref = abs(ref_price if ref_price is not None else val)
    if ref >= 100:
        decimals = 2
    elif ref >= 10:
        decimals = 3
    elif ref >= 1:
        decimals = 4
    else:
        decimals = 5
    return round(float(val), decimals)


def classify_regime(atr_ratio: float, eff_ratio: float, ema_gap_atr: float) -> str:
    if atr_ratio > 1.40 and eff_ratio < 0.25:
        return "HIGH_VOL_CHOP"
    if eff_ratio >= 0.34 and ema_gap_atr >= 1.2:
        return "TREND_EXPANSION"
    if atr_ratio < 0.82:
        return "QUIET_RANGE"
    return "BALANCED"


def adapt_params_for_regime(base_params: dict, regime: str) -> dict:
    """根据严格因果市场状态（零未来函数），动态微调波段灵敏度、防扫损缓冲、止盈与盈亏比阈值"""
    base_wave = float(base_params.get("micro_min_wave_atr", config.MICRO_MIN_WAVE_ATR))
    base_fib_min = float(base_params.get("fib_min", config.FIB_MIN))
    base_fib_max = float(base_params.get("fib_max", config.FIB_MAX))
    base_sl = float(base_params.get("sl_fib_level", config.SL_FIB_LEVEL))
    base_sl_buf = float(base_params.get("sl_atr_buffer", getattr(config, "SL_ATR_BUFFER", 0.60)))
    base_tp = float(base_params.get("tp_fib_ext", config.TP_FIB_EXT))
    base_rrr = float(base_params.get("min_rrr", config.MIN_RRR))
    base_sl_pct = float(base_params.get("min_sl_pct", config.MIN_SL_PCT))
    base_rev = float(base_params.get("micro_rev_atr", config.MICRO_REV_ATR))

    if regime == "HIGH_VOL_CHOP":
        return {
            "micro_rev_atr": base_rev,
            "micro_min_wave_atr": round(min(4.5, max(base_wave, base_wave * 1.25)), 2),
            "fib_min": round(max(base_fib_min, 0.52), 3),
            "fib_max": base_fib_max,
            "sl_fib_level": round(max(base_sl, 1.08), 3),
            "sl_atr_buffer": round(max(base_sl_buf, 0.90), 2),
            "tp_fib_ext": round(max(0.42, min(base_tp, 0.50)), 3),
            "min_rrr": round(max(1.85, base_rrr + 0.10), 2),
            "min_sl_pct": round(max(base_sl_pct, 0.0050), 5),
        }

    if regime == "TREND_EXPANSION":
        return {
            "micro_rev_atr": base_rev,
            "micro_min_wave_atr": round(max(2.4, base_wave * 0.95), 2),
            "fib_min": round(max(0.44, base_fib_min - 0.04), 3),
            "fib_max": round(min(0.76, base_fib_max), 3),
            "sl_fib_level": base_sl,
            "sl_atr_buffer": round(max(0.75, base_sl_buf), 2),
            "tp_fib_ext": round(max(base_tp, 0.618), 3),
            "min_rrr": round(max(1.90, base_rrr), 2),
            "min_sl_pct": round(max(base_sl_pct, 0.0045), 5),
        }

    if regime == "QUIET_RANGE":
        return {
            "micro_rev_atr": base_rev,
            "micro_min_wave_atr": round(max(2.2, base_wave * 0.85), 2),
            "fib_min": round(max(base_fib_min, 0.50), 3),
            "fib_max": base_fib_max,
            "sl_fib_level": round(max(1.02, base_sl), 3),
            "sl_atr_buffer": round(max(0.65, base_sl_buf * 0.85), 2),
            "tp_fib_ext": round(max(0.38, min(base_tp, 0.45)), 3),
            "min_rrr": round(max(1.65, base_rrr - 0.10), 2),
            "min_sl_pct": round(max(0.0038, base_sl_pct * 0.85), 5),
        }

    return {
        "micro_rev_atr": base_rev,
        "micro_min_wave_atr": base_wave,
        "fib_min": base_fib_min,
        "fib_max": base_fib_max,
        "sl_fib_level": base_sl,
        "sl_atr_buffer": round(max(0.75, base_sl_buf), 2),
        "tp_fib_ext": base_tp,
        "min_rrr": base_rrr,
        "min_sl_pct": base_sl_pct,
    }


def adapt_threshold_for_regime(base_threshold: float, regime: str, val_expectancy_r: float = 0.0) -> float:
    """
    自适应 AI 胜率门槛微调：兼顾正期望捕获与劣势防守。
    - 样本外净期望 <= 0：适度防御 (+0.02)
    - 高波防扫损：收紧 (+0.03) 严防插针
    - 单边趋势 / 窄幅低波：仅在正期望确认后温和下调 (-0.01 ~ -0.02)
    """
    th = float(base_threshold)
    if val_expectancy_r <= 0.0:
        th += 0.02

    if regime == "HIGH_VOL_CHOP":
        th += 0.03
    elif regime == "TREND_EXPANSION":
        th -= 0.02 if val_expectancy_r > 0.0 else 0.0
    elif regime == "QUIET_RANGE":
        th -= 0.01 if val_expectancy_r > 0.0 else 0.0

    return round(min(0.60, max(0.36, th)), 2)


def evaluate_ev_approval(
    ml_prob: float,
    rrr: float | None,
    effective_th: float,
    regime: str = "BALANCED",
) -> tuple[bool, float]:
    """
    严格正期望与非对称盈亏比联合审批：
    1) 常规路径：AI 胜率 >= 动态门槛，且结构 RRR >= 1.65 与扣费净期望 EV >= +0.14R（严禁负期望或薄利磨刀入场）
    2) 高盈亏比正期望放行：当结构 RRR >= 2.10 且非高波扫损状态时，若 P >= max(0.38, 门槛-0.04) 且净期望 >= +0.24R，允许放行捕捉大赔率机会。
    """
    eff_rrr = float(rrr) if rrr is not None and not np.isnan(rrr) else 1.0
    ev_r = float(ml_prob) * eff_rrr - (1.0 - float(ml_prob)) - 0.12
    std_pass = ml_prob >= effective_th and eff_rrr >= 1.65 and ev_r >= 0.14
    ev_override = (
        regime != "HIGH_VOL_CHOP"
        and eff_rrr >= 2.10
        and ml_prob >= max(0.38, effective_th - 0.04)
        and ev_r >= 0.24
    )
    return bool(std_pass or ev_override), round(ev_r, 3)


def _causal_zigzag(high, low, close, atr, rev_mult, min_wave_mult):
    n = len(close)
    zz_dir = 1
    zz_h, zz_l = high[0], low[0]
    last_sh, last_sl = high[0], low[0]
    act_dir = 0
    w_s, w_e = np.nan, np.nan

    f_ratio = np.full(n, np.nan)
    w_dir = np.zeros(n, dtype=int)
    w_hatr = np.full(n, np.nan)
    ws_arr = np.full(n, np.nan)
    we_arr = np.full(n, np.nan)

    for i in range(20, n):
        cur_atr = atr[i]
        thresh = rev_mult * cur_atr
        if zz_dir == 1:
            if high[i] > zz_h:
                zz_h = high[i]
            if close[i] < zz_h - thresh:
                last_sh = zz_h
                if (last_sh - last_sl) >= min_wave_mult * cur_atr:
                    act_dir = 1
                    w_s, w_e = last_sl, last_sh
                zz_dir = -1
                zz_l = low[i]
        else:
            if low[i] < zz_l:
                zz_l = low[i]
            if close[i] > zz_l + thresh:
                last_sl = zz_l
                if (last_sh - last_sl) >= min_wave_mult * cur_atr:
                    act_dir = -1
                    w_s, w_e = last_sh, last_sl
                zz_dir = 1
                zz_h = high[i]

        if act_dir == 1 and (w_e - w_s) > 0:
            r = (w_e - close[i]) / (w_e - w_s)
            if -0.3 <= r <= 1.05:
                f_ratio[i] = r
                w_dir[i] = 1
                w_hatr[i] = (w_e - w_s) / (cur_atr + 1e-12)
                ws_arr[i], we_arr[i] = w_s, w_e
        elif act_dir == -1 and (w_s - w_e) > 0:
            r = (close[i] - w_e) / (w_s - w_e)
            if -0.3 <= r <= 1.05:
                f_ratio[i] = r
                w_dir[i] = -1
                w_hatr[i] = (w_s - w_e) / (cur_atr + 1e-12)
                ws_arr[i], we_arr[i] = w_s, w_e

    return f_ratio, w_dir, w_hatr, ws_arr, we_arr


def resample_5m_to_15m(df: pd.DataFrame) -> pd.DataFrame:
    """严格无未来函数的 5m -> 15m 聚合：按 15 分钟整点分桶，若尾桶不足 3 根且跨度小于 10 分钟则剔除，避免未闭合结构污染"""
    if len(df) == 0:
        return df.copy()
    work = df.copy()
    if not isinstance(work.index, pd.DatetimeIndex):
        work.index = pd.to_datetime(work.index, utc=True)
    if "taker_buy_ratio" not in work.columns:
        work["taker_buy_ratio"] = 0.5

    work["_bucket"] = work.index.floor("15min")
    work["_buy_vol"] = work["volume"] * work["taker_buy_ratio"].fillna(0.5)
    grouped = work.groupby("_bucket", sort=True)
    agg = grouped.agg(
        open=("open", "first"),
        high=("high", "max"),
        low=("low", "min"),
        close=("close", "last"),
        volume=("volume", "sum"),
        _buy_vol=("_buy_vol", "sum"),
        _cnt=("close", "count"),
        _last_ts=("close", lambda s: s.index[-1]),
    )
    if len(agg) > 1:
        last_row = agg.iloc[-1]
        last_span_sec = (last_row["_last_ts"] - agg.index[-1]).total_seconds()
        if int(last_row["_cnt"]) < 3 and last_span_sec < 600:
            agg = agg.iloc[:-1]

    agg["taker_buy_ratio"] = np.where(
        agg["volume"] > 1e-12,
        np.clip(agg["_buy_vol"] / agg["volume"], 0.0, 1.0),
        0.5,
    )
    out = agg[["open", "high", "low", "close", "volume", "taker_buy_ratio"]].copy()
    out.index.name = df.index.name or "timestamp"
    return out


def compute_causal_htf_trend(df: pd.DataFrame) -> np.ndarray:
    """因果 15m 大周期趋势方向 (zero lookahead)：仅当上一个 15m 桶彻底闭合后才更新 15m EMA20/EMA50"""
    n = len(df)
    out = np.zeros(n, dtype=int)
    if n == 0:
        return out

    idx = df.index if isinstance(df.index, pd.DatetimeIndex) else pd.to_datetime(df.index, utc=True)
    ts_ms = (idx.asi8 // 1_000_000).astype(np.int64)
    closes = df["close"].values
    bucket_ms = 15 * 60 * 1000
    k20 = 2.0 / 21.0
    k50 = 2.0 / 51.0

    cur_bucket = int(ts_ms[0] // bucket_ms) * bucket_ms
    cur_close = float(closes[0])
    closed_count = 0
    ema20 = 0.0
    ema50 = 0.0
    last_bias = 0

    for i in range(n):
        b = int(ts_ms[i] // bucket_ms) * bucket_ms
        if b > cur_bucket:
            last_closed = cur_close
            if closed_count == 0:
                ema20 = last_closed
                ema50 = last_closed
            else:
                ema20 = last_closed * k20 + ema20 * (1.0 - k20)
                ema50 = last_closed * k50 + ema50 * (1.0 - k50)
            closed_count += 1
            if closed_count >= 4:
                if ema20 > ema50 and last_closed > ema50:
                    last_bias = 1
                elif ema20 < ema50 and last_closed < ema50:
                    last_bias = -1
                else:
                    last_bias = 0
            cur_bucket = b
        cur_close = float(closes[i])
        out[i] = last_bias

    return out


def build_base_indicators(df: pd.DataFrame) -> pd.DataFrame:
    """预计算与 ZigZag 无关的基础技术指标与因果市场状态（加速 Walk-Forward 多参数寻优）"""
    df = df.copy()
    if "taker_buy_ratio" not in df.columns:
        df["taker_buy_ratio"] = 0.5

    high, low, close, open_p, vol = (
        df["high"].values,
        df["low"].values,
        df["close"].values,
        df["open"].values,
        df["volume"].values,
    )

    prev_close = np.roll(close, 1)
    prev_close[0] = close[0]
    tr = np.maximum(high - low, np.maximum(np.abs(high - prev_close), np.abs(low - prev_close)))
    atr = pd.Series(tr, index=df.index).rolling(14).mean().bfill().values

    ema50 = pd.Series(close, index=df.index).ewm(span=50, adjust=False).mean().values
    ema200 = pd.Series(close, index=df.index).ewm(span=200, adjust=False).mean().values
    ema600 = pd.Series(close, index=df.index).ewm(span=600, adjust=False).mean().values

    delta = pd.Series(close, index=df.index).diff()
    gain = delta.clip(lower=0).rolling(14).mean()
    loss = (-delta.clip(upper=0)).rolling(14).mean()
    rsi = (100 - (100 / (1 + gain / (loss + 1e-12)))).fillna(50).values

    # 因果波动率比率 & Kaufman 趋势效率比率 (过去 24 根 = 2 小时)
    atr_series = pd.Series(atr, index=df.index)
    atr_baseline = atr_series.rolling(288 * 3, min_periods=48).median().bfill().values
    atr_ratio = atr / (atr_baseline + 1e-12)

    close_s = pd.Series(close, index=df.index)
    net_move = (close_s - close_s.shift(24)).abs()
    path_len = close_s.diff().abs().rolling(24).sum()
    eff_ratio = (net_move / (path_len + 1e-12)).fillna(0.25).clip(0.0, 1.0).values

    df["atr"] = atr
    df["atr_pct"] = atr / (close + 1e-12)
    df["atr_ratio"] = atr_ratio
    df["eff_ratio"] = eff_ratio
    df["ema50_dist"] = (close - ema50) / (atr + 1e-12)
    df["ema200_dist"] = (close - ema200) / (atr + 1e-12)
    df["ema600_dist"] = (close - ema600) / (atr + 1e-12)
    df["ema50_gt_200"] = (ema50 > ema200).astype(int)
    df["ema50_slope_atr"] = pd.Series(ema50, index=df.index).diff(6).fillna(0.0).values / (atr + 1e-12)
    df["rsi"] = rsi
    df["adx"] = 18.0 + eff_ratio * 35.0

    ema_gap_atr = np.abs(ema50 - ema200) / (atr + 1e-12)
    df["regime"] = [
        classify_regime(float(ar), float(er), float(eg))
        for ar, er, eg in zip(atr_ratio, eff_ratio, ema_gap_atr)
    ]

    c_len = (high - low) + 1e-12
    body_ratio = (close - open_p) / c_len
    upper_wick = (high - np.maximum(open_p, close)) / c_len
    lower_wick = (np.minimum(open_p, close) - low) / c_len
    vol_ratio = vol / (pd.Series(vol, index=df.index).rolling(20).mean().bfill().values + 1e-12)

    df["body_ratio"] = body_ratio
    df["upper_wick"] = upper_wick
    df["lower_wick"] = lower_wick
    df["candle_size_atr"] = (high - low) / (atr + 1e-12)
    df["prev_body_ratio"] = df["body_ratio"].shift(1).fillna(0)
    df["vol_ratio"] = vol_ratio

    # 因果 15m 大周期顺势方向 + Squeeze (布林带/肯特纳低波压缩突破) + 24根流动性扫损收回
    df["htf_trend_dir"] = compute_causal_htf_trend(df)

    sma20 = close_s.rolling(20, min_periods=1).mean().values
    std20 = close_s.rolling(20, min_periods=1).std(ddof=0).fillna(0.0).values
    bb_width_pct = (4.0 * std20) / (sma20 + 1e-12)
    bb_median = pd.Series(bb_width_pct, index=df.index).rolling(96, min_periods=1).median().values
    half_bb = 0.5 * bb_width_pct * sma20
    half_kc = 1.5 * atr
    n = len(df)
    idx_pos = np.arange(n)
    squeeze_on = np.where(
        (idx_pos >= 20)
        & (((half_bb > 0) & (half_bb < half_kc)) | ((bb_median > 0) & (bb_width_pct < bb_median * 0.85))),
        1,
        0,
    )

    prev_high_20 = pd.Series(high, index=df.index).shift(1).rolling(20, min_periods=1).max().bfill().values
    prev_low_20 = pd.Series(low, index=df.index).shift(1).rolling(20, min_periods=1).min().bfill().values
    prev_high_24 = pd.Series(high, index=df.index).shift(1).rolling(24, min_periods=1).max().bfill().values
    prev_low_24 = pd.Series(low, index=df.index).shift(1).rolling(24, min_periods=1).min().bfill().values

    taker_arr = df["taker_buy_ratio"].fillna(0.5).values
    had_squeeze = pd.Series(squeeze_on, index=df.index).shift(1).rolling(6, min_periods=1).max().fillna(0).values > 0
    sq_dir = np.where(
        (idx_pos >= 24) & had_squeeze & (close > prev_high_20) & (body_ratio > 0.28) & (vol_ratio >= 1.15) & (taker_arr >= 0.50),
        1,
        np.where(
            (idx_pos >= 24) & had_squeeze & (close < prev_low_20) & (body_ratio < -0.28) & (vol_ratio >= 1.15) & (taker_arr <= 0.50),
            -1,
            0,
        ),
    )

    sweep_poke = 0.08 * atr
    bull_sweep = (
        (idx_pos >= 24)
        & (low < prev_low_24 - sweep_poke)
        & (close > prev_low_24)
        & ((lower_wick >= 0.34) | (body_ratio >= 0.28))
        & (close >= open_p - 0.15 * (high - low))
    )
    bear_sweep = (
        (idx_pos >= 24)
        & (high > prev_high_24 + sweep_poke)
        & (close < prev_high_24)
        & ((upper_wick >= 0.34) | (body_ratio <= -0.28))
        & (close <= open_p + 0.15 * (high - low))
    )
    sw_dir = np.where(bull_sweep, 1, np.where(bear_sweep, -1, 0))

    df["squeeze_on"] = squeeze_on
    df["squeeze_breakout_dir"] = sq_dir
    df["sweep_dir"] = sw_dir
    df["sweep_score"] = sw_dir.astype(float)
    df["prev_high_20"] = prev_high_20
    df["prev_low_20"] = prev_low_20
    df["prev_high_24"] = prev_high_24
    df["prev_low_24"] = prev_low_24

    df["hour_sin"] = np.sin(2 * np.pi * df.index.hour / 24.0)
    df["hour_cos"] = np.cos(2 * np.pi * df.index.hour / 24.0)
    df["is_weekend"] = (df.index.dayofweek >= 5).astype(int)
    return df


def attach_zigzag_features(
    base_df: pd.DataFrame,
    micro_rev_atr: float | None = None,
    micro_min_wave_atr: float | None = None,
    enable_regime_adapt: bool | None = None,
) -> pd.DataFrame:
    df = base_df.copy()
    rev_mult = float(micro_rev_atr if micro_rev_atr is not None else config.MICRO_REV_ATR)
    min_wave_mult = float(micro_min_wave_atr if micro_min_wave_atr is not None else config.MICRO_MIN_WAVE_ATR)
    use_adapt = config.ADAPTIVE_PARAMS_ENABLED if enable_regime_adapt is None else enable_regime_adapt
    zz_wave_floor = max(1.8, min_wave_mult * 0.80) if use_adapt else min_wave_mult

    high, low, close, atr = df["high"].values, df["low"].values, df["close"].values, df["atr"].values
    f_rat, w_d, w_ha, ws, we = _causal_zigzag(high, low, close, atr, rev_mult, zz_wave_floor)
    mf_rat, mw_d, _, _, _ = _causal_zigzag(high, low, close, atr, config.MESO_REV_ATR, config.MESO_MIN_WAVE_ATR)

    df["fib_ratio"] = np.where(np.isnan(f_rat), 0.5, f_rat)
    df["raw_fib_ratio"] = f_rat
    df["wave_dir"] = w_d
    df["wave_height_atr"] = np.where(np.isnan(w_ha), 0.0, w_ha)
    df["wave_start"] = ws
    df["wave_end"] = we
    df["meso_fib_ratio"] = np.where(np.isnan(mf_rat), 0.5, mf_rat)
    df["meso_wave_dir"] = mw_d
    df["fib_aligned"] = ((w_d == mw_d) & (w_d != 0)).astype(int)

    fib_levels = np.array([0.382, 0.500, 0.618, 0.786])
    raw_dist = np.min(np.abs(f_rat[:, None] - fib_levels[None, :]), axis=1)
    df["min_fib_dist"] = np.where(np.isnan(raw_dist), 1.0, raw_dist)

    sq_dir = df["squeeze_breakout_dir"].values if "squeeze_breakout_dir" in df.columns else np.zeros(len(df), dtype=int)
    sw_dir = df["sweep_dir"].values if "sweep_dir" in df.columns else np.zeros(len(df), dtype=int)
    df["engine_id"] = np.where(sq_dir != 0, 2, np.where(sw_dir != 0, 3, np.where(w_d != 0, 1, 0)))
    return df


def build_features(
    df: pd.DataFrame,
    micro_rev_atr: float | None = None,
    micro_min_wave_atr: float | None = None,
    enable_regime_adapt: bool | None = None,
) -> pd.DataFrame:
    base_df = build_base_indicators(df)
    return attach_zigzag_features(
        base_df,
        micro_rev_atr=micro_rev_atr,
        micro_min_wave_atr=micro_min_wave_atr,
        enable_regime_adapt=enable_regime_adapt,
    )


def generate_signals_and_labels(
    df: pd.DataFrame,
    for_live: bool = False,
    base_params: dict | None = None,
    enable_regime_adapt: bool | None = None,
    timeframe_mode: str | None = None,
    max_hold_bars: int | None = None,
) -> pd.DataFrame:
    df = df.copy()
    params = {
        "micro_rev_atr": config.MICRO_REV_ATR,
        "micro_min_wave_atr": config.MICRO_MIN_WAVE_ATR,
        "fib_min": config.FIB_MIN,
        "fib_max": config.FIB_MAX,
        "sl_fib_level": config.SL_FIB_LEVEL,
        "sl_atr_buffer": getattr(config, "SL_ATR_BUFFER", 0.60),
        "tp_fib_ext": config.TP_FIB_EXT,
        "min_rrr": config.MIN_RRR,
        "min_sl_pct": config.MIN_SL_PCT,
    }
    if base_params:
        params.update({k: v for k, v in base_params.items() if v is not None})

    use_adapt = config.ADAPTIVE_PARAMS_ENABLED if enable_regime_adapt is None else enable_regime_adapt
    tf_mode = (timeframe_mode or getattr(config, "SIGNAL_TIMEFRAME_MODE", "auto_mtf")).strip().lower()
    enable_fib = bool(getattr(config, "ENABLE_FIB_ENGINE", True))
    enable_squeeze = bool(getattr(config, "ENABLE_SQUEEZE_ENGINE", True))
    enable_sweep = bool(getattr(config, "ENABLE_SWEEP_ENGINE", True))
    trailing_enabled = bool(getattr(config, "TRAILING_STOP_ENABLED", True))

    default_hold = max(12, round(config.MAX_HOLD_BARS / 3)) if tf_mode == "15m" else config.MAX_HOLD_BARS
    hold_bars = int(max_hold_bars if max_hold_bars is not None else default_hold)

    bull_c = (
        ((df["lower_wick"] > 0.34) & (df["body_ratio"] > -0.15))
        | (df["body_ratio"] > 0.38)
        | ((df["body_ratio"] > 0.20) & (df["prev_body_ratio"] < -0.20))
    ).values
    bear_c = (
        ((df["upper_wick"] > 0.34) & (df["body_ratio"] < 0.15))
        | (df["body_ratio"] < -0.38)
        | ((df["body_ratio"] < -0.20) & (df["prev_body_ratio"] > 0.20))
    ).values

    n = len(df)
    open_p, close, high, low = df["open"].values, df["close"].values, df["high"].values, df["low"].values
    atr, ws, we = df["atr"].values, df["wave_start"].values, df["wave_end"].values
    w_dir, w_hatr = df["wave_dir"].values, df["wave_height_atr"].values
    fib_r = df["raw_fib_ratio"].values if "raw_fib_ratio" in df.columns else df["fib_ratio"].values
    ema50_d = df["ema50_dist"].values if "ema50_dist" in df.columns else np.zeros(n)
    ema200_d = df["ema200_dist"].values
    ema50_gt = df["ema50_gt_200"].values if "ema50_gt_200" in df.columns else (ema200_d > 0).astype(int)
    ema50_slope = df["ema50_slope_atr"].values if "ema50_slope_atr" in df.columns else np.zeros(n)
    taker_arr = df["taker_buy_ratio"].fillna(0.5).values if "taker_buy_ratio" in df.columns else np.full(n, 0.5)
    vol_arr = df["vol_ratio"].values if "vol_ratio" in df.columns else np.ones(n)
    adx_arr = df["adx"].values if "adx" in df.columns else np.full(n, 22.0)
    rsi_arr = df["rsi"].values if "rsi" in df.columns else np.full(n, 50.0)
    htf_arr = df["htf_trend_dir"].values if "htf_trend_dir" in df.columns else np.zeros(n, dtype=int)
    sq_dir_arr = df["squeeze_breakout_dir"].values if "squeeze_breakout_dir" in df.columns else np.zeros(n, dtype=int)
    sw_dir_arr = df["sweep_dir"].values if "sweep_dir" in df.columns else np.zeros(n, dtype=int)
    prev_h20 = df["prev_high_20"].values if "prev_high_20" in df.columns else high
    prev_l20 = df["prev_low_20"].values if "prev_low_20" in df.columns else low
    prev_h24 = df["prev_high_24"].values if "prev_high_24" in df.columns else high
    prev_l24 = df["prev_low_24"].values if "prev_low_24" in df.columns else low
    regimes = df["regime"].values if "regime" in df.columns else np.array(["BALANCED"] * n)

    regime_cache = {
        r: adapt_params_for_regime(params, r) if use_adapt else params
        for r in ("BALANCED", "QUIET_RANGE", "TREND_EXPANSION", "HIGH_VOL_CHOP")
    }

    valid_sig = np.zeros(n, dtype=int)
    eng_id_arr = np.zeros(n, dtype=int)
    eng_str_arr = np.full(n, "", dtype=object)
    sl_arr = np.full(n, np.nan)
    tp_arr = np.full(n, np.nan)
    rrr_arr = np.full(n, np.nan)
    label_arr = np.full(n, np.nan)
    trade_r_arr = np.full(n, np.nan)
    fee_r_arr = np.full(n, np.nan)
    net_r_arr = np.full(n, np.nan)
    exit_reason_arr = np.full(n, "", dtype=object)
    be_arr = np.zeros(n, dtype=int)
    eff_wave_arr = np.full(n, params["micro_min_wave_atr"])
    eff_tp_arr = np.full(n, params["tp_fib_ext"])
    eff_rrr_arr = np.full(n, params["min_rrr"])

    end_idx = n if for_live else (n - hold_bars - 2)
    for i in range(20, max(20, end_idx)):
        ap = regime_cache.get(regimes[i], params)
        eff_wave_arr[i] = ap["micro_min_wave_atr"]
        eff_tp_arr[i] = ap["tp_fib_ext"]
        eff_rrr_arr[i] = ap["min_rrr"]

        ref_entry = close[i] if (for_live or i + 1 >= n) else open_p[i + 1]
        cur_atr = atr[i] if atr[i] > 0 else 1e-6
        sl_buf = max(0.75, float(ap.get("sl_atr_buffer", getattr(config, "SL_ATR_BUFFER", 0.75))))
        htf_dir = int(htf_arr[i])
        cur_taker = float(taker_arr[i])
        cur_slope = float(ema50_slope[i])
        cur_vol = float(vol_arr[i])
        candidates = []

        # Engine 1: FIB_PULLBACK (严格顺大势 + 趋势效率 ADX>=24 + 主动盘口流一致，拒绝逆势和低效震荡消耗)
        if enable_fib:
            wd = int(w_dir[i])
            if wd != 0 and not np.isnan(fib_r[i]) and w_hatr[i] >= ap["micro_min_wave_atr"]:
                if ap["fib_min"] <= fib_r[i] <= ap["fib_max"] and adx_arr[i] >= 24.0:
                    ema200_ok_l = ema200_d[i] > 0.0
                    ema200_ok_s = ema200_d[i] < 0.0
                    htf_ok_l = tf_mode != "auto_mtf" or htf_dir == 1 or (htf_dir == 0 and ema200_d[i] > 0.35)
                    htf_ok_s = tf_mode != "auto_mtf" or htf_dir == -1 or (htf_dir == 0 and ema200_d[i] < -0.35)
                    taker_ok_l = cur_taker >= 0.50
                    taker_ok_s = cur_taker <= 0.50
                    s_fib = (
                        1 if (wd == 1 and bull_c[i] and ema200_ok_l and htf_ok_l and taker_ok_l)
                        else (-1 if (wd == -1 and bear_c[i] and ema200_ok_s and htf_ok_s and taker_ok_s) else 0)
                    )
                    if s_fib != 0:
                        rng = abs(we[i] - ws[i])
                        if rng > 0 and not np.isnan(rng):
                            sl_f = (we[i] - ap["sl_fib_level"] * rng - sl_buf * cur_atr) if s_fib == 1 else (we[i] + ap["sl_fib_level"] * rng + sl_buf * cur_atr)
                            tp_f = (we[i] + ap["tp_fib_ext"] * rng) if s_fib == 1 else (we[i] - ap["tp_fib_ext"] * rng)
                            candidates.append(("FIB_PULLBACK", 1, s_fib, sl_f, tp_f))

        # Engine 2: SQUEEZE_BREAKOUT (限定在刚起步区 -0.25<dir*ema200<=2.60，严禁末端追突破 + 15m不逆向 + 放量盘口共振)
        sq_d = int(sq_dir_arr[i])
        if enable_squeeze and i >= 24 and sq_d in (1, -1):
            dir_ema200 = sq_d * ema200_d[i]
            ema_ok = -0.25 < dir_ema200 <= 2.60
            htf_ok = tf_mode != "auto_mtf" or htf_dir == 0 or htf_dir == sq_d
            vol_ok = cur_vol >= 1.45
            taker_ok = (cur_taker >= 0.52) if sq_d == 1 else (cur_taker <= 0.48)
            if ema_ok and htf_ok and vol_ok and taker_ok and adx_arr[i] >= 16.0:
                box_mid = 0.5 * (prev_l20[i] + prev_h20[i])
                sl_sq = (min(box_mid, low[i]) - sl_buf * cur_atr) if sq_d == 1 else (max(box_mid, high[i]) + sl_buf * cur_atr)
                risk_est = abs(ref_entry - sl_sq)
                tgt_mult = 2.65 if regimes[i] == "TREND_EXPANSION" else 2.25
                tp_sq = ref_entry + sq_d * max(ap["min_rrr"] + 0.35, tgt_mult) * risk_est
                candidates.append(("SQUEEZE_BREAKOUT", 2, sq_d, sl_sq, tp_sq))

        # Engine 3: LIQUIDITY_SWEEP (仅做顺势回踩假跌破/反弹假突破扫损收回，严禁逆势接飞刀)
        sw_d = int(sw_dir_arr[i])
        if enable_sweep and i >= 24 and sw_d in (1, -1):
            dir_slope = sw_d * cur_slope
            dir_ema200 = sw_d * ema200_d[i]
            trend_ok = (htf_dir == sw_d and dir_slope > 0.0) or (dir_ema200 > 0.20 and dir_slope > 0.10)
            vol_ok = cur_vol >= 1.25
            taker_ok = (cur_taker >= 0.51) if sw_d == 1 else (cur_taker <= 0.49)
            if trend_ok and vol_ok and taker_ok:
                sweep_buf = max(0.80, sl_buf * 0.90)
                sl_sw = (low[i] - sweep_buf * cur_atr) if sw_d == 1 else (high[i] + sweep_buf * cur_atr)
                risk_est = abs(ref_entry - sl_sw)
                min_tgt = max(ap["min_rrr"] + 0.30, 2.15) * risk_est
                max_tgt = 3.00 * risk_est
                struct_dist = abs((prev_h24[i] if sw_d == 1 else prev_l24[i]) - ref_entry)
                tgt_dist = min(max_tgt, max(min_tgt, struct_dist * 0.90))
                tp_sw = ref_entry + sw_d * tgt_dist
                candidates.append(("LIQUIDITY_SWEEP", 3, sw_d, sl_sw, tp_sw))

        chosen = None
        for eng_name, eng_num, s_cand, sl_cand, tp_cand in candidates:
            risk = (ref_entry - sl_cand) if s_cand == 1 else (sl_cand - ref_entry)
            reward = (tp_cand - ref_entry) if s_cand == 1 else (ref_entry - tp_cand)
            if risk <= 0 or reward <= 0:
                continue
            if (risk / (ref_entry + 1e-12)) < ap["min_sl_pct"]:
                continue
            rrr = reward / risk
            if rrr < ap["min_rrr"]:
                continue
            chosen = (eng_name, eng_num, s_cand, sl_cand, tp_cand, risk, rrr)
            break

        if chosen is None:
            continue

        eng_name, eng_num, s, sl, tp, risk, rrr = chosen
        valid_sig[i] = s
        eng_id_arr[i] = eng_num
        eng_str_arr[i] = eng_name
        sl_rounded = smart_round_price(sl, ref_entry)
        tp_rounded = smart_round_price(tp, ref_entry)
        sl_arr[i] = sl_rounded
        tp_arr[i] = tp_rounded
        rrr_arr[i] = rrr

        if not for_live and i + 1 < n:
            active_sl = sl_rounded
            be_locked = False
            exit_price = None
            exit_reason = None
            max_fwd = min(n, i + 1 + hold_bars)
            for j in range(i + 1, max_fwd):
                if s == 1:
                    if low[j] <= active_sl:
                        exit_price = active_sl * (1.0 - config.SLIPPAGE)
                        exit_reason = "TRAIL" if (be_locked and active_sl >= ref_entry) else "SL"
                        break
                    if high[j] >= tp_rounded:
                        exit_price = tp_rounded
                        exit_reason = "TP"
                        break
                    if trailing_enabled:
                        close_move = close[j] - ref_entry
                        if close_move >= 1.75 * risk:
                            be_locked = True
                            lock_px = smart_round_price(
                                ref_entry * (1.0 + config.TAKER_FEE * 2.0 + config.SLIPPAGE) + 0.45 * risk,
                                ref_entry,
                            )
                            if lock_px > active_sl:
                                active_sl = lock_px
                        if close_move >= 2.25 * risk:
                            bar_atr = atr[j] if atr[j] > 0 else cur_atr
                            trail_px = smart_round_price(close[j] - max(1.05 * bar_atr, 0.75 * risk), ref_entry)
                            if trail_px > active_sl:
                                active_sl = trail_px
                else:
                    if high[j] >= active_sl:
                        exit_price = active_sl * (1.0 + config.SLIPPAGE)
                        exit_reason = "TRAIL" if (be_locked and active_sl <= ref_entry) else "SL"
                        break
                    if low[j] <= tp_rounded:
                        exit_price = tp_rounded
                        exit_reason = "TP"
                        break
                    if trailing_enabled:
                        close_move = ref_entry - close[j]
                        if close_move >= 1.75 * risk:
                            be_locked = True
                            lock_px = smart_round_price(
                                ref_entry * (1.0 - (config.TAKER_FEE * 2.0 + config.SLIPPAGE)) - 0.45 * risk,
                                ref_entry,
                            )
                            if lock_px < active_sl:
                                active_sl = lock_px
                        if close_move >= 2.25 * risk:
                            bar_atr = atr[j] if atr[j] > 0 else cur_atr
                            trail_px = smart_round_price(close[j] + max(1.05 * bar_atr, 0.75 * risk), ref_entry)
                            if trail_px < active_sl:
                                active_sl = trail_px

            if exit_reason is None and max_fwd > i + 1:
                last_c = close[max_fwd - 1]
                exit_price = last_c * (1.0 - config.SLIPPAGE) if s == 1 else last_c * (1.0 + config.SLIPPAGE)
                exit_reason = "TIMEOUT"

            if exit_price is not None:
                pnl_r = float(s * (exit_price - ref_entry) / (risk + 1e-12))
                sl_pct_real = max(1e-4, abs(ref_entry - sl_rounded) / (ref_entry + 1e-12))
                entry_fee_r = config.MAKER_FEE if getattr(config, "USE_MAKER_ENTRY", False) else config.TAKER_FEE
                exit_fee_r = config.MAKER_FEE if exit_reason == "TP" else config.TAKER_FEE
                fee_r = float((entry_fee_r + exit_fee_r) / sl_pct_real)
                net_r = pnl_r - fee_r
                trade_r_arr[i] = pnl_r
                fee_r_arr[i] = fee_r
                net_r_arr[i] = net_r
                exit_reason_arr[i] = exit_reason
                be_arr[i] = 1 if be_locked else 0
                label_arr[i] = 1.0 if (exit_reason == "TP" or net_r >= 0.25) else 0.0
            else:
                label_arr[i] = 0.0

    df["cand_signal"] = valid_sig
    df["engine_id"] = np.where(valid_sig != 0, eng_id_arr, df.get("engine_id", np.zeros(n, dtype=int)))
    df["engine_id_str"] = eng_str_arr
    df["sl_price"] = sl_arr
    df["tp_price"] = tp_arr
    df["rrr"] = rrr_arr
    df["label"] = label_arr
    df["trade_r"] = trade_r_arr
    df["fee_r"] = fee_r_arr
    df["net_r"] = net_r_arr
    df["exit_reason"] = exit_reason_arr
    df["be_triggered"] = be_arr
    df["eff_min_wave_atr"] = eff_wave_arr
    df["eff_tp_fib_ext"] = eff_tp_arr
    df["eff_min_rrr"] = eff_rrr_arr
    return df

