import os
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
        "limit": limit,
    }
    headers = {}
    if config.API_KEY:
        headers["X-MBX-APIKEY"] = config.API_KEY

    resp = requests.get(FAPI_KLINES_URL, params=params, headers=headers, timeout=15)
    resp.raise_for_status()
    return resp.json()


def update_historical_data(days: int = config.DAYS_TO_FETCH, symbol: str = config.SYMBOL_RAW) -> pd.DataFrame:
    norm_symbol = config.normalize_symbol(symbol) or config.SYMBOL_RAW
    data_path = config.get_data_path(norm_symbol)
    os.makedirs(config.DATA_DIR, exist_ok=True)
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)

    existing_df = None
    if os.path.exists(data_path):
        try:
            existing_df = pd.read_csv(data_path, parse_dates=["timestamp"], index_col="timestamp")
            last_ts = int(existing_df.index[-1].timestamp() * 1000)
            start_ms = last_ts + 1
            print(f"[{norm_symbol} 数据更新] 检测到本地历史数据至 {existing_df.index[-1]}，开始增量同步...")
        except Exception as e:
            print(f"[{norm_symbol} 数据检查] 读取现有数据失败，将重新全量拉取: {e}")
            existing_df = None
            start_dt = datetime.now(timezone.utc) - timedelta(days=days)
            start_ms = int(start_dt.timestamp() * 1000)
    else:
        start_dt = datetime.now(timezone.utc) - timedelta(days=days)
        start_ms = int(start_dt.timestamp() * 1000)
        print(f"[{norm_symbol} 数据初始化] 开始拉取最近 {days} 天 {norm_symbol} {config.TIMEFRAME} K线...")

    all_rows = []
    cur_start = start_ms
    while cur_start < now_ms - 5 * 60 * 1000:
        try:
            batch = fetch_klines_batch(norm_symbol, config.TIMEFRAME, cur_start, now_ms, limit=1500)
            if not batch:
                break
            all_rows.extend(batch)
            last_open_time = batch[-1][0]
            if last_open_time <= cur_start:
                break
            cur_start = last_open_time + 5 * 60 * 1000
            print(f"  [{norm_symbol}] 已拉取 {len(all_rows)} 根 | 最新时间: {pd.to_datetime(last_open_time, unit='ms', utc=True)}")
            time.sleep(0.35)
        except Exception as err:
            err_msg = str(err)
            print(f"  [{norm_symbol}] 拉取批次遇到异常，中止本轮拉取: {err_msg}")
            if "418" in err_msg or "429" in err_msg or "-1003" in err_msg:
                time.sleep(10.0)
            else:
                time.sleep(2.0)
            break

    if not all_rows and existing_df is not None:
        print(f"[{norm_symbol} 完成] 本地数据已是最新。")
        return existing_df

    if not all_rows and existing_df is None:
        print(f"[{norm_symbol} 警告] 无法拉取到K线数据，请检查网络连接或标的符号。")
        return pd.DataFrame()

    cols = [
        "open_time", "open", "high", "low", "close", "volume",
        "close_time", "quote_vol", "trades", "taker_buy_base", "taker_buy_quote", "ignore",
    ]
    new_df = pd.DataFrame(all_rows, columns=cols)
    new_df["timestamp"] = pd.to_datetime(new_df["open_time"], unit="ms", utc=True)
    for c in ["open", "high", "low", "close", "volume", "taker_buy_base"]:
        new_df[c] = new_df[c].astype(float)

    # 计算主动买盘失衡度 (Taker Buy Ratio)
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

    max_rows = max(60000, int(days * 288) + 2000)
    if len(df) > max_rows:
        df = df.iloc[-max_rows:]

    df.to_csv(data_path)
    print(f"[{norm_symbol} 保存成功] 共 {len(df)} 根 5m 真实K线 -> {data_path}")
    return df


if __name__ == "__main__":
    active_symbols = config.load_active_symbols()
    print(f"[多币种数据同步] 当前配置监控标的: {', '.join(active_symbols)}")
    for sym in active_symbols:
        update_historical_data(symbol=sym)
