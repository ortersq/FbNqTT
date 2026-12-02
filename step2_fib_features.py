import numpy as np
import pandas as pd
import config

FEATURE_COLS = [
    "fib_ratio", "min_fib_dist", "wave_height_atr", "wave_dir",
    "meso_fib_ratio", "meso_wave_dir", "fib_aligned",
    "body_ratio", "upper_wick", "lower_wick", "candle_size_atr", "prev_body_ratio",
    "vol_ratio", "taker_buy_ratio", "atr_pct",
    "ema50_dist", "ema200_dist", "ema600_dist", "ema50_gt_200", "ema50_slope_atr",
    "rsi", "adx", "hour_sin", "hour_cos", "is_weekend", "rrr"
]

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
            "fib_min": round(max(base_fib_min, 0.45), 3),
            "fib_max": base_fib_max,
            "sl_fib_level": round(max(base_sl, 1.08), 3),
            "sl_atr_buffer": round(max(base_sl_buf, 0.75), 2),
            "tp_fib_ext": round(min(base_tp, 0.12), 3),
            "min_rrr": round(min(1.50, base_rrr + 0.10), 2),
            "min_sl_pct": round(max(base_sl_pct, 0.0024), 5),
        }

    if regime == "TREND_EXPANSION":
        return {
            "micro_rev_atr": base_rev,
            "micro_min_wave_atr": round(max(2.4, base_wave * 0.95), 2),
            "fib_min": round(max(0.32, base_fib_min - 0.05), 3),
            "fib_max": round(min(0.76, base_fib_max), 3),
            "sl_fib_level": base_sl,
            "sl_atr_buffer": base_sl_buf,
            "tp_fib_ext": round(max(base_tp, 0.25), 3),
            "min_rrr": round(max(1.08, base_rrr), 2),
            "min_sl_pct": base_sl_pct,
        }

    if regime == "QUIET_RANGE":
        return {
            "micro_rev_atr": base_rev,
            "micro_min_wave_atr": round(max(2.2, base_wave * 0.82), 2),
            "fib_min": base_fib_min,
            "fib_max": base_fib_max,
            "sl_fib_level": round(max(1.00, base_sl), 3),
            "sl_atr_buffer": round(max(0.45, base_sl_buf * 0.80), 2),
            "tp_fib_ext": round(min(base_tp, 0.10), 3),
            "min_rrr": round(max(1.02, base_rrr - 0.06), 2),
            "min_sl_pct": round(max(0.0014, base_sl_pct * 0.80), 5),
        }

    return {
        "micro_rev_atr": base_rev,
        "micro_min_wave_atr": base_wave,
        "fib_min": base_fib_min,
        "fib_max": base_fib_max,
        "sl_fib_level": base_sl,
        "sl_atr_buffer": base_sl_buf,
        "tp_fib_ext": base_tp,
        "min_rrr": base_rrr,
        "min_sl_pct": base_sl_pct,
    }


def adapt_threshold_for_regime(base_threshold: float, regime: str, val_expectancy_r: float = 0.0) -> float:
    """
    自适应 AI 胜率门槛微调：兼顾正期望捕获与劣势防守，防止高门槛叠加造成长期空仓死锁。
    - 样本外净期望 <= 0：适度防御 (+0.02)
    - 高波防扫损：收紧 (+0.03) 严防插针
    - 单边趋势 / 窄幅低波：根据期望温和下调 (-0.01 ~ -0.03)
    """
    th = float(base_threshold)
    if val_expectancy_r <= 0.0:
        th += 0.02

    if regime == "HIGH_VOL_CHOP":
        th += 0.03
    elif regime == "TREND_EXPANSION":
        th -= 0.03 if val_expectancy_r > 0.0 else 0.01
    elif regime == "QUIET_RANGE":
        th -= 0.02 if val_expectancy_r > 0.0 else 0.0

    return round(min(0.58, max(0.34, th)), 2)


def evaluate_ev_approval(
    ml_prob: float,
    rrr: float | None,
    effective_th: float,
    regime: str = "BALANCED",
) -> tuple[bool, float]:
    """
    期望收益联合审批：
    1) 常规路径：AI 胜率 >= 动态门槛，且扣费期望 EV >= -0.02R（避免高门槛低 RRR 盲目放行）
    2) 高盈亏比正期望放行：当结构 RRR >= 1.25 且非高波扫损状态时，若 P >= max(0.35, 门槛-0.06) 且净期望 >= +0.08R，允许放行。
    """
    eff_rrr = float(rrr) if rrr is not None and not np.isnan(rrr) else 1.0
    ev_r = float(ml_prob) * eff_rrr - (1.0 - float(ml_prob)) - 0.08
    std_pass = ml_prob >= effective_th and ev_r >= -0.02
    ev_override = (
        regime != "HIGH_VOL_CHOP"
        and eff_rrr >= 1.25
        and ml_prob >= max(0.35, effective_th - 0.06)
        and ev_r >= 0.08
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
    df["atr_pct"] = atr / close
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
    df["body_ratio"] = (close - open_p) / c_len
    df["upper_wick"] = (high - np.maximum(open_p, close)) / c_len
    df["lower_wick"] = (np.minimum(open_p, close) - low) / c_len
    df["candle_size_atr"] = (high - low) / (atr + 1e-12)
    df["prev_body_ratio"] = df["body_ratio"].shift(1).fillna(0)
    df["vol_ratio"] = vol / (pd.Series(vol, index=df.index).rolling(20).mean().bfill().values + 1e-12)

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

    df["fib_ratio"] = f_rat
    df["wave_dir"] = w_d
    df["wave_height_atr"] = w_ha
    df["wave_start"] = ws
    df["wave_end"] = we
    df["meso_fib_ratio"] = mf_rat
    df["meso_wave_dir"] = mw_d
    df["fib_aligned"] = ((w_d == mw_d) & (w_d != 0)).astype(int)

    fib_levels = np.array([0.382, 0.500, 0.618, 0.786])
    df["min_fib_dist"] = np.min(np.abs(df["fib_ratio"].values[:, None] - fib_levels[None, :]), axis=1)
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
    w_dir, w_hatr, fib_r = df["wave_dir"].values, df["wave_height_atr"].values, df["fib_ratio"].values
    ema200_d = df["ema200_dist"].values
    ema50_gt = df["ema50_gt_200"].values if "ema50_gt_200" in df.columns else (ema200_d > 0).astype(int)
    adx_arr = df["adx"].values if "adx" in df.columns else np.full(n, 22.0)
    regimes = df["regime"].values if "regime" in df.columns else np.array(["BALANCED"] * n)

    regime_cache = {
        r: adapt_params_for_regime(params, r) if use_adapt else params
        for r in ("BALANCED", "QUIET_RANGE", "TREND_EXPANSION", "HIGH_VOL_CHOP")
    }

    valid_sig = np.zeros(n, dtype=int)
    sl_arr = np.full(n, np.nan)
    tp_arr = np.full(n, np.nan)
    rrr_arr = np.full(n, np.nan)
    label_arr = np.full(n, np.nan)
    eff_wave_arr = np.full(n, params["micro_min_wave_atr"])
    eff_tp_arr = np.full(n, params["tp_fib_ext"])
    eff_rrr_arr = np.full(n, params["min_rrr"])

    end_idx = n if for_live else (n - config.MAX_HOLD_BARS - 2)
    for i in range(20, end_idx):
        ap = regime_cache.get(regimes[i], params)
        eff_wave_arr[i] = ap["micro_min_wave_atr"]
        eff_tp_arr[i] = ap["tp_fib_ext"]
        eff_rrr_arr[i] = ap["min_rrr"]

        wd = int(w_dir[i])
        if wd == 0 or np.isnan(fib_r[i]) or np.isnan(w_hatr[i]):
            continue
        if w_hatr[i] < ap["micro_min_wave_atr"]:
            continue
        if not (ap["fib_min"] <= fib_r[i] <= ap["fib_max"]):
            continue
        if adx_arr[i] <= 16.0:
            continue

        bull_trend = (ema200_d[i] > 0.0) or (ema50_gt[i] == 1 and ema200_d[i] > -0.55)
        bear_trend = (ema200_d[i] < 0.0) or (ema50_gt[i] == 0 and ema200_d[i] < 0.55)

        if wd == 1 and bull_c[i] and bull_trend:
            s = 1
        elif wd == -1 and bear_c[i] and bear_trend:
            s = -1
        else:
            continue

        ref_entry = close[i] if (for_live or i + 1 >= n) else open_p[i + 1]
        rng = abs(we[i] - ws[i])
        if rng <= 0 or np.isnan(rng):
            continue

        sl_buf = float(ap.get("sl_atr_buffer", getattr(config, "SL_ATR_BUFFER", 0.60)))
        if s == 1:
            sl = we[i] - ap["sl_fib_level"] * rng - sl_buf * atr[i]
            tp = we[i] + ap["tp_fib_ext"] * rng
            risk, reward = ref_entry - sl, tp - ref_entry
        else:
            sl = we[i] + ap["sl_fib_level"] * rng + sl_buf * atr[i]
            tp = we[i] - ap["tp_fib_ext"] * rng
            risk, reward = sl - ref_entry, ref_entry - tp

        if risk <= 0 or reward <= 0:
            continue
        if (risk / ref_entry) < ap["min_sl_pct"]:
            continue
        rrr = reward / risk
        if rrr < ap["min_rrr"]:
            continue

        valid_sig[i] = s
        sl_arr[i] = smart_round_price(sl, ref_entry)
        tp_arr[i] = smart_round_price(tp, ref_entry)
        rrr_arr[i] = rrr

        if not for_live:
            hit_tp = False
            for j in range(i + 1, min(n, i + 1 + config.MAX_HOLD_BARS)):
                if s == 1:
                    if low[j] <= sl:
                        break
                    if high[j] >= tp:
                        hit_tp = True
                        break
                else:
                    if high[j] >= sl:
                        break
                    if low[j] <= tp:
                        hit_tp = True
                        break
            label_arr[i] = 1.0 if hit_tp else 0.0

    df["cand_signal"] = valid_sig
    df["sl_price"] = sl_arr
    df["tp_price"] = tp_arr
    df["rrr"] = rrr_arr
    df["label"] = label_arr
    df["eff_min_wave_atr"] = eff_wave_arr
    df["eff_tp_fib_ext"] = eff_tp_arr
    df["eff_min_rrr"] = eff_rrr_arr
    return df
