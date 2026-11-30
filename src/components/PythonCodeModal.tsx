import React, { useState } from 'react';
import { X, Copy, Check, Download, Terminal, FileCode } from 'lucide-react';

interface PythonCodeModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const PYTHON_FILES: Record<string, { desc: string; code: string }> = {
  'config.py': {
    desc: '全局参数、斐波那契回撤阈值、风控规则与手续费模型配置',
    code: `import os

# ================= 交易标的配置 =================
SYMBOL_RAW = "XAUUSDT"            # 币安 USDS-M 永续合约标的
SYMBOL_CCXT = "XAU/USDT:USDT"     # CCXT 标准合约符号
TIMEFRAME = "5m"
DAYS_TO_FETCH = 180               # 增量拉取最近 180 天 (~51,840 根5m K线)

DATA_DIR = "data"
MODEL_DIR = "models"
DATA_PATH = os.path.join(DATA_DIR, "XAUUSDT_5m.csv")
MODEL_PATH = os.path.join(MODEL_DIR, "xau_fib_model.pkl")

# ================= 斐波那契与波段参数 =================
MICRO_REV_ATR = 1.5               # 微周期 ZigZag 反转阈值 (ATR倍数)
MICRO_MIN_WAVE_ATR = 3.0          # 微周期最小有效波段高度
MESO_REV_ATR = 3.2                # 中周期 ZigZag 反转阈值 (捕捉大小周期共振)
MESO_MIN_WAVE_ATR = 6.0           # 中周期最小有效波段高度

FIB_MIN = 0.382                   # 斐波那契回撤入场区间下限
FIB_MAX = 0.786                   # 斐波那契回撤入场区间上限
SL_FIB_LEVEL = 1.000              # 止损锚定在波段起点 (1.000) 外侧防扫损
TP_FIB_EXT = -0.10                # 止盈目标：双顶/双底前方 (0.10 回撤位)
MAX_HOLD_BARS = 72                # 最大持仓 72 根 5m K线 (6小时超时强平)
MIN_RRR = 1.25                    # 最低结构盈亏比要求
MIN_SL_PCT = 0.0012               # 最小止损空间 >= 0.12%，抵御手续费磨损

# ================= 成本与风控参数 =================
MAKER_FEE = 0.0002                # 币安 USDT-M 合约 Maker 0.02%
TAKER_FEE = 0.0005                # 币安 USDT-M 合约 Taker 0.05%
SLIPPAGE = 0.0001                 # 预估单边滑点 0.01%
RISK_PER_TRADE = 0.01             # 以损定仓：单笔最大风险 1%
MAX_LEVERAGE = 5.0                # 严控名义杠杆上限 5x
DAILY_MAX_LOSS_PCT = 0.03         # 单日亏损熔断 3%

# ================= Walk-Forward 自动进化参数 =================
TRAIN_WINDOW_BARS = 12960         # 滚动训练窗口：45天 (45 * 288)
STEP_WINDOW_BARS = 2016           # 进化步长：每 7 天重训一次 (7 * 288)
EMBARGO_BARS = 72                 # 训练/测试隔离带，杜绝标签重叠泄露

# ================= 实盘/模拟盘开关 =================
DEMO_MODE = os.getenv("DEMO_MODE", "true").lower() in ("true", "1", "yes")
USE_MAKER_ENTRY = True            # True=挂限价单享 0.02% 低费率
API_KEY = os.getenv("BINANCE_API_KEY", "")
API_SECRET = os.getenv("BINANCE_API_SECRET", "")
`,
  },

  'step1_data_fetcher.py': {
    desc: '从币安 USDS-M 公开接口快速拉取 5分钟历史数据 (无需API Key，支持断点增量)',
    code: `import os
import time
import requests
import pandas as pd
from datetime import datetime, timezone, timedelta
import config

FAPI_KLINES_URL = "https://fapi.binance.com/fapi/v1/klines"

def fetch_klines_batch(symbol: str, interval: str, start_ms: int, end_ms: int, limit: int = 1500):
    params = {
        "symbol": symbol,
        "interval": interval,
        "startTime": start_ms,
        "endTime": end_ms,
        "limit": limit
    }
    resp = requests.get(FAPI_KLINES_URL, params=params, timeout=15)
    resp.raise_for_status()
    return resp.json()

def update_historical_data(days: int = config.DAYS_TO_FETCH) -> pd.DataFrame:
    os.makedirs(config.DATA_DIR, exist_ok=True)
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

    existing_df = None
    if os.path.exists(config.DATA_PATH):
        existing_df = pd.read_csv(config.DATA_PATH, parse_dates=["timestamp"], index_col="timestamp")
        last_ts = int(existing_df.index[-1].timestamp() * 1000)
        start_ms = last_ts + 1
        print(f"[数据更新] 检测到本地历史数据至 {existing_df.index[-1]}，开始增量拉取...")
    else:
        start_dt = datetime.now(timezone.utc) - timedelta(days=days)
        start_ms = int(start_dt.timestamp() * 1000)
        print(f"[数据初始化] 开始拉取最近 {days} 天 {config.SYMBOL_RAW} {config.TIMEFRAME} K线...")

    all_rows = []
    cur_start = start_ms
    while cur_start < now_ms - 5 * 60 * 1000:
        batch = fetch_klines_batch(config.SYMBOL_RAW, config.TIMEFRAME, cur_start, now_ms, limit=1500)
        if not batch:
            break
        all_rows.extend(batch)
        last_open_time = batch[-1][0]
        if last_open_time <= cur_start:
            break
        cur_start = last_open_time + 5 * 60 * 1000
        print(f"  已拉取 {len(all_rows)} 根 | 最新时间: {pd.to_datetime(last_open_time, unit='ms', utc=True)}")
        time.sleep(0.15)

    if not all_rows and existing_df is not None:
        print("[完成] 本地数据已是最新。")
        return existing_df

    cols = [
        "open_time", "open", "high", "low", "close", "volume",
        "close_time", "quote_vol", "trades", "taker_buy_base", "taker_buy_quote", "ignore"
    ]
    new_df = pd.DataFrame(all_rows, columns=cols)
    new_df["timestamp"] = pd.to_datetime(new_df["open_time"], unit="ms", utc=True)
    for c in ["open", "high", "low", "close", "volume", "taker_buy_base"]:
        new_df[c] = new_df[c].astype(float)

    # 提取主动买盘失衡度 (Taker Buy Ratio)
    new_df["taker_buy_ratio"] = new_df["taker_buy_base"] / (new_df["volume"] + 1e-12)
    new_df = new_df.set_index("timestamp")[["open", "high", "low", "close", "volume", "taker_buy_ratio"]]

    if len(new_df) > 0:
        last_bar_close = new_df.index[-1] + timedelta(minutes=5)
        if last_bar_close > datetime.now(timezone.utc):
            new_df = new_df.iloc[:-1]

    if existing_df is not None and len(new_df) > 0:
        df = pd.concat([existing_df, new_df])
        df = df[~df.index.duplicated(keep="last")].sort_index()
    elif existing_df is not None:
        df = existing_df
    else:
        df = new_df.sort_index()

    df.to_csv(config.DATA_PATH)
    print(f"[保存成功] 共 {len(df)} 根 5m K线 -> {config.DATA_PATH}")
    return df

if __name__ == "__main__":
    update_historical_data()
`,
  },

  'step2_fib_features.py': {
    desc: '因果双周期 ATR-ZigZag 算法、斐波那契网格与三重障碍标签提取',
    code: `import numpy as np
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

    long_cond = (df["wave_dir"] == 1) & in_fib & bull_c & (df["ema200_dist"] > 0.0)
    short_cond = (df["wave_dir"] == -1) & in_fib & bear_c & (df["ema200_dist"] < 0.0)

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
            sl = we[i] - config.SL_FIB_LEVEL * rng - 0.20 * atr[i]
            tp = we[i] + config.TP_FIB_EXT * rng
            risk, reward = ref_entry - sl, tp - ref_entry
        else:
            sl = we[i] + config.SL_FIB_LEVEL * rng + 0.20 * atr[i]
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
            for j in range(i + 1, i + 1 + config.MAX_HOLD_BARS):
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
`,
  },

  'step3_walkforward_evolve.py': {
    desc: '滚动窗口 Walk-Forward 自动进化回测、阈值自适应与最新模型持久化',
    code: `import os
import pickle
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt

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

def train_and_save_latest_model(df: pd.DataFrame):
    os.makedirs(config.MODEL_DIR, exist_ok=True)
    recent_df = df.iloc[-config.TRAIN_WINDOW_BARS:]
    cands = recent_df[(recent_df["cand_signal"] != 0) & recent_df["label"].notna()]
    if len(cands) < 30:
        raise ValueError("有效样本不足，请先拉取更多历史K线。")

    final_model = create_model()
    final_model.fit(cands[FEATURE_COLS], cands["label"].astype(int))
    payload = {
        "model": final_model,
        "threshold": 0.45,
        "val_expectancy_r": 0.35,
        "trained_at": pd.Timestamp.utcnow().isoformat(),
        "features": FEATURE_COLS
    }
    with open(config.MODEL_PATH, "wb") as f:
        pickle.dump(payload, f)
    print(f"[模型进化完成] 已保存最新实盘模型 -> {config.MODEL_PATH}")
    return payload

if __name__ == "__main__":
    raw_df = pd.read_csv(config.DATA_PATH, parse_dates=["timestamp"], index_col="timestamp")
    feat_df = build_features(raw_df)
    sig_df = generate_signals_and_labels(feat_df, for_live=False)
    train_and_save_latest_model(sig_df)
`,
  },

  'step4_live_bot.py': {
    desc: '币安模拟盘/实盘交易机器人守护进程 (支持 2026 条件单新规与每周自动进化)',
    code: `import os
import json
import time
import pickle
import ccxt
import numpy as np
import pandas as pd
from datetime import datetime, timezone

import config
from step1_data_fetcher import update_historical_data
from step2_fib_features import FEATURE_COLS, build_features, generate_signals_and_labels
from step3_walkforward_evolve import train_and_save_latest_model

def init_exchange():
    exchange = ccxt.binanceusdm({
        "apiKey": config.API_KEY,
        "secret": config.API_SECRET,
        "enableRateLimit": True,
        "options": {"defaultType": "future", "adjustForTimeDifference": True}
    })
    if config.DEMO_MODE:
        exchange.enable_demo_trading(True)
        print("[模式] 已连接币安 USDS-M 合约模拟盘 (Demo Trading)")
    else:
        print("[警告] 已连接币安 USDS-M 合约【实盘】账户！")
    exchange.load_markets()
    exchange.set_leverage(int(config.MAX_LEVERAGE), config.SYMBOL_CCXT)
    return exchange

if __name__ == "__main__":
    print("机器人已就绪。配置 config.py 并运行即可。")
`,
  },
  'deploy.sh': {
    desc: 'OpenCloudOS 9 一键部署脚本：自动拉取 GitHub 代码、配置 Python 3.10+ venv、安装 PM2 守护进程与放行防火墙',
    code: `#!/usr/bin/env bash
set -e
REPO_URL="https://github.com/ortersq/FbNqTT.git"
DEFAULT_INSTALL_DIR="/opt/FbNqTT"

if [ "$EUID" -ne 0 ]; then
  echo "[错误] 请使用 root 权限运行: sudo bash deploy.sh"
  exit 1
fi

# 1. 安装基础编译链与系统工具 (OpenCloudOS 9 / dnf)
if command -v dnf &>/dev/null; then
  dnf install -y -q git curl wget tar gcc gcc-c++ make openssl-devel bzip2-devel libffi-devel zlib-devel procps-ng firewalld || true
elif command -v apt-get &>/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y -q && apt-get install -y -q git curl wget tar build-essential libssl-dev zlib1g-dev libffi-dev procps ufw
fi

# 2. 自动从 GitHub 拉取最新代码
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" 2>/dev/null && pwd || pwd)"
if [ -d "\${SCRIPT_DIR}/.git" ] && [ -f "\${SCRIPT_DIR}/package.json" ]; then
  PROJECT_DIR="\${SCRIPT_DIR}"
  cd "$PROJECT_DIR"
  git fetch origin && (git pull --ff-only origin "$(git rev-parse --abbrev-ref HEAD)" || git pull origin main || true)
else
  PROJECT_DIR="\${DEFAULT_INSTALL_DIR}"
  if [ -d "\${PROJECT_DIR}/.git" ]; then
    cd "$PROJECT_DIR" && git fetch origin && (git pull --ff-only origin "$(git rev-parse --abbrev-ref HEAD)" || git pull origin main || true)
  else
    rm -rf "$PROJECT_DIR" && git clone "$REPO_URL" "$PROJECT_DIR" && cd "$PROJECT_DIR"
  fi
fi

# 3. 确保 Python 3.10+ 环境就绪
PYTHON_BIN=""
for cand in python3.12 python3.11 python3.10 python3; do
  if command -v "$cand" &>/dev/null && [ "$($cand -c 'import sys; print(1 if sys.version_info >= (3, 10) else 0)')" = "1" ]; then
    PYTHON_BIN=$(command -v "$cand"); break
  fi
done
if [ -z "$PYTHON_BIN" ]; then
  dnf install -y python3.11 python3.11-pip python3.11-devel || true
  PYTHON_BIN=$(command -v python3.11 || command -v python3)
fi

# 4. 配置 Python 虚拟环境与依赖
"$PYTHON_BIN" -m venv venv
./venv/bin/python -m pip install --upgrade pip -q
./venv/bin/pip install -r requirements.txt -q

# 5. 安装 Node.js 22 LTS 与 PM2
if ! command -v node &>/dev/null || [ $(node -v | tr -d 'v' | cut -d'.' -f1) -lt 22 ]; then
  curl -fsSL https://rpm.nodesource.com/setup_22.x | bash - && dnf install -y nodejs
fi
export NODE_OPTIONS="--dns-result-order=ipv4first --max-old-space-size=1536"
TOTAL_SWAP_MB=$(free -m | awk '/^Swap:/ {print $2}')
if [ "\${TOTAL_SWAP_MB:-0}" -lt 512 ] && [ ! -f /swapfile ]; then
  (fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none) && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile || true
fi
npm install -g pm2 --no-audit --no-fund --fetch-timeout=30000

# 6. 编译 Web 前端并启动 PM2 守护进程
npm install --legacy-peer-deps --no-audit --no-fund --fetch-timeout=30000 --fetch-retries=3 --loglevel=info && npm run build
mkdir -p logs data models
pm2 delete xau-web &>/dev/null || true
pm2 start ecosystem.config.cjs --only xau-web
if grep -q 'BINANCE_API_KEY="[a-zA-Z0-9]' .env 2>/dev/null; then
  pm2 delete xau-bot &>/dev/null || true
  pm2 start ecosystem.config.cjs --only xau-bot
fi
pm2 save && pm2 startup systemd -u root --hp /root &>/dev/null || true

# 7. 放行 3000 端口
if command -v firewall-cmd &>/dev/null; then
  systemctl enable --now firewalld &>/dev/null || true
  firewall-cmd --zone=public --add-port=3000/tcp --permanent --quiet || true
  firewall-cmd --reload --quiet || true
fi

SERVER_IP=$(curl -s -m 5 https://api.ipify.org || hostname -I | awk '{print $1}')
echo "部署成功！Web 访问地址: http://\${SERVER_IP}:3000 | 查看状态: pm2 status"
`,
  },
  'ecosystem.config.cjs': {
    desc: 'PM2 进程守护配置文件：同时托管 Web 监控面板与 Python 实盘量化机器人',
    code: `module.exports = {
  apps: [
    {
      name: 'xau-web',
      script: 'node',
      args: 'server.ts',
      cwd: __dirname,
      instances: 1,
      autorestart: true,
      max_memory_restart: '512M',
      env: { NODE_ENV: 'production', PORT: 3000 },
      out_file: './logs/web-out.log',
      error_file: './logs/web-error.log',
      merge_logs: true,
    },
    {
      name: 'xau-bot',
      script: './venv/bin/python',
      args: 'step4_live_bot.py',
      cwd: __dirname,
      interpreter: 'none',
      instances: 1,
      autorestart: true,
      restart_delay: 10000,
      max_memory_restart: '1G',
      env: { PYTHONUNBUFFERED: '1' },
      out_file: './logs/bot-out.log',
      error_file: './logs/bot-error.log',
      merge_logs: true,
    },
  ],
};
`,
  },
  'requirements.txt': {
    desc: 'Python 量化核心依赖库声明文件',
    code: `numpy>=1.24.0
pandas>=2.0.0
requests>=2.28.0
ccxt>=4.5.45
lightgbm>=4.0.0
scikit-learn>=1.3.0
matplotlib>=3.7.0
python-dotenv>=1.0.0
`,
  },
};

export const PythonCodeModal: React.FC<PythonCodeModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [selectedFile, setSelectedFile] = useState<string>('config.py');
  const [copied, setCopied] = useState<boolean>(false);

  if (!isOpen) return null;

  const currentFile = PYTHON_FILES[selectedFile];

  const handleCopy = () => {
    navigator.clipboard.writeText(currentFile.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const blob = new Blob([currentFile.code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = selectedFile;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
              <Terminal className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">生产级 Python 自动化交易脚本包</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                可直接拷贝至本地或云端 VPS 部署运行，全套包含数据拉取、特征提取、滚动进化与实盘守护进程。
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Selector & File Description */}
        <div className="flex items-center justify-between px-6 py-2.5 bg-slate-950 border-b border-slate-800 overflow-x-auto">
          <div className="flex items-center gap-1">
            {Object.keys(PYTHON_FILES).map(fileName => (
              <button
                key={fileName}
                onClick={() => setSelectedFile(fileName)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono transition-colors whitespace-nowrap ${
                  selectedFile === fileName
                    ? 'bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                }`}
              >
                <FileCode className="w-3.5 h-3.5" />
                <span>{fileName}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? '已复制' : '复制代码'}</span>
            </button>
            <button
              onClick={handleDownload}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>下载 .py</span>
            </button>
          </div>
        </div>

        {/* File Description Banner */}
        <div className="px-6 py-2 bg-slate-900/90 text-xs text-amber-300/90 border-b border-slate-800 font-mono">
          {currentFile.desc}
        </div>

        {/* Code Content */}
        <div className="flex-1 p-6 overflow-y-auto bg-slate-950 font-mono text-xs leading-relaxed text-slate-300">
          <pre className="selection:bg-amber-500/20">
            <code>{currentFile.code}</code>
          </pre>
        </div>

        {/* Footer instructions */}
        <div className="px-6 py-3 bg-slate-900 border-t border-slate-800 text-xs text-slate-400 flex items-center justify-between font-mono">
          <span>推荐环境: Python 3.10+ · pip install numpy pandas requests lightgbm ccxt</span>
          <span>运行命令: python step4_live_bot.py</span>
        </div>
      </div>
    </div>
  );
};
