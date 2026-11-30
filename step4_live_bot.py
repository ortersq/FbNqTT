import os
import sys
import time
import pickle
import ccxt
import numpy as np
import pandas as pd
from datetime import datetime, timezone, timedelta

import config
from step1_data_fetcher import update_historical_data
from step2_fib_features import FEATURE_COLS, build_features, generate_signals_and_labels
from step3_walkforward_evolve import train_and_save_latest_model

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
        }
    }

    exchange = ccxt.binanceusdm(exchange_params)

    if config.DEMO_MODE:
        exchange.set_sandbox_mode(True)
        print("=" * 60)
        print("[启动] 当前运行于: 币安 USDS-M 合约【模拟盘 (Testnet)】")
        print("=" * 60)
    else:
        print("=" * 60)
        print("[警告] 当前运行于: 币安 USDS-M 合约【真实实盘】！")
        print("=" * 60)

    try:
        exchange.load_markets()
        print(f"[市场信息] 标的: {config.SYMBOL_CCXT} 已成功加载")
    except Exception as e:
        print(f"[连接异常] 加载市场失败: {e}")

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

def get_account_balance(exchange):
    """获取可用 USDT 余额与总权益"""
    try:
        balance = exchange.fetch_balance()
        usdt_info = balance.get("USDT", {})
        total_equity = float(usdt_info.get("total", 0.0) or 0.0)
        free_margin = float(usdt_info.get("free", 0.0) or 0.0)
        return total_equity, free_margin
    except Exception as e:
        print(f"[余额查询异常] {e}")
        return 10000.0, 10000.0

def check_open_position(exchange):
    """检查当前是否有活跃仓位"""
    try:
        positions = exchange.fetch_positions([config.SYMBOL_CCXT])
        for pos in positions:
            contracts = float(pos.get("contracts", 0.0) or 0.0)
            if abs(contracts) > 0.0001:
                side = pos.get("side")
                entry_price = float(pos.get("entryPrice", 0.0) or 0.0)
                unrealized_pnl = float(pos.get("unrealizedPnl", 0.0) or 0.0)
                return {
                    "has_pos": True,
                    "side": side,
                    "contracts": contracts,
                    "entry_price": entry_price,
                    "pnl": unrealized_pnl,
                }
    except Exception as e:
        print(f"[持仓查询异常] {e}")
    return {"has_pos": False}

def run_live_bot():
    print("=" * 60)
    print("币安 XAUUSDT 5分钟斐波那契自适应实盘守护进程启动")
    print(f"服务器环境: 新加坡 | 标的: {config.SYMBOL_RAW} (USDS-M 永续)")
    print(f"止损锚定: {config.SL_FIB_LEVEL} | 止盈锚定: 前高/前低 (0.000) | 单笔风险: {config.RISK_PER_TRADE * 100}%")
    print("=" * 60)

    exchange = init_exchange()
    model_payload = load_or_train_model()
    last_processed_ts = 0
    last_retrain_time = datetime.now(timezone.utc)

    while True:
        try:
            now = datetime.now(timezone.utc)

            # 每周自动滚动进化 (Walk-Forward Online Evolution)
            if (now - last_retrain_time).total_seconds() > config.STEP_WINDOW_BARS * 5 * 60:
                print("\n[自动进化周期触发] 开始执行每周模型滚动重新校准...")
                try:
                    raw_df = update_historical_data()
                    feat_df = build_features(raw_df)
                    sig_df = generate_signals_and_labels(feat_df, for_live=False)
                    model_payload = train_and_save_latest_model(sig_df)
                    last_retrain_time = now
                    print("[自动进化完成] 策略已自适应最新市场波动态势！")
                except Exception as retrain_err:
                    print(f"[自动进化异常] {retrain_err}")

            # 拉取最新 200 根 5分钟K线进行实时特征提取与信号识别
            raw_klines = exchange.fetch_ohlcv(config.SYMBOL_CCXT, timeframe=config.TIMEFRAME, limit=200)
            if not raw_klines or len(raw_klines) < 30:
                time.sleep(5)
                continue

            latest_k = raw_klines[-2]  # 最新刚收盘走完的完整K线
            current_forming_k = raw_klines[-1]  # 当前正在跳动的K线
            bar_ts = latest_k[0]

            if bar_ts > last_processed_ts:
                last_processed_ts = bar_ts
                dt_str = datetime.fromtimestamp(bar_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
                print(f"\n[5m K线收盘] {dt_str} | 收盘价: {latest_k[4]} | 成交量: {latest_k[5]}")

                # 构造实时计算 DataFrame
                cols = ["open", "high", "low", "close", "volume"]
                df_live = pd.DataFrame([k[1:6] for k in raw_klines[:-1]], columns=cols)
                df_live["timestamp"] = [pd.to_datetime(k[0], unit="ms", utc=True) for k in raw_klines[:-1]]
                df_live = df_live.set_index("timestamp")
                df_live["taker_buy_ratio"] = 0.5

                feat_df = build_features(df_live)
                sig_df = generate_signals_and_labels(feat_df, for_live=True)

                last_row = sig_df.iloc[-1]
                cand_sig = int(last_row["cand_signal"])
                fib_r = last_row["fib_ratio"]
                wave_d = int(last_row["wave_dir"])

                # 打印当前斐波那契状态
                wave_info = "多头回踩" if wave_d == 1 else "空头反弹" if wave_d == -1 else "震荡无波段"
                print(f"  波段形态: {wave_info} | 回撤比率: {fib_r:.3f} | 候选信号: {cand_sig}")

                pos_info = check_open_position(exchange)
                if pos_info["has_pos"]:
                    print(f"  当前持仓状态: {pos_info['side']} {pos_info['contracts']} XAU (未实现盈亏: {pos_info['pnl']:.2f} USDT)")
                    time.sleep(10)
                    continue
                else:
                    # 无持仓时清理残留的止盈/止损挂单，杜绝孤立条件单误开仓
                    try:
                        exchange.cancel_all_orders(config.SYMBOL_CCXT)
                    except Exception:
                        pass

                if cand_sig != 0:
                    model = model_payload["model"]
                    th = model_payload["threshold"]
                    x_input = last_row[FEATURE_COLS].values.reshape(1, -1)
                    ml_prob = float(model.predict_proba(x_input)[0, 1])

                    print(f"  >>> 触发斐波那契候选形态！AI 预测正期望概率: {ml_prob * 100:.1f}% (系统准入门槛: {th * 100:.1f}%)")

                    if ml_prob >= th:
                        print("  >>> 【AI 审批通过】满足自适应进化门槛，准备执行挂单！")
                        total_equity, free_margin = get_account_balance(exchange)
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
                                continue

                            side = "buy" if cand_sig == 1 else "sell"
                            opposite_side = "sell" if cand_sig == 1 else "buy"

                            print(f"  下单计划: {side.upper()} {final_qty} XAU @ 限价 ${entry_price} | 止损: ${sl_price} | 止盈: ${tp_price}")

                            try:
                                # 1. 挂入场限价单 (Maker 0.02% 费率)
                                order = exchange.create_order(
                                    symbol=config.SYMBOL_CCXT,
                                    type="limit",
                                    side=side,
                                    amount=final_qty,
                                    price=entry_price,
                                    params={"timeInForce": "GTC"}
                                )
                                order_id = order["id"]
                                print(f"  [挂单成功] 入场委托 ID: {order_id}，等待成交确认...")

                                # 2. 等待最多 60 秒确认成交后再挂 reduceOnly 止损/止盈，防止交易所 -2022 拒单
                                filled_qty = 0.0
                                for _ in range(12):
                                    time.sleep(5)
                                    fetched = exchange.fetch_order(order_id, config.SYMBOL_CCXT)
                                    filled_qty = float(fetched.get("filled", 0.0) or 0.0)
                                    status = fetched.get("status")
                                    if status == "closed" or filled_qty >= final_qty * 0.99:
                                        break

                                if filled_qty <= 0:
                                    print(f"  [超时撤单] 入场限价单 60 秒未成交，撤销挂单 {order_id} 避免追高。")
                                    try:
                                        exchange.cancel_order(order_id, config.SYMBOL_CCXT)
                                    except Exception:
                                        pass
                                    continue

                                # 若部分成交且仍有未成交部分，先撤销剩余挂单再按实际成交量设保护
                                try:
                                    exchange.cancel_order(order_id, config.SYMBOL_CCXT)
                                except Exception:
                                    pass
                                protect_qty = round(filled_qty, 3)

                                # 3. 设置条件止损单 (STOP_MARKET)
                                sl_order = exchange.create_order(
                                    symbol=config.SYMBOL_CCXT,
                                    type="STOP_MARKET",
                                    side=opposite_side,
                                    amount=protect_qty,
                                    params={
                                        "stopPrice": sl_price,
                                        "reduceOnly": True
                                    }
                                )
                                print(f"  [止损保护生效] 数量: {protect_qty} XAU | 止损条件单 ID: {sl_order['id']} @ ${sl_price}")

                                # 4. 设置止盈单 (TAKE_PROFIT_MARKET)
                                tp_order = exchange.create_order(
                                    symbol=config.SYMBOL_CCXT,
                                    type="TAKE_PROFIT_MARKET",
                                    side=opposite_side,
                                    amount=protect_qty,
                                    params={
                                        "stopPrice": tp_price,
                                        "reduceOnly": True
                                    }
                                )
                                print(f"  [止盈目标生效] 数量: {protect_qty} XAU | 止盈条件单 ID: {tp_order['id']} @ ${tp_price}")

                            except Exception as order_err:
                                print(f"  [下单执行异常] {order_err}")
                    else:
                        print("  >>> 【AI 拦截】预测概率低于自适应门槛，成功规避假突破噪音。")

            time.sleep(5)

        except Exception as loop_err:
            print(f"[主循环异常] {loop_err}")
            time.sleep(10)

if __name__ == "__main__":
    run_live_bot()
