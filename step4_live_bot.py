import os
import re
import sys
import json
import time
import pickle
import subprocess
from collections import deque
from datetime import datetime, timezone

import ccxt
import requests
import numpy as np
import pandas as pd

try:
    import websocket
except ImportError:
    print("[依赖补齐] 正在自动安装 websocket-client ...")
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "websocket-client"])
    import websocket

import config
from step1_data_fetcher import update_historical_data
from step2_fib_features import FEATURE_COLS, build_features, generate_signals_and_labels
from step3_walkforward_evolve import train_and_save_latest_model

WS_FAPI_URL = f"wss://fstream.binance.com/ws/{config.SYMBOL_RAW.lower()}@kline_{config.TIMEFRAME}"
REST_FAPI_KLINES = "https://fapi.binance.com/fapi/v1/klines"


def extract_ban_wait_seconds(err_msg: str) -> int:
    """从币安 -1003 / 418 报错中解析解封时间戳，避免在封禁期内继续发请求导致封禁加倍"""
    match = re.search(r"banned until (\d+)", err_msg)
    if match:
        ban_until_ms = int(match.group(1))
        now_ms = int(time.time() * 1000)
        return max(60, int((ban_until_ms - now_ms) / 1000) + 15)
    if "418" in err_msg or "-1003" in err_msg or "Way too many requests" in err_msg:
        return 300
    if "429" in err_msg or "RateLimit" in err_msg or "Too many requests" in err_msg:
        return 120
    return 0


def sleep_with_interrupt(seconds: int):
    remaining = max(1, int(seconds))
    while remaining > 0:
        step = min(30, remaining)
        time.sleep(step)
        remaining -= step


def init_exchange():
    """初始化币安 USDS-M 永续合约 CCXT 客户端"""
    if not config.API_KEY or not config.API_SECRET:
        print("[错误] 未配置 BINANCE_API_KEY 或 BINANCE_API_SECRET，请在 .env 中设置后重试。")
        sys.exit(1)

    exchange_params = {
        "apiKey": config.API_KEY,
        "secret": config.API_SECRET,
        "enableRateLimit": True,
        "options": {
            "defaultType": "future",
            "adjustForTimeDifference": True,
        },
    }

    exchange = ccxt.binanceusdm(exchange_params)

    if config.DEMO_MODE:
        if hasattr(exchange, "enable_demo_trading"):
            exchange.enable_demo_trading(True)
            print("=" * 60)
            print("[启动] 当前运行于: 币安 USDS-M 合约【模拟盘 (Demo Trading)】")
            print("=" * 60)
        else:
            exchange.set_sandbox_mode(True)
            print("=" * 60)
            print("[启动] 当前运行于: 币安 USDS-M 合约【模拟盘 (Sandbox)】")
            print("=" * 60)
    else:
        print("=" * 60)
        print("[警告] 当前运行于: 币安 USDS-M 合约【真实实盘】！")
        print("=" * 60)

    while True:
        try:
            exchange.load_markets()
            print(f"[市场信息] 标的: {config.SYMBOL_CCXT} 已成功加载")
            break
        except Exception as e:
            err_str = str(e)
            ban_wait = extract_ban_wait_seconds(err_str)
            if ban_wait > 0:
                wake_dt = datetime.fromtimestamp(time.time() + ban_wait, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
                print(f"[限流保护] 币安 REST 接口处于冷却期，休眠 {ban_wait} 秒（预计 {wake_dt} 自动恢复）...")
                sleep_with_interrupt(ban_wait)
            else:
                print(f"[连接异常] 加载市场失败: {e}，30秒后重试...")
                sleep_with_interrupt(30)

    try:
        exchange.set_leverage(int(config.MAX_LEVERAGE), config.SYMBOL_CCXT)
        print(f"[杠杆设置] 标的杠杆已设为: {config.MAX_LEVERAGE}x")
    except Exception as e:
        print(f"[杠杆设置提示] {e}")

    return exchange


def load_or_train_model():
    """加载最新持久化模型，若不存在则进行首次训练"""
    if os.path.exists(config.MODEL_PATH):
        try:
            with open(config.MODEL_PATH, "rb") as f:
                payload = pickle.load(f)
            print(f"[模型加载] 成功加载自适应模型 (训练于: {payload.get('trained_at')}) | 门槛: {payload.get('threshold'):.2f}")
            return payload
        except Exception as e:
            print(f"[模型加载异常] {e}，将重新训练...")

    print("[模型初训] 未找到模型文件，开始拉取数据并初训...")
    raw_df = update_historical_data()
    feat_df = build_features(raw_df)
    sig_df = generate_signals_and_labels(feat_df, for_live=False)
    return train_and_save_latest_model(sig_df)


def seed_kline_buffer(limit: int = 650) -> deque:
    """启动时一次性种子化历史 K 线缓存（后续全部通过 WebSocket 零限流推送更新）"""
    bars = deque(maxlen=800)

    # 1. 若本地 CSV 存在，先读入末尾数据作底座（零 REST 请求）
    if os.path.exists(config.DATA_PATH):
        try:
            csv_df = pd.read_csv(config.DATA_PATH, parse_dates=["timestamp"], index_col="timestamp").tail(limit)
            for ts, row in csv_df.iterrows():
                bars.append({
                    "ts": int(ts.timestamp() * 1000),
                    "open": float(row["open"]),
                    "high": float(row["high"]),
                    "low": float(row["low"]),
                    "close": float(row["close"]),
                    "volume": float(row["volume"]),
                    "taker_buy_ratio": float(row.get("taker_buy_ratio", 0.5)),
                })
        except Exception:
            bars.clear()

    # 2. 用一次轻量化公开 REST 请求补齐最新 650 根已收盘 K 线（仅启动或断线重连时调用一次）
    try:
        resp = requests.get(
            REST_FAPI_KLINES,
            params={"symbol": config.SYMBOL_RAW, "interval": config.TIMEFRAME, "limit": limit},
            timeout=15,
        )
        if resp.status_code == 200:
            raw = resp.json()
            now_ms = int(time.time() * 1000)
            merged = {b["ts"]: b for b in bars}
            for item in raw:
                open_ts = int(item[0])
                if open_ts + 5 * 60 * 1000 > now_ms:
                    continue  # 跳过尚未收盘的当前 K 线
                vol = float(item[5])
                taker_base = float(item[9]) if len(item) > 9 else 0.0
                tbr = min(1.0, max(0.0, taker_base / vol)) if vol > 0 else 0.5
                merged[open_ts] = {
                    "ts": open_ts,
                    "open": float(item[1]),
                    "high": float(item[2]),
                    "low": float(item[3]),
                    "close": float(item[4]),
                    "volume": vol,
                    "taker_buy_ratio": tbr,
                }
            sorted_keys = sorted(merged.keys())[-800:]
            bars = deque((merged[k] for k in sorted_keys), maxlen=800)
            print(f"[预热完成] 已初始化 {len(bars)} 根 5m 已收盘 K 线，后续由 WebSocket 实时接管。")
        else:
            ban_wait = extract_ban_wait_seconds(f"{resp.status_code} {resp.text}")
            print(f"[预热提示] REST 返回 {resp.status_code}，已加载本地缓存 {len(bars)} 根；后续由 WebSocket 实时补齐 (冷却提示: {ban_wait}s)")
    except Exception as e:
        print(f"[预热提示] 补齐最新历史失败 ({e})，将依赖本地缓存 {len(bars)} 根 + WebSocket 接管。")

    return bars


def get_account_balance(exchange):
    try:
        balance = exchange.fetch_balance()
        usdt_info = balance.get("USDT", {})
        total_equity = float(usdt_info.get("total", 0.0) or 0.0)
        free_margin = float(usdt_info.get("free", 0.0) or 0.0)
        return total_equity, free_margin
    except Exception as e:
        print(f"[余额查询异常] {e}")
        return 0.0, 0.0


def check_open_position(exchange):
    try:
        positions = exchange.fetch_positions([config.SYMBOL_CCXT])
        for pos in positions:
            contracts = float(pos.get("contracts", 0.0) or 0.0)
            if abs(contracts) > 0.0001:
                return {
                    "has_pos": True,
                    "side": pos.get("side"),
                    "contracts": contracts,
                    "entry_price": float(pos.get("entryPrice", 0.0) or 0.0),
                    "pnl": float(pos.get("unrealizedPnl", 0.0) or 0.0),
                }
        return {"has_pos": False}
    except Exception as e:
        err_str = str(e)
        if extract_ban_wait_seconds(err_str) > 0:
            raise
        print(f"[持仓查询异常] {e}")
        return {"has_pos": False, "error": True}


def run_live_bot():
    print("=" * 60)
    print("币安 XAUUSDT 5分钟斐波那契自适应实盘守护进程启动 (WebSocket 零封禁架构)")
    print(f"行情通道: {WS_FAPI_URL}")
    print(f"止损锚定: {config.SL_FIB_LEVEL} | 止盈扩展: {config.TP_FIB_EXT} | 单笔风险: {config.RISK_PER_TRADE * 100}%")
    print("=" * 60)

    exchange = init_exchange()
    model_payload = load_or_train_model()
    kline_buffer = seed_kline_buffer(limit=650)

    state = {
        "model_payload": model_payload,
        "last_processed_ts": kline_buffer[-1]["ts"] if len(kline_buffer) > 0 else 0,
        "last_retrain_time": datetime.now(timezone.utc),
        "had_open_position": True,  # 启动后首次空仓清理历史残留孤立单
        "rest_ban_until": 0.0,
    }

    def handle_closed_bar(closed_bar: dict):
        nonlocal kline_buffer
        bar_ts = closed_bar["ts"]
        if bar_ts <= state["last_processed_ts"]:
            return
        state["last_processed_ts"] = bar_ts

        # 更新本地滚动窗口
        if len(kline_buffer) > 0 and kline_buffer[-1]["ts"] == bar_ts:
            kline_buffer[-1] = closed_bar
        else:
            kline_buffer.append(closed_bar)

        now = datetime.now(timezone.utc)
        dt_str = datetime.fromtimestamp(bar_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        print(
            f"\n[WS 5m 收盘] {dt_str} | 收盘价: {closed_bar['close']} | "
            f"成交量: {closed_bar['volume']:.3f} | 买盘率: {closed_bar['taker_buy_ratio'] * 100:.1f}%"
        )

        # 若仍处于历史 REST 封禁冷却期，跳过私有接口交易检查但继续收集 K 线
        if time.time() < state["rest_ban_until"]:
            remain = int(state["rest_ban_until"] - time.time())
            print(f"  [冷却等待] 币安 REST 限流冷却中（剩余 {remain}s），WebSocket 持续记录行情中...")
            return

        # 每周自动滚动进化
        if (now - state["last_retrain_time"]).total_seconds() > config.STEP_WINDOW_BARS * 5 * 60:
            print("  [自动进化周期触发] 开始执行每周模型滚动重新校准...")
            try:
                raw_df = update_historical_data()
                if len(raw_df) > 100:
                    feat_df = build_features(raw_df)
                    sig_df = generate_signals_and_labels(feat_df, for_live=False)
                    state["model_payload"] = train_and_save_latest_model(sig_df)
                    state["last_retrain_time"] = now
                    print("  [自动进化完成] 策略已自适应最新市场波动态势！")
            except Exception as retrain_err:
                print(f"  [自动进化异常] {retrain_err}")

        if len(kline_buffer) < 220:
            print(f"  [缓存预热中] 当前缓存 {len(kline_buffer)}/220 根 K 线，等待积累后开始信号扫描...")
            return

        # 本地纯内存特征与信号计算（毫秒级，零网络消耗）
        df_live = pd.DataFrame(list(kline_buffer))
        df_live["timestamp"] = pd.to_datetime(df_live["ts"], unit="ms", utc=True)
        df_live = df_live.set_index("timestamp")[["open", "high", "low", "close", "volume", "taker_buy_ratio"]]

        feat_df = build_features(df_live)
        sig_df = generate_signals_and_labels(feat_df, for_live=True)

        last_row = sig_df.iloc[-1]
        cand_sig = int(last_row["cand_signal"])
        fib_r = last_row["fib_ratio"]
        wave_d = int(last_row["wave_dir"])

        wave_info = "多头回踩" if wave_d == 1 else "空头反弹" if wave_d == -1 else "震荡无波段"
        fib_str = f"{fib_r:.3f}" if pd.notna(fib_r) else "无有效回撤"
        print(f"  波段形态: {wave_info} | 回撤比率: {fib_str} | 候选信号: {cand_sig}")

        try:
            pos_info = check_open_position(exchange)
        except Exception as pos_err:
            ban_wait = extract_ban_wait_seconds(str(pos_err))
            if ban_wait > 0:
                state["rest_ban_until"] = time.time() + ban_wait
                print(f"  [限流保护] 私有接口冷却 {ban_wait}s，期间暂停交易接口但保持 WS 监听。")
            return

        if pos_info.get("error"):
            return

        if pos_info["has_pos"]:
            state["had_open_position"] = True
            print(f"  当前持仓状态: {pos_info['side']} {pos_info['contracts']} XAU (未实现盈亏: {pos_info['pnl']:.2f} USDT)")
            return

        if state["had_open_position"]:
            try:
                exchange.cancel_all_orders(config.SYMBOL_CCXT)
                print("  [挂单清理] 已清空平仓后残留条件单")
            except Exception:
                pass
            state["had_open_position"] = False

        if cand_sig != 0:
            payload = state["model_payload"]
            model = payload["model"]
            th = payload["threshold"]
            x_input = last_row[FEATURE_COLS].values.reshape(1, -1)
            ml_prob = float(model.predict_proba(x_input)[0, 1])

            print(f"  >>> 触发斐波那契候选形态！AI 预测正期望概率: {ml_prob * 100:.1f}% (系统准入门槛: {th * 100:.1f}%)")

            if ml_prob >= th:
                print("  >>> 【AI 审批通过】满足自适应进化门槛，准备执行挂单！")
                total_equity, _free_margin = get_account_balance(exchange)
                entry_price = float(last_row["close"])
                sl_price = float(last_row["sl_price"])
                tp_price = float(last_row["tp_price"])
                risk_per_trade = total_equity * config.RISK_PER_TRADE
                risk_distance = abs(entry_price - sl_price)

                if risk_distance > 0 and total_equity > 0:
                    qty = risk_per_trade / risk_distance
                    max_qty = (total_equity * config.MAX_LEVERAGE) / entry_price
                    final_qty = round(min(qty, max_qty), 3)

                    if final_qty <= 0 or final_qty * entry_price < 5.0:
                        print(f"  [风控跳过] 计算仓位名义价值过小 ({final_qty * entry_price:.2f} USDT < 5 USDT)")
                        return

                    side = "buy" if cand_sig == 1 else "sell"
                    opposite_side = "sell" if cand_sig == 1 else "buy"
                    print(f"  下单计划: {side.upper()} {final_qty} XAU @ 限价 ${entry_price} | 止损: ${sl_price} | 止盈: ${tp_price}")

                    try:
                        order = exchange.create_order(
                            symbol=config.SYMBOL_CCXT,
                            type="limit",
                            side=side,
                            amount=final_qty,
                            price=entry_price,
                            params={"timeInForce": "GTC"},
                        )
                        order_id = order["id"]
                        print(f"  [挂单成功] 入场委托 ID: {order_id}，等待成交确认...")

                        filled_qty = 0.0
                        for _ in range(12):
                            time.sleep(5)
                            fetched = exchange.fetch_order(order_id, config.SYMBOL_CCXT)
                            filled_qty = float(fetched.get("filled", 0.0) or 0.0)
                            if fetched.get("status") == "closed" or filled_qty >= final_qty * 0.99:
                                break

                        if filled_qty <= 0:
                            print(f"  [超时撤单] 入场限价单 60 秒未成交，撤销挂单 {order_id} 避免追高。")
                            try:
                                exchange.cancel_order(order_id, config.SYMBOL_CCXT)
                            except Exception:
                                pass
                            return

                        try:
                            exchange.cancel_order(order_id, config.SYMBOL_CCXT)
                        except Exception:
                            pass
                        protect_qty = round(filled_qty, 3)
                        state["had_open_position"] = True

                        sl_order = exchange.create_order(
                            symbol=config.SYMBOL_CCXT,
                            type="STOP_MARKET",
                            side=opposite_side,
                            amount=protect_qty,
                            params={"stopPrice": sl_price, "reduceOnly": True},
                        )
                        print(f"  [止损保护生效] 数量: {protect_qty} XAU | 止损条件单 ID: {sl_order['id']} @ ${sl_price}")

                        tp_order = exchange.create_order(
                            symbol=config.SYMBOL_CCXT,
                            type="TAKE_PROFIT_MARKET",
                            side=opposite_side,
                            amount=protect_qty,
                            params={"stopPrice": tp_price, "reduceOnly": True},
                        )
                        print(f"  [止盈目标生效] 数量: {protect_qty} XAU | 止盈条件单 ID: {tp_order['id']} @ ${tp_price}")
                    except Exception as order_err:
                        ban_wait = extract_ban_wait_seconds(str(order_err))
                        if ban_wait > 0:
                            state["rest_ban_until"] = time.time() + ban_wait
                        print(f"  [下单执行异常] {order_err}")
            else:
                print("  >>> 【AI 拦截】预测概率低于自适应门槛，成功规避假突破噪音。")

    # 主循环：持久化 WebSocket 订阅与自动断线重连
    while True:
        disconnected_at = time.time()

        def on_open(_ws):
            print(f"[WebSocket 已连接] 实时订阅 {config.SYMBOL_RAW} 5分钟 K 线推送（零 REST 轮询损耗）")

        def on_message(_ws, raw_msg: str):
            try:
                data = json.loads(raw_msg)
                k = data.get("k")
                if not k:
                    return
                if k.get("x") is True:  # 仅当 5 分钟 K 线正式收盘时触发交易引擎
                    vol = float(k["v"])
                    taker_buy = float(k.get("V", 0.0))
                    tbr = min(1.0, max(0.0, taker_buy / vol)) if vol > 0 else 0.5
                    bar = {
                        "ts": int(k["t"]),
                        "open": float(k["o"]),
                        "high": float(k["h"]),
                        "low": float(k["l"]),
                        "close": float(k["c"]),
                        "volume": vol,
                        "taker_buy_ratio": tbr,
                    }
                    handle_closed_bar(bar)
            except Exception as msg_err:
                print(f"[WS 消息处理异常] {msg_err}")

        def on_error(_ws, error):
            print(f"[WebSocket 异常] {error}")

        def on_close(_ws, close_status_code, close_msg):
            print(f"[WebSocket 断开] code={close_status_code} msg={close_msg}，5秒后自动重连...")

        ws_app = websocket.WebSocketApp(
            WS_FAPI_URL,
            on_open=on_open,
            on_message=on_message,
            on_error=on_error,
            on_close=on_close,
        )

        disconnected_at = time.time()
        ws_app.run_forever(ping_interval=25, ping_timeout=10)
        sleep_with_interrupt(5)

        # 若断线超过 5 分钟，仅在重连时用 REST 补齐一次缺失区间
        if time.time() - disconnected_at > 300 and time.time() >= state["rest_ban_until"]:
            kline_buffer = seed_kline_buffer(limit=650)


if __name__ == "__main__":
    run_live_bot()
