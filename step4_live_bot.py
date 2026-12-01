import os
import re
import sys
import json
import time
import pickle
import threading
import subprocess
from collections import deque
from datetime import datetime, timezone

# 强制行缓冲输出，确保 PM2 日志实时刷新不卡顿
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(line_buffering=True)
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(line_buffering=True)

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
from step2_fib_features import (
    FEATURE_COLS,
    REGIME_LABELS,
    adapt_params_for_regime,
    build_features,
    generate_signals_and_labels,
)
from step3_walkforward_evolve import default_base_params, run_full_adaptive_retrain

WS_FAPI_URL = f"wss://fstream.binance.com/market/ws/{config.SYMBOL_RAW.lower()}@kline_{config.TIMEFRAME}"
REST_FAPI_KLINES = "https://fapi.binance.com/fapi/v1/klines"


class TelegramNotifier:
    """Telegram 实盘信号与开平仓通知器（Token 与 Chat ID 均从服务端 .env 读取或自动绑定）"""

    def __init__(self, token: str, chat_id: str, cache_path: str):
        self.token = (token or "").strip()
        self.chat_id = (chat_id or "").strip()
        self.cache_path = cache_path
        self._lock = threading.Lock()
        if not self.chat_id and os.path.exists(self.cache_path):
            try:
                with open(self.cache_path, "r", encoding="utf-8") as f:
                    self.chat_id = f.read().strip()
            except Exception:
                pass

    @property
    def is_configured(self) -> bool:
        return len(self.token) > 0

    @property
    def is_bound(self) -> bool:
        return self.is_configured and len(self.chat_id) > 0

    def try_auto_bind_chat_id(self) -> bool:
        """若尚未配置 TELEGRAM_CHAT_ID，自动从 getUpdates 探测最近给机器人发过消息的用户 ID"""
        if not self.is_configured:
            return False
        if self.chat_id:
            return True
        try:
            resp = requests.get(
                f"https://api.telegram.org/bot{self.token}/getUpdates",
                params={"limit": 20},
                timeout=8,
            )
            if resp.status_code != 200:
                return False
            data = resp.json()
            if not data.get("ok"):
                return False
            results = data.get("result") or []
            for item in reversed(results):
                msg = item.get("message") or item.get("channel_post") or {}
                chat = msg.get("chat") or {}
                cid = chat.get("id")
                if cid is not None:
                    self.chat_id = str(cid)
                    os.makedirs(os.path.dirname(self.cache_path), exist_ok=True)
                    with open(self.cache_path, "w", encoding="utf-8") as f:
                        f.write(self.chat_id)
                    print(f"[Telegram] 已自动绑定接收 Chat ID: {self.chat_id}")
                    self.send(
                        "🎉 <b>XAUUSDT 量化机器人 Telegram 通知绑定成功！</b>\n"
                        f"当前模式: {'模拟盘 (Demo)' if config.DEMO_MODE else '真实实盘 (Live)'}\n"
                        "后续所有斐波那契信号触发、AI 审批与开平仓成交都会实时推送到这里。"
                    )
                    return True
        except Exception as e:
            print(f"[Telegram 自动绑定提示] {e}")
        return False

    def send(self, text: str) -> bool:
        if not self.is_configured:
            return False
        with self._lock:
            if not self.chat_id:
                self.try_auto_bind_chat_id()
            if not self.chat_id:
                return False
            try:
                resp = requests.post(
                    f"https://api.telegram.org/bot{self.token}/sendMessage",
                    json={
                        "chat_id": self.chat_id,
                        "text": text,
                        "parse_mode": "HTML",
                        "disable_web_page_preview": True,
                    },
                    timeout=8,
                )
                if resp.status_code != 200:
                    print(f"[Telegram 发送失败] HTTP {resp.status_code}: {resp.text[:200]}")
                    return False
                return True
            except Exception as e:
                print(f"[Telegram 发送异常] {e}")
                return False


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
    """加载最新持久化模型；若不存在或缺少自适应寻优参数，则自动执行参数寻优与训练"""
    if os.path.exists(config.MODEL_PATH):
        try:
            with open(config.MODEL_PATH, "rb") as f:
                payload = pickle.load(f)
            if isinstance(payload, dict) and payload.get("best_params"):
                bp = payload["best_params"]
                print(
                    f"[模型加载] 成功加载自适应模型 (训练于: {payload.get('trained_at')}) | "
                    f"门槛: {payload.get('threshold'):.2f} | 基准参数: 波段>={bp.get('micro_min_wave_atr')}ATR "
                    f"TP={bp.get('tp_fib_ext')} RRR>={bp.get('min_rrr')}"
                )
                return payload
            print("[模型升级] 检测到旧版固定参数模型，正在自动升级为双层自适应参数模型...")
        except Exception as e:
            print(f"[模型加载异常] {e}，将重新寻优并训练...")
    else:
        print("[模型初训] 未找到模型文件，开始拉取数据并执行参数寻优与初训...")

    raw_df = update_historical_data()
    return run_full_adaptive_retrain(raw_df)


def fetch_latest_closed_klines(limit: int = 5) -> list:
    """轻量获取最近几根已收盘 K 线（仅作为看门狗兜底补漏，正常由 WS 驱动）"""
    resp = requests.get(
        REST_FAPI_KLINES,
        params={"symbol": config.SYMBOL_RAW, "interval": config.TIMEFRAME, "limit": limit},
        timeout=10,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"HTTP {resp.status_code}: {resp.text}")
    raw = resp.json()
    now_ms = int(time.time() * 1000)
    closed = []
    for item in raw:
        open_ts = int(item[0])
        if open_ts + 5 * 60 * 1000 > now_ms:
            continue
        vol = float(item[5])
        taker_base = float(item[9]) if len(item) > 9 else 0.0
        tbr = min(1.0, max(0.0, taker_base / vol)) if vol > 0 else 0.5
        closed.append({
            "ts": open_ts,
            "open": float(item[1]),
            "high": float(item[2]),
            "low": float(item[3]),
            "close": float(item[4]),
            "volume": vol,
            "taker_buy_ratio": tbr,
        })
    return closed


def seed_kline_buffer(limit: int = 650) -> deque:
    """启动时一次性种子化历史 K 线缓存（后续全部通过 WebSocket 零限流推送更新）"""
    bars = deque(maxlen=800)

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

    try:
        latest = fetch_latest_closed_klines(limit=limit)
        merged = {b["ts"]: b for b in bars}
        for bar in latest:
            merged[bar["ts"]] = bar
        sorted_keys = sorted(merged.keys())[-800:]
        bars = deque((merged[k] for k in sorted_keys), maxlen=800)
        print(f"[预热完成] 已初始化 {len(bars)} 根 5m 已收盘 K 线，后续由 WebSocket 实时接管。")
    except Exception as e:
        print(f"[预热提示] REST 补齐跳过 ({e})，已加载本地缓存 {len(bars)} 根，等待 WebSocket 接管。")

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
    print("币安 XAUUSDT 5分钟斐波那契自适应实盘守护进程启动 (WebSocket + 实时战报 + Telegram)")
    print(f"行情通道: {WS_FAPI_URL}")
    print(f"止损锚定: {config.SL_FIB_LEVEL} | 止盈扩展: {config.TP_FIB_EXT} | 单笔风险: {config.RISK_PER_TRADE * 100}%")
    print("=" * 60)

    notifier = TelegramNotifier(
        config.TELEGRAM_BOT_TOKEN,
        config.TELEGRAM_CHAT_ID,
        config.TELEGRAM_CHAT_CACHE,
    )
    if notifier.is_configured:
        bound = notifier.try_auto_bind_chat_id()
        if not bound:
            print("[Telegram 提示] 已配置 Bot Token，请在 Telegram 中给您的机器人发送 /start 以自动完成绑定。")
    else:
        print("[Telegram 提示] 未配置 TELEGRAM_BOT_TOKEN，暂不推送 Telegram 通知。")

    exchange = init_exchange()
    model_payload = load_or_train_model()
    kline_buffer = seed_kline_buffer(limit=650)

    # 读取已有历史事件，避免重启清空战报流水
    initial_events = []
    initial_last_bar = None
    if os.path.exists(config.BOT_STATE_PATH):
        try:
            with open(config.BOT_STATE_PATH, "r", encoding="utf-8") as f:
                old_state = json.load(f)
                if isinstance(old_state.get("recentEvents"), list):
                    initial_events = old_state["recentEvents"][:40]
                initial_last_bar = old_state.get("lastBar")
        except Exception:
            pass

    state = {
        "model_payload": model_payload,
        "last_processed_ts": kline_buffer[-1]["ts"] if len(kline_buffer) > 0 else 0,
        "last_retrain_time": datetime.now(timezone.utc),
        "had_open_position": True,
        "rest_ban_until": 0.0,
        "forming_bar": None,
        "ws_connected": False,
        "ws_msg_count": 0,
        "last_ws_msg_time": time.time(),
        "last_heartbeat_time": time.time(),
        "first_packet_logged": False,
        "active_ws": None,
        "last_watchdog_rest_ts": 0,
        "last_price": kline_buffer[-1]["close"] if len(kline_buffer) > 0 else 0.0,
        "last_bar": initial_last_bar,
        "position": {"hasPos": False, "side": None, "contracts": 0.0, "entryPrice": 0.0, "pnl": 0.0},
        "recent_events": initial_events,
    }

    process_lock = threading.Lock()
    state_write_lock = threading.Lock()

    def persist_bot_state():
        """原子写入实盘状态文件，供 Web 控制台实时读取并推送给浏览器"""
        with state_write_lock:
            try:
                os.makedirs(config.DATA_DIR, exist_ok=True)
                payload_model = state["model_payload"]
                base_params = payload_model.get("best_params") or default_base_params()
                last_bar_snap = state.get("last_bar") or {}
                regime = last_bar_snap.get("regime") or "BALANCED"
                regime_label = last_bar_snap.get("regimeLabel") or REGIME_LABELS.get(regime, regime)
                active_ap = adapt_params_for_regime(base_params, regime) if getattr(config, "ADAPTIVE_PARAMS_ENABLED", True) else base_params
                adaptive_params_camel = last_bar_snap.get("adaptiveParams") or {
                    "microRevAtr": float(active_ap["micro_rev_atr"]),
                    "microMinWaveAtr": float(active_ap["micro_min_wave_atr"]),
                    "fibMin": float(active_ap["fib_min"]),
                    "fibMax": float(active_ap["fib_max"]),
                    "tpFibExt": float(active_ap["tp_fib_ext"]),
                    "minRrr": float(active_ap["min_rrr"]),
                    "minSlPct": float(active_ap["min_sl_pct"]),
                }
                snapshot = {
                    "updatedAt": int(time.time() * 1000),
                    "mode": "demo" if config.DEMO_MODE else "live",
                    "symbol": config.SYMBOL_RAW,
                    "interval": config.TIMEFRAME,
                    "wsConnected": bool(state["ws_connected"]),
                    "wsPacketCount": int(state["ws_msg_count"]),
                    "lastPrice": float(state["last_price"] or 0.0),
                    "modelThreshold": float(payload_model.get("threshold", 0.5)),
                    "modelTrainedAt": str(payload_model.get("trained_at", "")),
                    "adaptiveEnabled": bool(getattr(config, "ADAPTIVE_PARAMS_ENABLED", True)),
                    "regime": regime,
                    "regimeLabel": regime_label,
                    "adaptiveParams": adaptive_params_camel,
                    "optSummary": payload_model.get("opt_summary") or {},
                    "telegramConfigured": notifier.is_configured,
                    "telegramBound": notifier.is_bound,
                    "lastBar": state["last_bar"],
                    "position": state["position"],
                    "recentEvents": state["recent_events"][:40],
                }
                tmp_path = f"{config.BOT_STATE_PATH}.tmp"
                with open(tmp_path, "w", encoding="utf-8") as f:
                    json.dump(snapshot, f, ensure_ascii=False)
                os.replace(tmp_path, config.BOT_STATE_PATH)
            except Exception as write_err:
                print(f"[状态持久化提示] {write_err}")

    def add_bot_event(event_type: str, title: str, detail: str, meta: dict | None = None):
        evt = {
            "id": f"{int(time.time() * 1000)}-{len(state['recent_events'])}",
            "timestamp": int(time.time() * 1000),
            "type": event_type,
            "title": title,
            "detail": detail,
        }
        if isinstance(meta, dict):
            for k, v in meta.items():
                if v is not None:
                    evt[k] = v
        state["recent_events"].insert(0, evt)
        state["recent_events"] = state["recent_events"][:40]
        persist_bot_state()

    # 首次启动检测真实持仓与写入初始状态
    try:
        init_pos = check_open_position(exchange)
        if not init_pos.get("error"):
            state["had_open_position"] = bool(init_pos.get("has_pos"))
            state["position"] = {
                "hasPos": bool(init_pos.get("has_pos")),
                "side": init_pos.get("side"),
                "contracts": float(init_pos.get("contracts", 0.0) or 0.0),
                "entryPrice": float(init_pos.get("entry_price", 0.0) or 0.0),
                "pnl": float(init_pos.get("pnl", 0.0) or 0.0),
            }
    except Exception:
        pass
    persist_bot_state()

    def handle_closed_bar(closed_bar: dict, source: str = "WS"):
        nonlocal kline_buffer
        with process_lock:
            bar_ts = int(closed_bar["ts"])
            if bar_ts <= state["last_processed_ts"]:
                return
            state["last_processed_ts"] = bar_ts
            state["last_price"] = float(closed_bar["close"])

            if len(kline_buffer) > 0 and kline_buffer[-1]["ts"] == bar_ts:
                kline_buffer[-1] = closed_bar
            else:
                kline_buffer.append(closed_bar)

            now = datetime.now(timezone.utc)
            dt_str = datetime.fromtimestamp(bar_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
            print(
                f"\n[{source} 5m 收盘] {dt_str} | 收盘价: {closed_bar['close']} | "
                f"成交量: {closed_bar['volume']:.3f} | 买盘率: {closed_bar['taker_buy_ratio'] * 100:.1f}%"
            )

            if time.time() < state["rest_ban_until"]:
                remain = int(state["rest_ban_until"] - time.time())
                print(f"  [冷却等待] 币安 REST 限流冷却中（剩余 {remain}s），持续记录行情中...")
                persist_bot_state()
                return

            if (now - state["last_retrain_time"]).total_seconds() > config.STEP_WINDOW_BARS * 5 * 60:
                print("  [自动进化周期触发] 开始执行 24 小时参数自适应寻优与 Walk-Forward 模型滚动校准...")
                try:
                    raw_df = update_historical_data()
                    if len(raw_df) > 100:
                        state["model_payload"] = run_full_adaptive_retrain(raw_df)
                        state["last_retrain_time"] = now
                        bp = state["model_payload"].get("best_params") or default_base_params()
                        add_bot_event(
                            "model_retrain",
                            "双层自适应参数进化完成",
                            f"新门槛 {state['model_payload']['threshold']*100:.1f}% | 基准波段>={bp['micro_min_wave_atr']}ATR TP={bp['tp_fib_ext']} RRR>={bp['min_rrr']}",
                        )
                        print("  [自动进化完成] 策略信号参数与 AI 门槛已自适应最新市场波动态势！")
                except Exception as retrain_err:
                    print(f"  [自动进化异常] {retrain_err}")

            if len(kline_buffer) < 220:
                print(f"  [缓存预热中] 当前缓存 {len(kline_buffer)}/220 根 K 线，等待积累后开始信号扫描...")
                persist_bot_state()
                return

            df_live = pd.DataFrame(list(kline_buffer))
            df_live["timestamp"] = pd.to_datetime(df_live["ts"], unit="ms", utc=True)
            df_live = df_live.set_index("timestamp")[["open", "high", "low", "close", "volume", "taker_buy_ratio"]]

            payload = state["model_payload"]
            base_params = payload.get("best_params") or default_base_params()
            use_adapt = bool(getattr(config, "ADAPTIVE_PARAMS_ENABLED", True))

            feat_df = build_features(
                df_live,
                micro_rev_atr=base_params["micro_rev_atr"],
                micro_min_wave_atr=base_params["micro_min_wave_atr"],
                enable_regime_adapt=use_adapt,
            )
            sig_df = generate_signals_and_labels(
                feat_df,
                for_live=True,
                base_params=base_params,
                enable_regime_adapt=use_adapt,
            )

            last_row = sig_df.iloc[-1]
            cand_sig = int(last_row["cand_signal"])
            fib_r = last_row["fib_ratio"]
            wave_d = int(last_row["wave_dir"])
            regime = str(last_row.get("regime", "BALANCED"))
            regime_label = REGIME_LABELS.get(regime, regime)
            active_params = adapt_params_for_regime(base_params, regime) if use_adapt else base_params

            wave_info = "多头回踩" if wave_d == 1 else "空头反弹" if wave_d == -1 else "震荡无波段"
            fib_val = float(fib_r) if pd.notna(fib_r) else None
            fib_str = f"{fib_val:.3f}" if fib_val is not None else "无有效回撤"
            print(
                f"  市场状态: {regime_label} | 动态参数: 波段>={active_params['micro_min_wave_atr']}ATR "
                f"TP={active_params['tp_fib_ext']} RRR>={active_params['min_rrr']}"
            )
            print(f"  波段形态: {wave_info} | 回撤比率: {fib_str} | 候选信号: {cand_sig}")

            ml_prob = None
            ml_approved = False
            sl_price = float(last_row["sl_price"]) if pd.notna(last_row["sl_price"]) else None
            tp_price = float(last_row["tp_price"]) if pd.notna(last_row["tp_price"]) else None
            rrr_val = float(last_row["rrr"]) if pd.notna(last_row["rrr"]) else None

            if cand_sig != 0:
                model = payload["model"]
                th = float(payload["threshold"])
                x_input = sig_df.iloc[[-1]][FEATURE_COLS].astype(float)
                ml_prob = float(model.predict_proba(x_input)[0, 1])
                ml_approved = ml_prob >= th

            # 更新最近一根 5m 收盘决策快照（即使无持仓/未触发开仓也写明原因给前台看）
            fib_min_act = float(active_params["fib_min"])
            fib_max_act = float(active_params["fib_max"])
            if cand_sig == 0:
                if wave_d == 0:
                    decision_summary = f"[{regime_label}] 震荡无明确波段，继续观望"
                elif fib_val is None or fib_val < fib_min_act or fib_val > fib_max_act:
                    decision_summary = f"[{regime_label}] 处于{wave_info}但回撤 {fib_str} 未落入 [{fib_min_act}~{fib_max_act}] 伏击区"
                else:
                    decision_summary = f"[{regime_label}] 已入 {wave_info} ({fib_str})，等待顺势/探针或盈亏比达 {active_params['min_rrr']}"
            else:
                dir_txt = "做多" if cand_sig == 1 else "做空"
                th_pct = state["model_payload"]["threshold"] * 100
                prob_pct = (ml_prob or 0.0) * 100
                if ml_approved:
                    decision_summary = f"[{regime_label}] 触发{dir_txt}信号且 AI 审批通过 ({prob_pct:.1f}% >= {th_pct:.1f}%)"
                else:
                    decision_summary = f"[{regime_label}] 触发{dir_txt}形态但被 AI 拦截 ({prob_pct:.1f}% < {th_pct:.1f}%)"

            state["last_bar"] = {
                "timestamp": bar_ts,
                "close": float(closed_bar["close"]),
                "volume": float(closed_bar["volume"]),
                "takerBuyRatio": float(closed_bar["taker_buy_ratio"]),
                "waveDir": wave_d,
                "waveLabel": wave_info,
                "fibRatio": fib_val,
                "candSignal": cand_sig,
                "mlProbability": ml_prob,
                "mlApproved": ml_approved,
                "slPrice": sl_price,
                "tpPrice": tp_price,
                "rrr": rrr_val,
                "regime": regime,
                "regimeLabel": regime_label,
                "adaptiveParams": {
                    "microRevAtr": float(active_params["micro_rev_atr"]),
                    "microMinWaveAtr": float(active_params["micro_min_wave_atr"]),
                    "fibMin": fib_min_act,
                    "fibMax": fib_max_act,
                    "tpFibExt": float(active_params["tp_fib_ext"]),
                    "minRrr": float(active_params["min_rrr"]),
                    "minSlPct": float(active_params["min_sl_pct"]),
                },
                "decisionSummary": decision_summary,
            }

            try:
                pos_info = check_open_position(exchange)
            except Exception as pos_err:
                ban_wait = extract_ban_wait_seconds(str(pos_err))
                if ban_wait > 0:
                    state["rest_ban_until"] = time.time() + ban_wait
                    print(f"  [限流保护] 私有接口冷却 {ban_wait}s，期间暂停交易接口但保持 WS 监听。")
                persist_bot_state()
                return

            if pos_info.get("error"):
                persist_bot_state()
                return

            state["position"] = {
                "hasPos": bool(pos_info.get("has_pos")),
                "side": pos_info.get("side"),
                "contracts": float(pos_info.get("contracts", 0.0) or 0.0),
                "entryPrice": float(pos_info.get("entry_price", 0.0) or 0.0),
                "pnl": float(pos_info.get("pnl", 0.0) or 0.0),
            }

            if pos_info["has_pos"]:
                state["had_open_position"] = True
                state["last_bar"]["decisionSummary"] = (
                    f"当前持有 {pos_info['side']} {pos_info['contracts']} XAU (浮盈 {pos_info['pnl']:.2f} USDT)，跳过重复开仓"
                )
                print(f"  当前持仓状态: {pos_info['side']} {pos_info['contracts']} XAU (未实现盈亏: {pos_info['pnl']:.2f} USDT)")
                persist_bot_state()
                return

            if state["had_open_position"]:
                was_holding = any(e.get("type") == "order_filled" for e in state["recent_events"][:5])
                try:
                    exchange.cancel_all_orders(config.SYMBOL_CCXT)
                    print("  [挂单清理] 已清空平仓后残留条件单")
                    if was_holding:
                        tg_ok = notifier.send(
                            f"🏁 <b>[XAUUSDT] 持仓已平仓</b>\n"
                            f"已自动撤销另一侧残留止盈/止损挂单。\n"
                            f"当前价格: <b>${closed_bar['close']:.2f}</b>"
                        )
                        add_bot_event(
                            "position_closed",
                            "持仓已平仓 · 自动清理残留挂单",
                            f"收盘价 ${closed_bar['close']:.2f}",
                            {
                                "entryPrice": float(closed_bar["close"]),
                                "telegramSent": tg_ok,
                            },
                        )
                except Exception:
                    pass
                state["had_open_position"] = False

            if cand_sig != 0:
                th = float(state["model_payload"]["threshold"])
                dir_cn = "做多 (LONG)" if cand_sig == 1 else "做空 (SHORT)"
                dir_code = "LONG" if cand_sig == 1 else "SHORT"
                mode_cn = "模拟盘" if config.DEMO_MODE else "真实实盘"
                print(f"  >>> 触发斐波那契候选形态！AI 预测正期望概率: {ml_prob * 100:.1f}% (系统准入门槛: {th * 100:.1f}%)")

                if ml_approved:
                    print("  >>> 【AI 审批通过】满足自适应进化门槛，准备执行挂单！")
                    tg_sig_ok = notifier.send(
                        f"⚡ <b>[XAUUSDT {mode_cn}] 触发开仓信号（AI 已放行）</b>\n"
                        f"方向: <b>{dir_cn}</b>\n"
                        f"回撤深度: {fib_str} | 盈亏比: {rrr_val:.2f}:1\n"
                        f"AI 预测胜率: <b>{ml_prob * 100:.1f}%</b> (门槛 {th * 100:.1f}%)\n"
                        f"计划入场: ${closed_bar['close']:.2f}\n"
                        f"结构止损: ${sl_price:.2f} | 结构止盈: ${tp_price:.2f}"
                    )
                    add_bot_event(
                        "signal",
                        f"AI 审批通过 · {dir_cn}",
                        f"价格 ${closed_bar['close']:.2f} | AI胜率 {ml_prob*100:.1f}% (门槛 {th*100:.1f}%) | 止损 ${sl_price} / 止盈 ${tp_price}",
                        {
                            "direction": dir_code,
                            "entryPrice": float(closed_bar["close"]),
                            "slPrice": sl_price,
                            "tpPrice": tp_price,
                            "mlProbability": ml_prob,
                            "telegramSent": tg_sig_ok,
                        },
                    )

                    total_equity, _free_margin = get_account_balance(exchange)
                    entry_price = float(last_row["close"])
                    risk_per_trade = total_equity * config.RISK_PER_TRADE
                    risk_distance = abs(entry_price - (sl_price or entry_price))

                    if risk_distance > 0 and total_equity > 0 and sl_price is not None and tp_price is not None:
                        qty = risk_per_trade / risk_distance
                        max_qty = (total_equity * config.MAX_LEVERAGE) / entry_price
                        final_qty = round(min(qty, max_qty), 3)

                        if final_qty <= 0 or final_qty * entry_price < 5.0:
                            msg = f"计算仓位名义价值过小 ({final_qty * entry_price:.2f} USDT < 5 USDT)"
                            print(f"  [风控跳过] {msg}")
                            add_bot_event("order_error", "风控跳过开仓", msg)
                            persist_bot_state()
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
                            add_bot_event(
                                "order_placed",
                                f"已挂限价单 {side.upper()} {final_qty} XAU",
                                f"委托价 ${entry_price:.2f} | 委托ID: {order_id}",
                                {
                                    "direction": dir_code,
                                    "entryPrice": entry_price,
                                    "slPrice": sl_price,
                                    "tpPrice": tp_price,
                                    "contracts": final_qty,
                                },
                            )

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
                                tg_cancel_ok = notifier.send(
                                    f"⏱ <b>[XAUUSDT {mode_cn}] 限价单超时撤单</b>\n"
                                    f"方向: {dir_cn} | 委托价: ${entry_price:.2f}\n"
                                    f"60 秒未成交已自动撤单，避免追高滑点。"
                                )
                                add_bot_event(
                                    "order_canceled",
                                    "60秒未成交自动撤单",
                                    f"委托 {order_id} 已撤销，避免追高",
                                    {
                                        "direction": dir_code,
                                        "entryPrice": entry_price,
                                        "slPrice": sl_price,
                                        "tpPrice": tp_price,
                                        "telegramSent": tg_cancel_ok,
                                    },
                                )
                                persist_bot_state()
                                return

                            try:
                                exchange.cancel_order(order_id, config.SYMBOL_CCXT)
                            except Exception:
                                pass
                            protect_qty = round(filled_qty, 3)
                            state["had_open_position"] = True
                            state["position"] = {
                                "hasPos": True,
                                "side": "long" if cand_sig == 1 else "short",
                                "contracts": protect_qty,
                                "entryPrice": entry_price,
                                "pnl": 0.0,
                            }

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

                            tg_fill_ok = notifier.send(
                                f"✅ <b>[XAUUSDT {mode_cn}] 开仓成交并已挂止盈止损</b>\n"
                                f"方向: <b>{dir_cn}</b>\n"
                                f"成交数量: <b>{protect_qty} XAU</b> (限价 ${entry_price:.2f})\n"
                                f"止损保护: <b>${sl_price:.2f}</b> (ID: {sl_order['id']})\n"
                                f"止盈目标: <b>${tp_price:.2f}</b> (ID: {tp_order['id']})"
                            )
                            add_bot_event(
                                "order_filled",
                                f"开仓成交并设止盈止损 · {dir_cn}",
                                f"成交 {protect_qty} XAU @ ${entry_price:.2f} | SL ${sl_price:.2f} / TP ${tp_price:.2f}",
                                {
                                    "direction": dir_code,
                                    "entryPrice": entry_price,
                                    "slPrice": sl_price,
                                    "tpPrice": tp_price,
                                    "contracts": protect_qty,
                                    "mlProbability": ml_prob,
                                    "telegramSent": tg_fill_ok,
                                },
                            )
                        except Exception as order_err:
                            ban_wait = extract_ban_wait_seconds(str(order_err))
                            if ban_wait > 0:
                                state["rest_ban_until"] = time.time() + ban_wait
                            print(f"  [下单执行异常] {order_err}")
                            add_bot_event("order_error", "下单执行异常", str(order_err)[:180])
                            notifier.send(f"⚠️ <b>[XAUUSDT {mode_cn}] 下单异常</b>\n原因: {str(order_err)[:200]}")
                    else:
                        msg = f"账户可用权益不足或止损距无效 (权益: {total_equity:.2f} USDT)"
                        print(f"  [风控跳过] {msg}")
                        add_bot_event("order_error", "权益或风控校验未通过", msg)
                else:
                    print("  >>> 【AI 拦截】预测概率低于自适应门槛，成功规避假突破噪音。")
                    tg_rej_ok = notifier.send(
                        f"🛡 <b>[XAUUSDT {mode_cn}] 触发候选形态但已被 AI 拦截</b>\n"
                        f"方向: {dir_cn} | 现价: ${closed_bar['close']:.2f}\n"
                        f"回撤深度: {fib_str} | AI胜率: {ml_prob * 100:.1f}% &lt; 门槛 {th * 100:.1f}%\n"
                        f"已跳过该笔低胜算噪音单。"
                    )
                    add_bot_event(
                        "ai_rejected",
                        f"AI 拦截候选信号 · {dir_cn}",
                        f"价格 ${closed_bar['close']:.2f} | AI胜率 {ml_prob*100:.1f}% < 门槛 {th*100:.1f}%",
                        {
                            "direction": dir_code,
                            "entryPrice": float(closed_bar["close"]),
                            "slPrice": sl_price,
                            "tpPrice": tp_price,
                            "mlProbability": ml_prob,
                            "telegramSent": tg_rej_ok,
                        },
                    )

            persist_bot_state()

    # 看门狗线程：确保 WS 静默断流或交易所跳过 x=true 时，每根 5m 收盘仍 100% 触发且有心跳可见
    def watchdog_loop():
        while True:
            time.sleep(10)
            now_sec = time.time()
            now_ms = int(now_sec * 1000)

            # 若配置了 Telegram Token 但尚未绑定 chat_id，每 10 秒自动探测用户是否刚发送了 /start
            if notifier.is_configured and not notifier.is_bound:
                if notifier.try_auto_bind_chat_id():
                    add_bot_event("telegram", "Telegram 通知已自动绑定", f"Chat ID: {notifier.chat_id}")

            # 1. 每 60 秒打印一次状态心跳，并刷新前端状态文件
            if now_sec - state["last_heartbeat_time"] >= 60:
                state["last_heartbeat_time"] = now_sec
                fb = state["forming_bar"]
                last_p = float(state.get("last_price") or 0.0)
                price_txt = f"${fb['close']:.2f}" if fb else (f"${last_p:.2f}" if last_p > 0 else "等待行情首包")
                idle_sec = int(now_sec - state["last_ws_msg_time"])
                print(
                    f"[WS 心跳] {config.SYMBOL_RAW} 当前价: {price_txt} | "
                    f"累计推送: {state['ws_msg_count']} 条 | 距上次消息: {idle_sec}s"
                )
                persist_bot_state()

            # 2. 若超过 90 秒没有任何 WS 推送（包括非收盘 tick），主动重连 WS
            if now_sec - state["last_ws_msg_time"] > 90 and state["active_ws"] is not None:
                print("[WS 看门狗] 超过 90 秒未收到任何 WebSocket 推送，正在主动重连...")
                state["last_ws_msg_time"] = now_sec
                try:
                    state["active_ws"].close()
                except Exception:
                    pass

            # 3. 若某个 5 分钟周期已过收盘点 >= 12 秒但 WS 尚未触发收盘处理，使用单次权重=1 的轻量 REST 兜底补齐
            expected_latest_closed_open_ms = ((now_ms // 300_000) - 1) * 300_000
            bar_close_elapsed_ms = now_ms - (expected_latest_closed_open_ms + 300_000)
            if (
                expected_latest_closed_open_ms > state["last_processed_ts"]
                and bar_close_elapsed_ms >= 12_000
                and expected_latest_closed_open_ms > state["last_watchdog_rest_ts"]
                and now_sec >= state["rest_ban_until"]
            ):
                state["last_watchdog_rest_ts"] = expected_latest_closed_open_ms
                try:
                    recent = fetch_latest_closed_klines(limit=5)
                    for bar in recent:
                        if bar["ts"] > state["last_processed_ts"]:
                            handle_closed_bar(bar, source="看门狗兜底")
                except Exception as wd_err:
                    ban_wait = extract_ban_wait_seconds(str(wd_err))
                    if ban_wait > 0:
                        state["rest_ban_until"] = time.time() + ban_wait
                    print(f"[看门狗补齐提示] {wd_err}")

    threading.Thread(target=watchdog_loop, daemon=True).start()

    # 主循环：持久化 WebSocket 订阅与自动断线重连
    while True:
        def on_open(_ws):
            state["ws_connected"] = True
            state["last_ws_msg_time"] = time.time()
            state["first_packet_logged"] = False
            print(f"[WebSocket 已连接] 实时订阅 {config.SYMBOL_RAW} 5分钟 K 线推送（零 REST 轮询损耗）")
            persist_bot_state()

        def on_message(_ws, raw_msg: str):
            try:
                data = json.loads(raw_msg)
                payload = data.get("data", data) if isinstance(data, dict) else {}
                k = payload.get("k") if isinstance(payload, dict) else None
                if not k:
                    return

                state["last_ws_msg_time"] = time.time()
                state["ws_msg_count"] += 1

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
                state["last_price"] = bar["close"]

                if not state["first_packet_logged"]:
                    state["first_packet_logged"] = True
                    print(f"[WS 首包到达] 实时价格: ${bar['close']:.2f} | 推送通道正常！")
                    persist_bot_state()

                prev_forming = state["forming_bar"]
                if prev_forming is not None and bar["ts"] > prev_forming["ts"]:
                    handle_closed_bar(prev_forming, source="WS换线")

                if k.get("x") is True:
                    state["forming_bar"] = None
                    handle_closed_bar(bar, source="WS")
                else:
                    state["forming_bar"] = bar
            except Exception as msg_err:
                print(f"[WS 消息处理异常] {msg_err!r}")

        def on_error(_ws, error):
            state["ws_connected"] = False
            print(f"[WebSocket 异常] {type(error).__name__}: {error!r}")

        def on_close(_ws, close_status_code, close_msg):
            state["ws_connected"] = False
            print(f"[WebSocket 断开] code={close_status_code} msg={close_msg}，5秒后自动重连...")
            persist_bot_state()

        ws_app = websocket.WebSocketApp(
            WS_FAPI_URL,
            on_open=on_open,
            on_message=on_message,
            on_error=on_error,
            on_close=on_close,
        )
        state["active_ws"] = ws_app

        disconnected_at = time.time()
        ws_app.run_forever(ping_interval=30, ping_timeout=15)
        state["active_ws"] = None
        state["ws_connected"] = False
        sleep_with_interrupt(5)

        if time.time() - disconnected_at > 300 and time.time() >= state["rest_ban_until"]:
            kline_buffer = seed_kline_buffer(limit=650)


if __name__ == "__main__":
    run_live_bot()
