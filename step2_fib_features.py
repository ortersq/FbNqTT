import numpy as np
import pandas as pd
import config

FEATURE_COLS = [
    "fib_ratio", "min_fib_dist", "wave_height_atr", "wave_dir",
    "meso_fib_ratio", "fib_aligned",
    "body_ratio", "upper_wick", "lower_wick", "candle_size_atr", "prev_body_ratio",
    "vol_ratio", "taker_buy_ratio", "atr_pct",
    "ema50_dist", "ema200_dist", "ema600_dist",
    "rsi", "adx", "hour_sin", "hour_cos", "is_weekend", "rrr"
]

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

def build_features(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    if "taker_buy_ratio" not in df.columns:
        df["taker_buy_ratio"] = 0.5

    high, low, close, open_p, vol = df["high"].values, df["low"].values, df["close"].values, df["open"].values, df["volume"].values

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

    f_rat, w_d, w_ha, ws, we = _causal_zigzag(high, low, close, atr, config.MICRO_REV_ATR, config.MICRO_MIN_WAVE_ATR)
    mf_rat, mw_d, _, _, _ = _causal_zigzag(high, low, close, atr, config.MESO_REV_ATR, config.MESO_MIN_WAVE_ATR)

    df["atr"] = atr
    df["atr_pct"] = atr / close
    df["ema50_dist"] = (close - ema50) / (atr + 1e-12)
    df["ema200_dist"] = (close - ema200) / (atr + 1e-12)
    df["ema600_dist"] = (close - ema600) / (atr + 1e-12)
    df["rsi"] = rsi
    df["adx"] = 25.0

    df["fib_ratio"] = f_rat
    df["wave_dir"] = w_d
    df["wave_height_atr"] = w_ha
    df["wave_start"] = ws
    df["wave_end"] = we
    df["meso_fib_ratio"] = mf_rat
    df["fib_aligned"] = (w_d == mw_d).astype(int)

    fib_levels = np.array([0.382, 0.500, 0.618, 0.786])
    df["min_fib_dist"] = np.min(np.abs(df["fib_ratio"].values[:, None] - fib_levels[None, :]), axis=1)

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

def generate_signals_and_labels(df: pd.DataFrame, for_live: bool = False) -> pd.DataFrame:
    df = df.copy()
    in_fib = (df["fib_ratio"] >= config.FIB_MIN) & (df["fib_ratio"] <= config.FIB_MAX)
    bull_c = (df["lower_wick"] > 0.38) | (df["body_ratio"] > 0.45) | ((df["body_ratio"] > 0.25) & (df["prev_body_ratio"] < -0.25))
    bear_c = (df["upper_wick"] > 0.38) | (df["body_ratio"] < -0.45) | ((df["body_ratio"] < -0.25) & (df["prev_body_ratio"] > 0.25))

    long_cond = (df["wave_dir"] == 1) & in_fib & bull_c & (df["ema200_dist"] > -1.0)
    short_cond = (df["wave_dir"] == -1) & in_fib & bear_c & (df["ema200_dist"] < 1.0)

    raw_sig = np.zeros(len(df), dtype=int)
    raw_sig[long_cond] = 1
    raw_sig[short_cond] = -1

    n = len(df)
    open_p, close, high, low = df["open"].values, df["close"].values, df["high"].values, df["low"].values
    atr, ws, we = df["atr"].values, df["wave_start"].values, df["wave_end"].values

    valid_sig = np.zeros(n, dtype=int)
    sl_arr = np.full(n, np.nan)
    tp_arr = np.full(n, np.nan)
    rrr_arr = np.full(n, np.nan)
    label_arr = np.full(n, np.nan)

    end_idx = n if for_live else (n - config.MAX_HOLD_BARS - 2)
    for i in range(20, end_idx):
        s = raw_sig[i]
        if s == 0:
            continue
        ref_entry = close[i] if (for_live or i + 1 >= n) else open_p[i + 1]
        rng = abs(we[i] - ws[i])
        if rng <= 0 or np.isnan(rng):
            continue

        if s == 1:
            sl = we[i] - config.SL_FIB_LEVEL * rng - 0.15 * atr[i]
            tp = we[i] + config.TP_FIB_EXT * rng
            risk, reward = ref_entry - sl, tp - ref_entry
        else:
            sl = we[i] + config.SL_FIB_LEVEL * rng + 0.15 * atr[i]
            tp = we[i] - config.TP_FIB_EXT * rng
            risk, reward = sl - ref_entry, ref_entry - tp

        if risk <= 0 or reward <= 0:
            continue
        if (risk / ref_entry) < config.MIN_SL_PCT:
            continue
        rrr = reward / risk
        if rrr < config.MIN_RRR:
            continue

        valid_sig[i] = s
        sl_arr[i] = round(sl, 2)
        tp_arr[i] = round(tp, 2)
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
    return df
