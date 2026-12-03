import os
import pickle
import numpy as np
import pandas as pd

try:
    import lightgbm as lgb
    USE_LGB = True
except ImportError:
    from sklearn.ensemble import HistGradientBoostingClassifier
    USE_LGB = False

import config
from step2_fib_features import (
    FEATURE_COLS,
    REGIME_LABELS,
    adapt_params_for_regime,
    attach_zigzag_features,
    build_base_indicators,
    build_features,
    generate_signals_and_labels,
    resample_5m_to_15m,
)


def _prepare_X(df_slice: pd.DataFrame) -> pd.DataFrame:
    return df_slice[FEATURE_COLS].astype(float).fillna({
        "fib_ratio": 0.5,
        "min_fib_dist": 1.0,
        "wave_height_atr": 0.0,
        "meso_fib_ratio": 0.5,
        "rrr": 1.5,
        "htf_trend_dir": 0.0,
        "squeeze_on": 0.0,
        "sweep_score": 0.0,
        "engine_id": 0.0,
    }).fillna(0.0)


def create_model():
    if USE_LGB:
        return lgb.LGBMClassifier(
            max_depth=3, num_leaves=7, learning_rate=0.05, n_estimators=80,
            min_child_samples=15, subsample=0.8, colsample_bytree=0.8,
            reg_lambda=1.0, random_state=42, verbose=-1
        )
    return HistGradientBoostingClassifier(
        max_depth=3, learning_rate=0.05, max_iter=80,
        min_samples_leaf=15, l2_regularization=1.0, random_state=42
    )


def evaluate_threshold_expectancy(probs, labels, rrrs, thresholds=None, net_rs=None):
    if thresholds is None:
        thresholds = np.linspace(0.36, 0.60, 25)
    n_total = len(probs)
    if n_total == 0:
        return 0.46, 0.0

    min_req = min(n_total, max(4, int(n_total * 0.10)))
    best_pos_th = None
    best_pos_score = -1e9
    best_pos_exp = 0.0

    fallback_strict_th = 0.52
    fallback_strict_exp = -1e9

    for th in thresholds:
        mask = probs >= th
        n_sel = int(np.sum(mask))
        if n_sel < min_req:
            continue
        if net_rs is not None:
            valid_nr = net_rs[mask]
            valid_nr = valid_nr[~np.isnan(valid_nr)]
            exp_r = float(np.mean(valid_nr)) if len(valid_nr) > 0 else -0.10
        else:
            p = labels[mask]
            r = rrrs[mask]
            win_rate = float(np.mean(p))
            avg_r = float(np.mean(r))
            exp_r = win_rate * avg_r - (1.0 - win_rate) * 1.0 - 0.12
        if exp_r > 0.0:
            score = exp_r * float(np.sqrt(min(n_sel, 60)))
            if score > best_pos_score:
                best_pos_score = score
                best_pos_exp = float(exp_r)
                best_pos_th = float(round(float(th), 2))
        else:
            strict_score = exp_r + 0.08 * float(th)
            if strict_score > fallback_strict_exp:
                fallback_strict_exp = float(exp_r)
                fallback_strict_th = float(round(float(th), 2))

    if best_pos_th is not None:
        return best_pos_th, float(best_pos_exp)
    if fallback_strict_exp > -1e8:
        return min(0.58, max(0.50, fallback_strict_th)), float(fallback_strict_exp)
    return 0.50, 0.0


def calibrate_threshold_oos(
    X_df: pd.DataFrame,
    y_series: pd.Series,
    rrr_vals: np.ndarray,
    net_r_vals: np.ndarray | None = None,
) -> tuple[float, float]:
    """
    多折滚动隔离样本外 (Purged Rolling OOS) 门槛寻优：
    仅在模型未见过的未来验证样本上统计真实扣费净期望收益 (net_r)，兼顾高胜算放行与劣势收紧。
    """
    n_samples = len(X_df)
    if n_samples < 30 or len(np.unique(y_series.values)) < 2:
        return 0.50, 0.0

    ratios = [0.55, 0.70, 0.85] if n_samples >= 120 else [0.70]
    embargo = min(5, max(1, n_samples // 30)) if n_samples >= 50 else 0

    oos_probs_all = []
    oos_y_all = []
    oos_rrr_all = []
    oos_netr_all = []

    for idx_r, r in enumerate(ratios):
        split_idx = int(n_samples * r)
        next_idx = int(n_samples * ratios[idx_r + 1]) if idx_r + 1 < len(ratios) else n_samples
        tr_end = max(15, split_idx - embargo)
        val_start = max(tr_end + 1, split_idx)
        val_end = next_idx
        if val_end - val_start < 8:
            continue

        X_sub_tr = X_df.iloc[:tr_end]
        y_sub_tr = y_series.iloc[:tr_end]
        if len(np.unique(y_sub_tr.values)) < 2:
            continue

        cal_model = create_model()
        cal_model.fit(X_sub_tr, y_sub_tr)
        val_probs = cal_model.predict_proba(X_df.iloc[val_start:val_end])[:, 1]
        oos_probs_all.append(val_probs)
        oos_y_all.append(y_series.iloc[val_start:val_end].values)
        oos_rrr_all.append(rrr_vals[val_start:val_end])
        if net_r_vals is not None:
            oos_netr_all.append(net_r_vals[val_start:val_end])

    if not oos_probs_all:
        return 0.50, 0.0

    probs_cat = np.concatenate(oos_probs_all)
    y_cat = np.concatenate(oos_y_all)
    rrr_cat = np.concatenate(oos_rrr_all)
    netr_cat = np.concatenate(oos_netr_all) if oos_netr_all else None
    return evaluate_threshold_expectancy(probs_cat, y_cat, rrr_cat, net_rs=netr_cat)


def default_base_params() -> dict:
    return {
        "micro_rev_atr": float(config.MICRO_REV_ATR),
        "micro_min_wave_atr": float(config.MICRO_MIN_WAVE_ATR),
        "fib_min": float(config.FIB_MIN),
        "fib_max": float(config.FIB_MAX),
        "sl_fib_level": float(config.SL_FIB_LEVEL),
        "sl_atr_buffer": float(getattr(config, "SL_ATR_BUFFER", 0.60)),
        "tp_fib_ext": float(config.TP_FIB_EXT),
        "min_rrr": float(config.MIN_RRR),
        "min_sl_pct": float(config.MIN_SL_PCT),
    }


def optimize_signal_params(raw_df: pd.DataFrame, symbol: str = config.SYMBOL_RAW) -> tuple[dict, dict]:
    """
    Walk-Forward 自动参数寻优：
    基于最近 45 天真实行情，在样本外最近 15 天验证集上按净期望收益(扣费滑点) + 盈亏比 + 合理开仓频率评分，
    自动选择最适应当前标的波动特征的波段阈值、防扫损缓冲与止盈参数组合。
    """
    norm_symbol = config.normalize_symbol(symbol) or config.SYMBOL_RAW
    fallback = default_base_params()
    tf_mode = getattr(config, "SIGNAL_TIMEFRAME_MODE", "auto_mtf").strip().lower()
    min_req_bars = 400 if tf_mode == "15m" else 1200
    if not getattr(config, "ADAPTIVE_PARAMS_ENABLED", True) or len(raw_df) < min_req_bars:
        return fallback, {"reason": "样本不足或关闭自适应，使用基准参数", "candidatesEvaluated": 0}

    recent_raw = raw_df.iloc[-config.TRAIN_WINDOW_BARS:] if len(raw_df) > config.TRAIN_WINDOW_BARS else raw_df
    eval_raw = resample_5m_to_15m(recent_raw) if tf_mode == "15m" else recent_raw
    base_ind = build_base_indicators(eval_raw)
    n_bars = len(base_ind)
    val_start_idx = int(n_bars * 0.62)
    bars_per_day = 96.0 if tf_mode == "15m" else 288.0
    val_days = max(1.0, (n_bars - val_start_idx) / bars_per_day)

    zz_profiles = [
        (1.4, 2.4),
        (1.5, 2.6),
        (1.6, 2.8),
        (1.7, 3.0),
        (1.8, 3.4),
    ]
    exit_profiles = [
        (0.420, 1.65, 0.48, 0.75),
        (0.500, 1.75, 0.48, 0.75),
        (0.500, 1.85, 0.50, 0.80),
        (0.618, 1.75, 0.48, 0.75),
        (0.618, 1.90, 0.50, 0.85),
        (0.750, 2.05, 0.50, 0.90),
    ]

    best_params = fallback.copy()
    best_score = -1e9
    best_stats = {"valTrades": 0, "valWinRate": 0.0, "valPf": 1.0, "valNetR": 0.0}
    evaluated = 0

    for rev_atr, min_wave in zz_profiles:
        zz_df = attach_zigzag_features(base_ind, micro_rev_atr=rev_atr, micro_min_wave_atr=min_wave, enable_regime_adapt=True)
        for tp_ext, min_rrr, fib_min, sl_buf in exit_profiles:
            evaluated += 1
            cand_params = {
                **fallback,
                "micro_rev_atr": rev_atr,
                "micro_min_wave_atr": min_wave,
                "tp_fib_ext": tp_ext,
                "min_rrr": min_rrr,
                "fib_min": fib_min,
                "sl_atr_buffer": sl_buf,
            }
            sig_df = generate_signals_and_labels(zz_df, for_live=False, base_params=cand_params, enable_regime_adapt=True, timeframe_mode=tf_mode)
            val_df = sig_df.iloc[val_start_idx:]
            cands = val_df[(val_df["cand_signal"] != 0) & val_df["label"].notna()]
            n_trades = len(cands)
            if n_trades < 4:
                continue

            labels = cands["label"].values
            rrrs = cands["rrr"].values
            if "net_r" in cands.columns and cands["net_r"].notna().any():
                raw_nr = cands["net_r"].values
                trade_rs = np.where(~np.isnan(raw_nr), raw_nr, np.where(labels == 1.0, rrrs - 0.12, -1.12))
            elif "trade_r" in cands.columns and cands["trade_r"].notna().any():
                raw_tr = cands["trade_r"].values
                trade_rs = np.where(~np.isnan(raw_tr), raw_tr - 0.12, np.where(labels == 1.0, rrrs - 0.12, -1.12))
            else:
                trade_rs = np.where(labels == 1.0, rrrs - 0.12, -1.12)
            net_r = float(np.sum(trade_rs))
            gross_win = float(np.sum(trade_rs[trade_rs > 0]))
            gross_loss = float(np.abs(np.sum(trade_rs[trade_rs <= 0])))
            pf = gross_win / (gross_loss + 1e-9) if gross_loss > 0 else (3.0 if gross_win > 0 else 1.0)
            win_rate = float(np.mean(trade_rs > 0) * 100.0)

            trades_per_day = n_trades / val_days
            cadence_penalty = 0.0
            if trades_per_day < 0.25:
                cadence_penalty = (0.25 - trades_per_day) * 2.5
            elif trades_per_day > 8.0:
                cadence_penalty = (trades_per_day - 8.0) * 1.2

            score = net_r * min(2.6, max(0.4, pf)) - cadence_penalty
            if score > best_score:
                best_score = score
                best_params = cand_params
                best_stats = {
                    "valTrades": int(n_trades),
                    "valTradesPerDay": round(trades_per_day, 2),
                    "valWinRate": round(win_rate, 1),
                    "valPf": round(pf, 2),
                    "valNetR": round(net_r, 2),
                }

    latest_regime = str(base_ind["regime"].iloc[-1]) if len(base_ind) > 0 else "BALANCED"
    summary = {
        "candidatesEvaluated": evaluated,
        "latestRegime": latest_regime,
        "latestRegimeLabel": REGIME_LABELS.get(latest_regime, latest_regime),
        **best_stats,
    }
    print(
        f"[{norm_symbol} 自适应参数寻优] 测试 {evaluated} 组配置 | 最佳基准: Rev={best_params['micro_rev_atr']} "
        f"Wave>={best_params['micro_min_wave_atr']}ATR SL={best_params['sl_fib_level']}+{best_params['sl_atr_buffer']}ATR TP={best_params['tp_fib_ext']} RRR>={best_params['min_rrr']} "
        f"| 验证集 {best_stats.get('valTrades', 0)}单 PF={best_stats.get('valPf', 1.0)} 净R={best_stats.get('valNetR', 0.0)}"
    )
    return best_params, summary


def run_walk_forward_evaluation(df: pd.DataFrame, symbol: str = config.SYMBOL_RAW):
    norm_symbol = config.normalize_symbol(symbol) or config.SYMBOL_RAW
    print("=" * 60)
    print(f"[{norm_symbol}] 开始执行 Walk-Forward 滚动窗口样本外进化验证...")
    print("=" * 60)

    cands = df[(df["cand_signal"] != 0) & df["label"].notna()].copy()
    n_cands = len(cands)
    print(f"[{norm_symbol}] 总计检测到有效候选斐波那契信号: {n_cands} 笔")

    if n_cands < 40:
        print(f"[{norm_symbol} 提示] 候选样本量不足以进行多期滚动测试，先拉取更多历史K线。")
        return None

    train_size = 200
    test_size = 60
    step_size = 50

    slices = []
    start = 0
    slice_idx = 1

    while start + train_size + test_size <= n_cands:
        train_df = cands.iloc[start : start + train_size]
        test_df = cands.iloc[start + train_size : start + train_size + test_size]

        X_train, y_train = _prepare_X(train_df), train_df["label"].astype(int)
        X_test, y_test = _prepare_X(test_df), test_df["label"].astype(int)
        test_rrr = test_df["rrr"].values

        net_r_tr = train_df["net_r"].values if "net_r" in train_df.columns else None
        best_th, _val_exp = calibrate_threshold_oos(X_train, y_train, train_df["rrr"].values, net_r_vals=net_r_tr)

        model = create_model()
        model.fit(X_train, y_train)

        test_probs = model.predict_proba(X_test)[:, 1]
        approved = test_probs >= best_th
        n_approved = np.sum(approved)

        if n_approved > 0:
            oos_winrate = np.mean(y_test.values[approved]) * 100
            oos_wins = np.sum((y_test.values[approved] == 1) * test_rrr[approved])
            oos_losses = np.sum(y_test.values[approved] == 0) * 1.0
            oos_pf = oos_wins / (oos_losses + 1e-12)
        else:
            oos_winrate = 0.0
            oos_pf = 0.0

        slices.append({
            "slice": slice_idx,
            "train_samples": len(train_df),
            "test_samples": len(test_df),
            "threshold": best_th,
            "approved_trades": int(n_approved),
            "oos_winrate": round(oos_winrate, 1),
            "oos_profit_factor": round(oos_pf, 2),
        })

        print(f"[{norm_symbol}] Slice #{slice_idx} | 门槛: P>={best_th:.2f} | 精选笔数: {n_approved}/{len(test_df)} | 样本外胜率: {oos_winrate:.1f}% | 样本外PF: {oos_pf:.2f}x")

        start += step_size
        slice_idx += 1

    return slices


def train_and_save_latest_model(
    sig_df: pd.DataFrame,
    best_params: dict | None = None,
    opt_summary: dict | None = None,
    symbol: str = config.SYMBOL_RAW,
):
    norm_symbol = config.normalize_symbol(symbol) or config.SYMBOL_RAW
    model_path = config.get_model_path(norm_symbol, for_write=True)
    os.makedirs(config.MODEL_DIR, exist_ok=True)
    params_to_save = best_params or default_base_params()
    cands = sig_df[(sig_df["cand_signal"] != 0) & sig_df["label"].notna()].copy()
    if len(cands) < 30:
        print(f"[{norm_symbol} 警告] 样本量较少，使用已有全部样本训练最新模型。")

    recent_cands = cands.iloc[-config.TRAIN_WINDOW_BARS:] if len(cands) > config.TRAIN_WINDOW_BARS else cands
    X, y = _prepare_X(recent_cands), recent_cands["label"].astype(int)
    recent_net_r = recent_cands["net_r"].values if "net_r" in recent_cands.columns else None

    best_th, val_exp = calibrate_threshold_oos(X, y, recent_cands["rrr"].values, net_r_vals=recent_net_r)

    final_model = create_model()
    final_model.fit(X, y)

    payload = {
        "symbol": norm_symbol,
        "calibration_version": 7,
        "model": final_model,
        "threshold": best_th,
        "val_expectancy_r": val_exp,
        "best_params": params_to_save,
        "opt_summary": opt_summary or {},
        "trained_at": pd.Timestamp.utcnow().isoformat(),
        "features": FEATURE_COLS,
    }

    with open(model_path, "wb") as f:
        pickle.dump(payload, f)

    print(f"[{norm_symbol} 模型更新成功] 已存储自适应进化模型至 -> {model_path}")
    print(f"  自适应门槛: P >= {best_th:.2f} | 训练样本: {len(X)} | 算法: {'LightGBM' if USE_LGB else 'HistGB'}")
    return payload


def run_full_adaptive_retrain(raw_df: pd.DataFrame, symbol: str = config.SYMBOL_RAW) -> dict:
    """一键执行：参数自适应寻优 -> 按最优参数重算因果特征 -> Walk-Forward 模型重训"""
    norm_symbol = config.normalize_symbol(symbol) or config.SYMBOL_RAW
    tf_mode = getattr(config, "SIGNAL_TIMEFRAME_MODE", "auto_mtf").strip().lower()
    eval_raw = resample_5m_to_15m(raw_df) if tf_mode == "15m" else raw_df
    best_params, opt_summary = optimize_signal_params(raw_df, symbol=norm_symbol)
    feat_df = build_features(
        eval_raw,
        micro_rev_atr=best_params["micro_rev_atr"],
        micro_min_wave_atr=best_params["micro_min_wave_atr"],
        enable_regime_adapt=True,
    )
    sig_df = generate_signals_and_labels(feat_df, for_live=False, base_params=best_params, enable_regime_adapt=True, timeframe_mode=tf_mode)
    run_walk_forward_evaluation(sig_df, symbol=norm_symbol)
    return train_and_save_latest_model(sig_df, best_params=best_params, opt_summary=opt_summary, symbol=norm_symbol)


if __name__ == "__main__":
    active_symbols = config.load_active_symbols()
    print(f"[多币种模型训练] 准备滚动重训标的: {', '.join(active_symbols)}")
    for sym in active_symbols:
        data_path = config.get_data_path(sym)
        if not os.path.exists(data_path):
            print(f"[{sym}] 未检测到本地历史数据 ({data_path})，请先执行 step1_data_fetcher.py")
            continue
        raw_df = pd.read_csv(data_path, parse_dates=["timestamp"], index_col="timestamp")
        run_full_adaptive_retrain(raw_df, symbol=sym)
