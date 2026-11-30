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
from step2_fib_features import FEATURE_COLS, build_features, generate_signals_and_labels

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

def evaluate_threshold_expectancy(probs, labels, rrrs, thresholds=None):
    if thresholds is None:
        thresholds = np.linspace(0.35, 0.65, 31)
    best_th = 0.45
    best_exp = -999.0
    for th in thresholds:
        mask = probs >= th
        if np.sum(mask) < 8:
            continue
        p = labels[mask]
        r = rrrs[mask]
        win_rate = np.mean(p)
        avg_r = np.mean(r)
        # 期望 R = 胜率 * 盈亏比 - (1 - 胜率) * 1.0 - 摩擦成本
        exp_r = win_rate * avg_r - (1 - win_rate) * 1.0 - 0.08
        if exp_r > best_exp:
            best_exp = exp_r
            best_th = th
    return best_th, best_exp

def run_walk_forward_evaluation(df: pd.DataFrame):
    print("=" * 60)
    print("开始执行 Walk-Forward 滚动窗口样本外进化验证...")
    print("=" * 60)

    cands = df[(df["cand_signal"] != 0) & df["label"].notna()].copy()
    n_cands = len(cands)
    print(f"总计检测到有效候选斐波那契信号: {n_cands} 笔")

    if n_cands < 40:
        print("[提示] 候选样本量不足以进行多期滚动测试，先拉取更多历史K线。")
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

        X_train, y_train = train_df[FEATURE_COLS], train_df["label"].astype(int)
        X_test, y_test = test_df[FEATURE_COLS], test_df["label"].astype(int)
        test_rrr = test_df["rrr"].values

        model = create_model()
        model.fit(X_train, y_train)

        train_probs = model.predict_proba(X_train)[:, 1]
        best_th, val_exp = evaluate_threshold_expectancy(train_probs, y_train.values, train_df["rrr"].values)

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

        print(f"Slice #{slice_idx} | 门槛: P>={best_th:.2f} | 精选笔数: {n_approved}/{len(test_df)} | 样本外胜率: {oos_winrate:.1f}% | 样本外PF: {oos_pf:.2f}x")

        start += step_size
        slice_idx += 1

    return slices

def train_and_save_latest_model(df: pd.DataFrame):
    os.makedirs(config.MODEL_DIR, exist_ok=True)
    cands = df[(df["cand_signal"] != 0) & df["label"].notna()].copy()
    if len(cands) < 30:
        print("[警告] 样本量较少，使用已有全部样本训练最新模型。")

    recent_cands = cands.iloc[-config.TRAIN_WINDOW_BARS:] if len(cands) > config.TRAIN_WINDOW_BARS else cands
    X, y = recent_cands[FEATURE_COLS], recent_cands["label"].astype(int)

    final_model = create_model()
    final_model.fit(X, y)

    probs = final_model.predict_proba(X)[:, 1]
    best_th, val_exp = evaluate_threshold_expectancy(probs, y.values, recent_cands["rrr"].values)

    payload = {
        "model": final_model,
        "threshold": best_th,
        "val_expectancy_r": val_exp,
        "trained_at": pd.Timestamp.utcnow().isoformat(),
        "features": FEATURE_COLS
    }

    with open(config.MODEL_PATH, "wb") as f:
        pickle.dump(payload, f)

    print(f"[模型更新成功] 已存储自适应进化模型至 -> {config.MODEL_PATH}")
    print(f"  自适应门槛: P >= {best_th:.2f} | 训练样本: {len(X)} | 算法: {'LightGBM' if USE_LGB else 'HistGB'}")
    return payload

if __name__ == "__main__":
    if not os.path.exists(config.DATA_PATH):
        print("未检测到本地历史数据，请先执行 step1_data_fetcher.py")
        exit(1)

    raw_df = pd.read_csv(config.DATA_PATH, parse_dates=["timestamp"], index_col="timestamp")
    feat_df = build_features(raw_df)
    sig_df = generate_signals_and_labels(feat_df, for_live=False)

    run_walk_forward_evaluation(sig_df)
    train_and_save_latest_model(sig_df)
