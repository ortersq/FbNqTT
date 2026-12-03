import os
import re
import sys
import json
import time
import pickle
import threading
import subprocess
from collections import deque
from concurrent.futures import ThreadPoolExecutor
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
    ENGINE_LABELS,
    FEATURE_COLS,
    REGIME_LABELS,
    adapt_params_for_regime,
    adapt_threshold_for_regime,
    build_features,
    evaluate_ev_approval,
    generate_signals_and_labels,
    resample_5m_to_15m,
)
from step3_walkforward_evolve import default_base_params, run_full_adaptive_retrain


# Module-level shared bot state for background threads
global_state = {
    "symbols": [],
    "ws_connected": False,
    "ws_msg_count": 0,
    "last_ws_msg_time": time.time(),
    "last_heartbeat_time": time.time(),
    "rest_ban_until": 0.0,
    "active_ws": None,
    "recent_events": [],
    "exchange": None,
    "account_margin": None,
}
sym_states: dict[str, dict] = {}
symbols_lock = threading.Lock()

REST_FAPI_KLINES = "https://fapi.binance.com/fapi/v1/klines"


def build_combined_ws_url(symbols: list[str]) -> str:
    streams = "/".join(f"{s.lower()}@kline_{config.TIMEFRAME}" for s in symbols)
    return f"wss://fstream.binance.com/market/stream?streams={streams}"


def format_price(price: float | None) -> str:
    if price is None or not np.isfinite(price) or price <= 0:
        return "--"
    abs_p = abs(price)
    if abs_p >= 100:
        dec = 2
    elif abs_p >= 10:
        dec = 3
    elif abs_p >= 1:
        dec = 4
    else:
        dec = 5
    return f"${price:.{dec}f}"


def format_exchange_price(exchange, symbol: str, price: float) -> float:
    ccxt_sym = config.to_ccxt_symbol(symbol)
    try:
        return float(exchange.price_to_precision(ccxt_sym, price))
    except Exception:
        abs_p = abs(price)
        dec = 2 if abs_p >= 100 else (3 if abs_p >= 10 else (4 if abs_p >= 1 else 5))
        return round(float(price), dec)


def format_exchange_amount(exchange, symbol: str, amount: float) -> float:
    ccxt_sym = config.to_ccxt_symbol(symbol)
    try:
        return float(exchange.amount_to_precision(ccxt_sym, amount))
    except Exception:
        return round(float(amount), 3)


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
                    syms_str = ", ".join(config.load_active_symbols())
                    self.send(
                        "🎉 <b>多币种斐波那契量化机器人 Telegram 通知绑定成功！</b>\n"
                        f"当前模式: {'模拟盘 (Demo)' if config.DEMO_MODE else '真实实盘 (Live)'}\n"
                        f"监控标的: <b>{syms_str}</b>\n"
                        "后续所有信号触发、AI 审批与开平仓成交都会实时推送到这里。"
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


def configure_symbol_leverage(exchange, symbols: list[str]):
    for sym in symbols:
        ccxt_sym = config.to_ccxt_symbol(sym)
        try:
            exchange.set_leverage(int(config.MAX_LEVERAGE), ccxt_sym)
            print(f"[杠杆设置] {ccxt_sym} 杠杆已设为: {config.MAX_LEVERAGE}x")
        except Exception as e:
            print(f"[杠杆设置提示] {ccxt_sym}: {e}")


def init_exchange(symbols: list[str]):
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
            print(f"[市场信息] 已加载 {len(symbols)} 个监控标的: {', '.join(symbols)}")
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

    configure_symbol_leverage(exchange, symbols)
    return exchange


def load_or_train_model(symbol: str):
    norm_symbol = config.normalize_symbol(symbol) or config.SYMBOL_RAW
    model_path = config.get_model_path(norm_symbol, for_write=False)
    if os.path.exists(model_path):
        try:
            with open(model_path, "rb") as f:
                payload = pickle.load(f)
            bp = payload.get("best_params") if isinstance(payload, dict) else None
            if (
                isinstance(payload, dict)
                and isinstance(bp, dict)
                and payload.get("calibration_version") == 7
                and float(bp.get("min_rrr") or 0.0) >= 1.50
                and float(bp.get("tp_fib_ext") or 0.0) >= 0.30
                and payload.get("features") == FEATURE_COLS
            ):
                print(
                    f"[{norm_symbol} 模型加载] 成功加载 v7 精选顺势自适应模型 (训练于: {payload.get('trained_at')}) | "
                    f"OOS基准门槛: {payload.get('threshold'):.2f} (OOS期望 {float(payload.get('val_expectancy_r') or 0.0):+.2f}R) | "
                    f"波段>={bp.get('micro_min_wave_atr')}ATR SL={bp.get('sl_fib_level', config.SL_FIB_LEVEL)}+{bp.get('sl_atr_buffer', config.SL_ATR_BUFFER)}ATR TP={bp.get('tp_fib_ext')} RRR>={bp.get('min_rrr')}"
                )
                return payload
            print(f"[{norm_symbol} 模型升级] 检测到旧版模型，正在自动重训并升级至 v7 精选顺势低磨版 (AD>=24 + 宽止损 + 诚实净R校准)...")
        except Exception as e:
            print(f"[{norm_symbol} 模型加载异常] {e}，将重新寻优并训练...")
    else:
        print(f"[{norm_symbol} 模型初训] 未找到模型文件 ({model_path})，开始拉取历史行情并执行参数寻优与初训...")

    raw_df = update_historical_data(symbol=norm_symbol)
    if len(raw_df) == 0:
        raise RuntimeError(f"无法获取 {norm_symbol} 历史行情数据")
    return run_full_adaptive_retrain(raw_df, symbol=norm_symbol)


def fetch_latest_closed_klines(symbol: str, limit: int = 5) -> list:
    resp = requests.get(
        REST_FAPI_KLINES,
        params={"symbol": symbol, "interval": config.TIMEFRAME, "limit": limit},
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


def seed_kline_buffer(symbol: str, limit: int = 650) -> deque:
    norm_symbol = config.normalize_symbol(symbol) or config.SYMBOL_RAW
    data_path = config.get_data_path(norm_symbol)
    bars = deque(maxlen=800)

    if os.path.exists(data_path):
        try:
            csv_df = pd.read_csv(data_path, parse_dates=["timestamp"], index_col="timestamp").tail(limit)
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
        latest = fetch_latest_closed_klines(norm_symbol, limit=limit)
        merged = {b["ts"]: b for b in bars}
        for bar in latest:
            merged[bar["ts"]] = bar
        sorted_keys = sorted(merged.keys())[-800:]
        bars = deque((merged[k] for k in sorted_keys), maxlen=800)
        print(f"[{norm_symbol} 预热完成] 已初始化 {len(bars)} 根 5m 已收盘 K 线，后续由 WebSocket 实时接管。")
    except Exception as e:
        print(f"[{norm_symbol} 预热提示] REST 补齐跳过 ({e})，已加载本地缓存 {len(bars)} 根。")

    return bars


def get_account_balance(exchange, symbol: str | None = None):
    """返回 (total_equity, free_margin)。兼容全仓、联合保证金(Multi-Assets)及可用余额字段。"""
    snap = get_account_margin_snapshot(exchange, symbol)
    return snap["total_equity"], snap["free_margin"]


def get_account_margin_snapshot(exchange, symbol: str | None = None) -> dict:
    """获取账户权益、真实可用保证金(free_margin)以及目标交易对在交易所的实际杠杆/仓位模式。"""
    out = {
        "total_equity": 0.0,
        "free_margin": 0.0,
        "actual_leverage": 0.0,
        "isolated": False,
        "multi_assets": False,
    }
    try:
        balance = exchange.fetch_balance()
        usdt_info = balance.get("USDT", {}) if isinstance(balance, dict) else {}
        info = balance.get("info") if isinstance(balance, dict) and isinstance(balance.get("info"), dict) else {}
        multi_assets = bool(info.get("multiAssetsMargin"))

        usdt_total = float(usdt_info.get("total", 0.0) or 0.0)
        usdt_free = float(usdt_info.get("free", 0.0) or 0.0)
        info_margin_bal = float(info.get("totalMarginBalance", 0.0) or 0.0)
        info_wallet_bal = float(info.get("totalWalletBalance", 0.0) or 0.0)
        info_avail = float(info.get("availableBalance", 0.0) or 0.0)

        if multi_assets and info_margin_bal > 0:
            total_equity = max(usdt_total, info_margin_bal)
        else:
            total_equity = usdt_total if usdt_total > 0 else (info_margin_bal if info_margin_bal > 0 else info_wallet_bal)

        if multi_assets and info_avail > 0:
            free_margin = info_avail
        elif usdt_free > 0 and info_avail > 0:
            free_margin = min(usdt_free, info_avail)
        else:
            free_margin = max(usdt_free, info_avail)

        out["total_equity"] = float(total_equity)
        out["free_margin"] = float(free_margin)
        out["multi_assets"] = multi_assets

        if symbol:
            target_id = (config.normalize_symbol(symbol) or symbol).upper()
            positions = info.get("positions") if isinstance(info.get("positions"), list) else []
            for p in positions:
                if not isinstance(p, dict):
                    continue
                if str(p.get("symbol") or "").upper() == target_id:
                    try:
                        out["actual_leverage"] = float(p.get("leverage") or 0.0)
                    except Exception:
                        out["actual_leverage"] = 0.0
                    out["isolated"] = bool(p.get("isolated"))
                    break
    except Exception as e:
        print(f"[余额查询异常] {e}")
    return out


def ensure_symbol_leverage(exchange, symbol: str, target_leverage: int, actual_leverage: float = 0.0) -> float:
    """确认并同步交易对杠杆；若交易所拒绝修改，回退使用实际生效杠杆防止算错保证金。"""
    target = max(1, int(target_leverage))
    if actual_leverage > 0 and abs(actual_leverage - target) < 0.01:
        return float(actual_leverage)
    ccxt_sym = config.to_ccxt_symbol(symbol)
    try:
        exchange.set_leverage(target, ccxt_sym)
        return float(target)
    except Exception as e:
        print(f"  [{symbol} 杠杆同步提示] 尝试设为 {target}x 未生效 ({e})，按实际杠杆 {actual_leverage or target}x 计算保证金上限")
        if actual_leverage > 0:
            return float(actual_leverage)
        return float(target)


def get_symbol_min_notional(exchange, symbol: str) -> float:
    ccxt_sym = config.to_ccxt_symbol(symbol)
    try:
        mkt = exchange.market(ccxt_sym)
        limits = mkt.get("limits") if isinstance(mkt, dict) else {}
        cost_min = float(((limits or {}).get("cost") or {}).get("min") or 0.0)
        return max(5.0, cost_min)
    except Exception:
        return 5.0


def format_exchange_amount_floor(exchange, symbol: str, raw_amount: float) -> float:
    """向下取整到交易所允许的最小数量精度，避免四舍五入进位导致保证金略微超限。"""
    if raw_amount <= 0 or not np.isfinite(raw_amount):
        return 0.0
    probe = float(raw_amount)
    for factor in (1.0, 0.995, 0.985, 0.96, 0.90):
        amt = format_exchange_amount(exchange, symbol, probe * factor)
        if amt <= raw_amount + 1e-12:
            return amt
    return 0.0


def compute_per_trade_margin_cap(
    total_equity: float,
    free_margin: float,
    effective_leverage: float,
    max_concurrent_positions: int = 3,
    portfolio_margin_utilization: float = 0.85,
    min_notional: float = 5.0,
    margin_safety_ratio: float = 0.88,
) -> float:
    """按账户总权益与最大并发持仓槽位动态分配单笔保证金上限，随总资金自动放大或收缩，并在小资金账户自动保障最小名义开仓需求。"""
    if total_equity <= 0 or effective_leverage <= 0:
        return 0.0
    slots = max(1, int(max_concurrent_positions or 1))
    util = min(0.95, max(0.20, float(portfolio_margin_utilization or 0.85)))
    base_slot_margin = (total_equity * util) / slots
    usable_free = max(0.0, free_margin * margin_safety_ratio)
    min_margin_for_exchange = (min_notional / effective_leverage) * 1.12

    if base_slot_margin < min_margin_for_exchange and usable_free >= min_margin_for_exchange:
        # 极小资金账户保护：若均分槽位低于交易所最小下单名义要求且可用余额允许，自动补足至可合法成交的最小保证金
        return min(usable_free, min_margin_for_exchange * 1.05)

    if usable_free > 0:
        return min(base_slot_margin, usable_free)
    return base_slot_margin


def compute_safe_order_qty(
    total_equity: float,
    free_margin: float,
    entry_price: float,
    risk_distance: float,
    risk_per_trade: float,
    effective_leverage: float,
    min_notional: float = 5.0,
    margin_safety_ratio: float = 0.88,
    max_concurrent_positions: int = 3,
    open_pos_count: int = 0,
    portfolio_margin_utilization: float = 0.85,
) -> dict:
    """结合账户总金额动态保证金配额、1%以损定仓与实时可用保证金(free_margin)计算安全下单量。"""
    if entry_price <= 0 or risk_distance <= 0 or total_equity <= 0 or effective_leverage <= 0:
        return {
            "raw_qty": 0.0,
            "clipped_by_margin": False,
            "clipped_by_budget": False,
            "margin_insufficient": True,
            "required_margin": 0.0,
            "per_trade_margin_cap": 0.0,
        }

    qty_by_risk = (total_equity * risk_per_trade) / risk_distance
    qty_by_equity = (total_equity * effective_leverage) / entry_price
    per_trade_margin_cap = compute_per_trade_margin_cap(
        total_equity=total_equity,
        free_margin=free_margin,
        effective_leverage=effective_leverage,
        max_concurrent_positions=max_concurrent_positions,
        portfolio_margin_utilization=portfolio_margin_utilization,
        min_notional=min_notional,
        margin_safety_ratio=margin_safety_ratio,
    )
    qty_by_budget = (per_trade_margin_cap * effective_leverage) / entry_price
    usable_margin = max(0.0, free_margin * margin_safety_ratio)
    qty_by_margin = (usable_margin * effective_leverage) / entry_price

    raw_qty = min(qty_by_risk, qty_by_equity, qty_by_budget, qty_by_margin)
    clipped_by_margin = qty_by_margin < min(qty_by_risk, qty_by_equity, qty_by_budget)
    clipped_by_budget = (not clipped_by_margin) and (qty_by_budget < min(qty_by_risk, qty_by_equity))
    min_margin_needed = (min_notional / effective_leverage) / max(margin_safety_ratio, 0.5)
    margin_insufficient = (usable_margin * effective_leverage) < min_notional

    return {
        "raw_qty": max(0.0, raw_qty),
        "qty_by_risk": qty_by_risk,
        "qty_by_budget": qty_by_budget,
        "qty_by_margin": qty_by_margin,
        "clipped_by_margin": clipped_by_margin,
        "clipped_by_budget": clipped_by_budget,
        "margin_insufficient": margin_insufficient,
        "required_margin": (raw_qty * entry_price) / effective_leverage,
        "per_trade_margin_cap": per_trade_margin_cap,
        "min_margin_needed": min_margin_needed,
        "open_pos_count": int(max(0, open_pos_count)),
    }


def fetch_positions_map(exchange, symbols: list[str]) -> dict[str, dict]:
    """一次查询多个标的持仓，最小化私有 REST API 权重开销"""
    ccxt_list = [config.to_ccxt_symbol(s) for s in symbols]
    ccxt_to_raw = {config.to_ccxt_symbol(s): s for s in symbols}
    result = {
        s: {"has_pos": False, "side": None, "contracts": 0.0, "entry_price": 0.0, "pnl": 0.0}
        for s in symbols
    }
    try:
        positions = exchange.fetch_positions(ccxt_list)
        for pos in positions:
            pos_sym = pos.get("symbol")
            raw_sym = ccxt_to_raw.get(pos_sym)
            if not raw_sym:
                # 兜底按 info.symbol 匹配
                info_sym = str((pos.get("info") or {}).get("symbol", "")).upper()
                if info_sym in result:
                    raw_sym = info_sym
            if not raw_sym:
                continue
            contracts = float(pos.get("contracts", 0.0) or 0.0)
            if abs(contracts) > 0.00001:
                result[raw_sym] = {
                    "has_pos": True,
                    "side": pos.get("side"),
                    "contracts": contracts,
                    "entry_price": float(pos.get("entryPrice", 0.0) or 0.0),
                    "pnl": float(pos.get("unrealizedPnl", 0.0) or 0.0),
                }
        return result
    except Exception as e:
        err_str = str(e)
        if extract_ban_wait_seconds(err_str) > 0:
            raise
        print(f"[持仓查询异常] {e}")
        return {s: {**v, "error": True} for s, v in result.items()}


def _call_first_exchange_method(exchange, method_names: tuple[str, ...], params: dict):
    for name in method_names:
        fn = getattr(exchange, name, None)
        if callable(fn):
            return fn(params)
    return None


def fetch_all_symbol_open_orders(exchange, ccxt_sym: str) -> list[dict]:
    """统一拉取普通挂单与币安合约 Algo/条件单（STOP_MARKET / TAKE_PROFIT_MARKET），按订单 ID 去重"""
    try:
        market_id = exchange.market(ccxt_sym).get("id")
    except Exception:
        market_id = None
    if not market_id:
        market_id = ccxt_sym.split(":")[0].replace("/", "")

    collected: list[dict] = []

    def _add_order(oid_val, order_type: str, is_algo: bool, raw_obj):
        if oid_val is None:
            return
        oid_str = str(oid_val).strip()
        if not oid_str:
            return
        collected.append({
            "id": oid_str,
            "type": str(order_type or ("conditional" if is_algo else "unknown")),
            "is_algo": bool(is_algo),
            "raw": raw_obj,
        })

    # 1. 标准未成交挂单
    try:
        std_orders = exchange.fetch_open_orders(ccxt_sym) or []
        for o in std_orders:
            info = o.get("info") if isinstance(o, dict) else {}
            info = info if isinstance(info, dict) else {}
            otype = str(o.get("type") or info.get("type") or info.get("orderType") or "")
            is_algo = bool(
                info.get("algoId")
                or o.get("triggerPrice")
                or o.get("stopPrice")
                or any(k in otype.upper() for k in ("STOP", "TAKE_PROFIT", "CONDITIONAL"))
            )
            _add_order(o.get("id") or info.get("algoId") or info.get("orderId"), otype, is_algo, o)
    except Exception as fe:
        if extract_ban_wait_seconds(str(fe)) > 0:
            raise
        print(f"  [{ccxt_sym} 挂单查询] fetch_open_orders 异常: {fe}")

    # 2. CCXT 条件/Algo 触发单接口（Binance Futures 2025+ Algo Order 迁入后必须带 trigger/stop 参数）
    for param in ({"trigger": True}, {"stop": True}):
        try:
            trig_orders = exchange.fetch_open_orders(ccxt_sym, params=param) or []
            if isinstance(trig_orders, list):
                for o in trig_orders:
                    info = o.get("info") if isinstance(o, dict) else {}
                    info = info if isinstance(info, dict) else {}
                    otype = str(info.get("orderType") or o.get("type") or "CONDITIONAL")
                    _add_order(o.get("id") or info.get("algoId") or info.get("orderId"), otype, True, o)
        except Exception as te:
            if extract_ban_wait_seconds(str(te)) > 0:
                raise

    # 3. 币安原生 Algo 条件单查询端点 GET /fapi/v1/openAlgoOrders
    try:
        raw_algo = _call_first_exchange_method(
            exchange,
            ("fapiPrivateGetOpenAlgoOrders", "fapiPrivate_get_open_algo_orders", "fapiPrivateV1GetOpenAlgoOrders"),
            {"symbol": market_id},
        )
        if isinstance(raw_algo, list):
            for ro in raw_algo:
                if not isinstance(ro, dict):
                    continue
                status = str(ro.get("algoStatus") or "").upper()
                if status and status not in ("NEW", "WORKING"):
                    continue
                oid = ro.get("algoId") or ro.get("orderId")
                otype = str(ro.get("orderType") or ro.get("algoType") or "ALGO_CONDITIONAL")
                _add_order(oid, otype, True, ro)
    except Exception as ae:
        if extract_ban_wait_seconds(str(ae)) > 0:
            raise

    # 4. 币安原生普通挂单查询端点 GET /fapi/v1/openOrders
    try:
        raw_open = _call_first_exchange_method(
            exchange,
            ("fapiPrivateGetOpenOrders", "fapiPrivate_get_open_orders", "fapiPrivateV1GetOpenOrders"),
            {"symbol": market_id},
        )
        if isinstance(raw_open, list):
            for ro in raw_open:
                if not isinstance(ro, dict):
                    continue
                oid = ro.get("orderId") or ro.get("algoId")
                otype = str(ro.get("type") or ro.get("origType") or "")
                is_algo = any(k in otype.upper() for k in ("STOP", "TAKE_PROFIT", "TRAILING"))
                _add_order(oid, otype, is_algo, ro)
    except Exception as oe:
        if extract_ban_wait_seconds(str(oe)) > 0:
            raise

    # 按 ID 去重，保留 is_algo=True 标记
    dedup: dict[str, dict] = {}
    for item in collected:
        oid = item["id"]
        if oid not in dedup:
            dedup[oid] = item
        elif item["is_algo"]:
            dedup[oid]["is_algo"] = True
            if item["type"]:
                dedup[oid]["type"] = item["type"]
    return list(dedup.values())


def serialize_open_orders(symbol: str, orders: list[dict]) -> list[dict]:
    serialized: list[dict] = []
    now_ms = int(time.time() * 1000)
    for o in orders:
        if not isinstance(o, dict) or not o.get("id"):
            continue
        raw = o.get("raw") if isinstance(o.get("raw"), dict) else {}
        info = raw.get("info") if isinstance(raw.get("info"), dict) else {}
        try:
            price = float(raw.get("price") or info.get("price") or 0.0)
        except Exception:
            price = 0.0
        try:
            stop_price = float(
                raw.get("stopPrice")
                or raw.get("triggerPrice")
                or info.get("stopPrice")
                or info.get("triggerPrice")
                or 0.0
            )
        except Exception:
            stop_price = 0.0
        try:
            amount = float(
                raw.get("amount")
                or raw.get("origQty")
                or raw.get("quantity")
                or info.get("origQty")
                or info.get("quantity")
                or 0.0
            )
        except Exception:
            amount = 0.0
        try:
            ts_val = int(
                raw.get("timestamp")
                or raw.get("time")
                or raw.get("createTime")
                or info.get("time")
                or info.get("createTime")
                or now_ms
            )
        except Exception:
            ts_val = now_ms

        serialized.append({
            "id": str(o["id"]),
            "symbol": symbol,
            "type": str(o.get("type") or raw.get("type") or info.get("orderType") or ""),
            "side": str(raw.get("side") or info.get("side") or ""),
            "price": price,
            "stopPrice": stop_price,
            "amount": amount,
            "isAlgo": bool(o.get("is_algo")),
            "reduceOnly": bool(raw.get("reduceOnly") or info.get("reduceOnly")),
            "timestamp": ts_val,
        })
    return serialized


def cancel_all_symbol_orders(exchange, ccxt_sym: str) -> int:
    """使用 CCXT 标准接口 + 条件单参数 + 币安 Algo 原生接口彻底清空所有常规挂单与止盈止损单，返回清理后残留数量"""
    print(f"  [{ccxt_sym} 挂单清理] 正在执行全量撤单（含常规挂单与 Algo 条件止盈止损单）...")
    try:
        market_id = exchange.market(ccxt_sym).get("id")
    except Exception:
        market_id = None
    if not market_id:
        market_id = ccxt_sym.split(":")[0].replace("/", "")

    # 1. 常规全撤
    try:
        res = exchange.cancel_all_orders(ccxt_sym)
        print(f"  [{ccxt_sym} 挂单清理] 常规全撤完成: {res}")
    except Exception as e:
        print(f"  [{ccxt_sym} 挂单清理] 常规 cancel_all_orders 提示: {e}")

    try:
        _call_first_exchange_method(
            exchange,
            ("fapiPrivateDeleteAllOpenOrders", "fapiPrivate_delete_all_open_orders", "fapiPrivateV1DeleteAllOpenOrders"),
            {"symbol": market_id},
        )
    except Exception:
        pass

    # 2. 条件单 / Algo 全撤（STOP_MARKET / TAKE_PROFIT_MARKET）
    for trig_param in ({"trigger": True}, {"stop": True}):
        try:
            trig_res = exchange.cancel_all_orders(ccxt_sym, params=trig_param)
            print(f"  [{ccxt_sym} 挂单清理] 条件全撤 {trig_param} 完成: {trig_res}")
        except Exception:
            pass

    try:
        algo_res = _call_first_exchange_method(
            exchange,
            ("fapiPrivateDeleteAlgoOpenOrders", "fapiPrivate_delete_algo_open_orders", "fapiPrivateV1DeleteAlgoOpenOrders"),
            {"symbol": market_id},
        )
        if algo_res is not None:
            print(f"  [{ccxt_sym} 挂单清理] 币安原生 AlgoOpenOrders 全撤完成: {algo_res}")
    except Exception as ae:
        print(f"  [{ccxt_sym} 挂单清理] AlgoOpenOrders 全撤提示: {ae}")

    # 3. 二次扫描剩余孤儿挂单并逐笔精准强撤（自动区分普通 orderId 与条件 algoId）
    try:
        remaining = fetch_all_symbol_open_orders(exchange, ccxt_sym)
        if not remaining:
            print(f"  [{ccxt_sym} 挂单清理] 所有常规挂单及条件止盈止损单已彻底清空。")
            return 0

        for order in remaining:
            oid = order["id"]
            otype = order.get("type", "unknown")
            is_algo = bool(order.get("is_algo"))
            print(f"  [{ccxt_sym} 逐笔强撤] 发现残留挂单 ID: {oid} (类型: {otype}, Algo条件单: {is_algo})，正在撤销...")
            cancelled = False
            last_err = None

            if is_algo:
                # Algo 条件单优先走 trigger/stop 与 DELETE /fapi/v1/algoOrder
                for p in ({"trigger": True}, {"stop": True}):
                    try:
                        exchange.cancel_order(oid, ccxt_sym, params=p)
                        print(f"  [{ccxt_sym} 逐笔强撤] ✅ 条件单 ID {oid} 已通过 {p} 成功撤销")
                        cancelled = True
                        break
                    except Exception as ce:
                        last_err = ce
                if not cancelled:
                    try:
                        algo_payload = {"algoId": int(oid) if oid.isdigit() else oid}
                        del_res = _call_first_exchange_method(
                            exchange,
                            ("fapiPrivateDeleteAlgoOrder", "fapiPrivate_delete_algo_order", "fapiPrivateV1DeleteAlgoOrder"),
                            algo_payload,
                        )
                        if del_res is not None:
                            print(f"  [{ccxt_sym} 逐笔强撤] ✅ 条件单 ID {oid} 已通过原生 DELETE /fapi/v1/algoOrder 撤销: {del_res}")
                            cancelled = True
                    except Exception as ae:
                        last_err = ae
            else:
                try:
                    exchange.cancel_order(oid, ccxt_sym)
                    print(f"  [{ccxt_sym} 逐笔强撤] ✅ 常规订单 ID {oid} 已成功撤销")
                    cancelled = True
                except Exception as ce:
                    last_err = ce
                    # 若常规撤单返回 -2011，可能是归类为 Algo 条件单，自动补试 trigger 与 algoOrder
                    for p in ({"trigger": True}, {"stop": True}):
                        try:
                            exchange.cancel_order(oid, ccxt_sym, params=p)
                            print(f"  [{ccxt_sym} 逐笔强撤] ✅ 订单 ID {oid} 已通过 {p} 成功撤销")
                            cancelled = True
                            break
                        except Exception as ce2:
                            last_err = ce2
                    if not cancelled:
                        try:
                            algo_payload = {"algoId": int(oid) if oid.isdigit() else oid}
                            del_res = _call_first_exchange_method(
                                exchange,
                                ("fapiPrivateDeleteAlgoOrder", "fapiPrivate_delete_algo_order", "fapiPrivateV1DeleteAlgoOrder"),
                                algo_payload,
                            )
                            if del_res is not None:
                                print(f"  [{ccxt_sym} 逐笔强撤] ✅ 订单 ID {oid} 已通过原生 algoOrder 撤销: {del_res}")
                                cancelled = True
                        except Exception as ae2:
                            last_err = ae2

            if not cancelled and last_err is not None:
                print(f"  [{ccxt_sym} 逐笔强撤] 订单 ID {oid} 撤单返回: {last_err}")

        # 4. 最终核验交易所是否还有真正未撤掉的挂单
        remaining_after = fetch_all_symbol_open_orders(exchange, ccxt_sym)
        if not remaining_after:
            print(f"  [{ccxt_sym} 挂单清理] ✅ 二次核验通过：交易所已无任何残留挂单。")
        else:
            print(f"  [{ccxt_sym} 挂单清理警告] ⚠️ 二次核验仍发现 {len(remaining_after)} 个挂单未撤销: {[x['id'] for x in remaining_after]}")
        return len(remaining_after)
    except Exception as outer_e:
        print(f"  [{ccxt_sym} 挂单清理异常] {outer_e}")
        return -1


def _cancel_single_order(exchange, ccxt_sym: str, order: dict) -> bool:
    oid = str(order.get("id") or "").strip()
    if not oid:
        return False
    is_algo = bool(order.get("is_algo") or order.get("isAlgo"))
    if is_algo:
        for p in ({"trigger": True}, {"stop": True}):
            try:
                exchange.cancel_order(oid, ccxt_sym, params=p)
                return True
            except Exception:
                pass
        try:
            algo_payload = {"algoId": int(oid) if oid.isdigit() else oid}
            del_res = _call_first_exchange_method(
                exchange,
                ("fapiPrivateDeleteAlgoOrder", "fapiPrivate_delete_algo_order", "fapiPrivateV1DeleteAlgoOrder"),
                algo_payload,
            )
            if del_res is not None:
                return True
        except Exception:
            pass
    else:
        try:
            exchange.cancel_order(oid, ccxt_sym)
            return True
        except Exception:
            for p in ({"trigger": True}, {"stop": True}):
                try:
                    exchange.cancel_order(oid, ccxt_sym, params=p)
                    return True
                except Exception:
                    pass
            try:
                algo_payload = {"algoId": int(oid) if oid.isdigit() else oid}
                del_res = _call_first_exchange_method(
                    exchange,
                    ("fapiPrivateDeleteAlgoOrder", "fapiPrivate_delete_algo_order", "fapiPrivateV1DeleteAlgoOrder"),
                    algo_payload,
                )
                if del_res is not None:
                    return True
            except Exception:
                pass
    return False


def replace_symbol_sl_order(
    exchange,
    symbol: str,
    ccxt_sym: str,
    opposite_side: str,
    qty: float,
    new_sl_price: float,
    current_open_orders: list[dict],
):
    """安全先挂新 STOP_MARKET 止损单，再仅撤销旧 STOP 止损单，全程保留 TAKE_PROFIT_MARKET 止盈单。"""
    sl_px = format_exchange_price(exchange, symbol, float(new_sl_price))
    sl_qty = format_exchange_amount(exchange, symbol, float(qty))
    if sl_qty <= 0 or sl_px <= 0:
        return None, 0

    new_sl_order = exchange.create_order(
        symbol=ccxt_sym,
        type="STOP_MARKET",
        side=opposite_side,
        amount=sl_qty,
        params={"stopPrice": sl_px, "reduceOnly": True},
    )
    new_id = str(new_sl_order.get("id") or "")
    canceled_cnt = 0
    for ord_item in current_open_orders:
        otype = str(ord_item.get("type") or "").upper()
        oid = str(ord_item.get("id") or "")
        if not oid or oid == new_id:
            continue
        if "STOP" in otype and "TAKE_PROFIT" not in otype:
            if _cancel_single_order(exchange, ccxt_sym, ord_item):
                canceled_cnt += 1
    return new_sl_order, canceled_cnt


def enrich_closed_position_summary(
    exchange,
    symbol: str,
    ccxt_sym: str,
    meta: dict | None,
    fallback_px: float = 0.0,
) -> dict:
    """结合持仓元信息与交易所近期成交流水，精确归因平仓价、已实现净盈亏、手续费、R倍数与平仓类型。"""
    meta = meta if isinstance(meta, dict) else {}
    side_str = str(meta.get("side") or "").lower()
    is_long = side_str != "short"
    direction_code = "LONG" if is_long else "SHORT"
    entry_px = float(meta.get("entry_price") or 0.0)
    init_risk = float(meta.get("initial_risk") or 0.0)
    tp_px = float(meta.get("tp_price") or 0.0)
    qty_est = float(meta.get("qty") or 0.0)
    opened_ms = int(meta.get("opened_ms") or 0)
    engine = str(meta.get("engine") or "")
    be_locked = bool(meta.get("be_locked"))

    close_side = "sell" if is_long else "buy"
    exit_px = float(fallback_px or 0.0)
    realized_pnl: float | None = None
    total_fee = 0.0
    matched_qty = 0.0
    weighted_px_sum = 0.0

    try:
        recent_trades = exchange.fetch_my_trades(ccxt_sym, limit=20) or []
        min_ts = (opened_ms - 15_000) if opened_ms > 0 else int((time.time() - 12 * 3600) * 1000)
        for tr in recent_trades:
            ts = int(tr.get("timestamp") or 0)
            if ts < min_ts:
                continue
            info = tr.get("info") if isinstance(tr.get("info"), dict) else {}
            fee_obj = tr.get("fee") if isinstance(tr.get("fee"), dict) else {}
            fee_cost = float(fee_obj.get("cost") or info.get("commission") or 0.0)
            fee_curr = str(fee_obj.get("currency") or info.get("commissionAsset") or "").upper()
            if fee_curr in ("", "USDT") and fee_cost > 0:
                total_fee += fee_cost

            tr_side = str(tr.get("side") or "").lower()
            try:
                rpnl = float(info.get("realizedPnl") or 0.0)
            except Exception:
                rpnl = 0.0

            is_closing_fill = (tr_side == close_side) or (abs(rpnl) > 1e-9)
            if is_closing_fill:
                amt = float(tr.get("amount") or 0.0)
                px = float(tr.get("price") or 0.0)
                if amt > 0 and px > 0:
                    matched_qty += amt
                    weighted_px_sum += amt * px
                if abs(rpnl) > 1e-9:
                    realized_pnl = (realized_pnl or 0.0) + rpnl
    except Exception as fetch_err:
        if extract_ban_wait_seconds(str(fetch_err)) > 0:
            raise

    if matched_qty > 0 and weighted_px_sum > 0:
        exit_px = format_exchange_price(exchange, symbol, weighted_px_sum / matched_qty)
    elif exit_px > 0:
        exit_px = format_exchange_price(exchange, symbol, exit_px)

    if realized_pnl is None and entry_px > 0 and exit_px > 0 and qty_est > 0:
        sign = 1.0 if is_long else -1.0
        realized_pnl = sign * (exit_px - entry_px) * qty_est

    net_pnl = round(float(realized_pnl - total_fee), 4) if realized_pnl is not None else None
    pnl_r = None
    if init_risk > 0 and entry_px > 0 and exit_px > 0:
        sign = 1.0 if is_long else -1.0
        pnl_r = round(sign * (exit_px - entry_px) / init_risk, 2)

    if tp_px > 0 and exit_px > 0 and abs(exit_px - tp_px) / tp_px <= 0.0025:
        exit_reason = "TP"
    elif be_locked and pnl_r is not None and pnl_r > 0.05:
        exit_reason = "TRAIL"
    elif pnl_r is not None and pnl_r >= 1.75:
        exit_reason = "TP"
    elif pnl_r is not None and pnl_r < 0:
        exit_reason = "SL"
    elif net_pnl is not None:
        exit_reason = "TP" if net_pnl > 0 else "SL"
    else:
        exit_reason = "CLOSED"

    return {
        "direction": direction_code if meta.get("side") else None,
        "strategyEngine": engine or None,
        "entryPrice": round(entry_px, 6) if entry_px > 0 else None,
        "exitPrice": round(exit_px, 6) if exit_px > 0 else None,
        "contracts": round(matched_qty if matched_qty > 0 else qty_est, 6) or None,
        "pnl": round(net_pnl, 2) if net_pnl is not None else None,
        "fee": round(total_fee, 4) if total_fee > 0 else 0.0,
        "pnlR": pnl_r,
        "exitReason": exit_reason,
    }


def run_live_bot():

    active_symbols = config.load_active_symbols()
    active_engines_list = []
    if getattr(config, "ENABLE_FIB_ENGINE", True):
        active_engines_list.append("黄金回踩(Fib)")
    if getattr(config, "ENABLE_SQUEEZE_ENGINE", True):
        active_engines_list.append("挤压突破(Squeeze)")
    if getattr(config, "ENABLE_SWEEP_ENGINE", True):
        active_engines_list.append("扫损收回(Sweep)")
    print("=" * 60)
    print(f"币安多币种三引擎多周期自适应实盘守护进程启动 ({', '.join(active_symbols)})")
    print(f"行情通道: {build_combined_ws_url(active_symbols)}")
    print(
        f"信号模式: {getattr(config, 'SIGNAL_TIMEFRAME_MODE', 'auto_mtf')} | "
        f"启用引擎: {' + '.join(active_engines_list) or '默认'} | "
        f"移动追踪锁盈: {'开启 (+1.75R锁+0.45R / +2.25R ATR追踪)' if getattr(config, 'TRAILING_STOP_ENABLED', True) else '关闭'}"
    )
    startup_max_slots = config.resolve_max_concurrent_positions(len(active_symbols))
    print(
        f"止损锚定: {config.SL_FIB_LEVEL} | 止盈扩展: {config.TP_FIB_EXT} | 单笔风险: {config.RISK_PER_TRADE * 100}% | "
        f"最大并发持仓: {startup_max_slots} (按监控 {len(active_symbols)} 个币种自动调节)"
    )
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

    exchange = init_exchange(active_symbols)
    global_state["exchange"] = exchange

    # 读取已有历史事件与每币种上次状态，避免重启清空战报流水
    initial_events = []
    old_symbol_states = {}
    if os.path.exists(config.BOT_STATE_PATH):
        try:
            with open(config.BOT_STATE_PATH, "r", encoding="utf-8") as f:
                old_state = json.load(f)
                if isinstance(old_state.get("recentEvents"), list):
                    clean_events = []
                    for ev in old_state["recentEvents"][:60]:
                        if not isinstance(ev, dict):
                            continue
                        title = ev.get("title", "")
                        detail = ev.get("detail", "")
                        ev_sym = ev.get("symbol", "")
                        if "持仓已平仓 · 自动清理残留挂单" in title and "清理" not in detail:
                            has_filled_event = any(
                                other.get("type") == "order_filled" and other.get("symbol") == ev_sym
                                for other in old_state["recentEvents"]
                            )
                            if not has_filled_event:
                                continue
                        clean_events.append(ev)
                    initial_events = clean_events
                if isinstance(old_state.get("symbolStates"), dict):
                    old_symbol_states = old_state["symbolStates"]
        except Exception:
            pass

    #     sym_states: dict[str, dict] = {}
    sym_locks: dict[str, threading.Lock] = {}

    def init_symbol_context(sym: str):
        if sym in sym_states:
            return
        sym_locks[sym] = threading.Lock()
        payload = load_or_train_model(sym)
        buf = seed_kline_buffer(sym, limit=650)
        prev_snap = old_symbol_states.get(sym) if isinstance(old_symbol_states.get(sym), dict) else {}
        prev_pos = prev_snap.get("position") if isinstance(prev_snap.get("position"), dict) else {}
        initial_has_pos = bool(prev_pos.get("hasPos", False))

        initial_pos_dict = {
            "hasPos": initial_has_pos,
            "side": prev_pos.get("side"),
            "contracts": float(prev_pos.get("contracts", 0.0) or 0.0),
            "entryPrice": float(prev_pos.get("entryPrice", 0.0) or 0.0),
            "pnl": float(prev_pos.get("pnl", 0.0) or 0.0),
        }
        initial_open_orders = prev_snap.get("openOrders") if isinstance(prev_snap.get("openOrders"), list) else []
        if global_state.get("exchange"):
            try:
                ccxt_s = config.to_ccxt_symbol(sym)
                real_pos = fetch_positions_map(global_state["exchange"], [sym]).get(sym, {})
                if real_pos and not real_pos.get("error"):
                    initial_has_pos = bool(real_pos.get("has_pos", False))
                    initial_pos_dict = {
                        "hasPos": initial_has_pos,
                        "side": real_pos.get("side"),
                        "contracts": float(real_pos.get("contracts", 0.0) or 0.0),
                        "entryPrice": float(real_pos.get("entry_price", 0.0) or 0.0),
                        "pnl": float(real_pos.get("pnl", 0.0) or 0.0),
                    }
                init_ords = fetch_all_symbol_open_orders(global_state["exchange"], ccxt_s)
                initial_open_orders = serialize_open_orders(sym, init_ords)
            except Exception:
                pass

        sym_states[sym] = {
            "symbol": sym,
            "model_payload": payload,
            "kline_buffer": buf,
            "last_processed_ts": buf[-1]["ts"] if len(buf) > 0 else 0,
            "last_15m_ts": 0,
            "last_retrain_time": datetime.now(timezone.utc),
            "had_open_position": initial_has_pos,
            "forming_bar": None,
            "first_packet_logged": False,
            "last_watchdog_rest_ts": 0,
            "last_price": buf[-1]["close"] if len(buf) > 0 else 0.0,
            "last_bar": prev_snap.get("lastBar"),
            "position": initial_pos_dict,
            "open_orders": initial_open_orders,
            "active_trade_meta": None,
        }

    for sym in active_symbols:
        init_symbol_context(sym)

    global_state["symbols"] = list(active_symbols)
    global_state["recent_events"] = initial_events

    state_write_lock = threading.Lock()
    #     symbols_lock = threading.Lock()
    bar_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="bar_worker")

    def build_symbol_snapshot(s_ctx: dict) -> dict:
        payload_model = s_ctx["model_payload"]
        base_params = payload_model.get("best_params") or default_base_params()
        last_bar_snap = s_ctx.get("last_bar") or {}
        regime = last_bar_snap.get("regime") or "BALANCED"
        regime_label = last_bar_snap.get("regimeLabel") or REGIME_LABELS.get(regime, regime)
        use_adapt = bool(getattr(config, "ADAPTIVE_PARAMS_ENABLED", True))
        active_ap = (
            adapt_params_for_regime(base_params, regime)
            if use_adapt
            else base_params
        )
        base_th = float(payload_model.get("threshold", 0.50))
        val_exp_r = float(payload_model.get("val_expectancy_r") or 0.0)
        effective_th = (
            float(last_bar_snap["effectiveThreshold"])
            if last_bar_snap.get("effectiveThreshold") is not None
            else (adapt_threshold_for_regime(base_th, regime, val_exp_r) if use_adapt else base_th)
        )
        adaptive_params_camel = last_bar_snap.get("adaptiveParams") or {
            "microRevAtr": float(active_ap["micro_rev_atr"]),
            "microMinWaveAtr": float(active_ap["micro_min_wave_atr"]),
            "fibMin": float(active_ap["fib_min"]),
            "fibMax": float(active_ap["fib_max"]),
            "slFibLevel": float(active_ap.get("sl_fib_level", config.SL_FIB_LEVEL)),
            "slAtrBuffer": float(active_ap.get("sl_atr_buffer", getattr(config, "SL_ATR_BUFFER", 0.60))),
            "tpFibExt": float(active_ap["tp_fib_ext"]),
            "minRrr": float(active_ap["min_rrr"]),
            "minSlPct": float(active_ap["min_sl_pct"]),
        }
        return {
            "symbol": s_ctx["symbol"],
            "lastPrice": float(s_ctx.get("last_price") or 0.0),
            "modelThreshold": effective_th,
            "baseThreshold": base_th,
            "effectiveThreshold": effective_th,
            "valExpectancyR": round(val_exp_r, 3),
            "modelTrainedAt": str(payload_model.get("trained_at", "")),
            "regime": regime,
            "regimeLabel": regime_label,
            "adaptiveParams": adaptive_params_camel,
            "optSummary": payload_model.get("opt_summary") or {},
            "lastBar": s_ctx.get("last_bar"),
            "position": s_ctx.get("position")
            or {"hasPos": False, "side": None, "contracts": 0.0, "entryPrice": 0.0, "pnl": 0.0},
            "openOrders": list(s_ctx.get("open_orders") or []),
        }

    def persist_bot_state():
        with state_write_lock:
            try:
                os.makedirs(config.DATA_DIR, exist_ok=True)
                with symbols_lock:
                    cur_symbols = list(global_state["symbols"])
                symbol_states_out = {}
                all_open_orders: list[dict] = []
                for sym in cur_symbols:
                    if sym in sym_states:
                        snap_item = build_symbol_snapshot(sym_states[sym])
                        symbol_states_out[sym] = snap_item
                        all_open_orders.extend(snap_item.get("openOrders") or [])

                primary_sym = cur_symbols[0] if cur_symbols else config.SYMBOL_RAW
                primary_snap = symbol_states_out.get(primary_sym) or {
                    "symbol": primary_sym,
                    "lastPrice": 0.0,
                    "modelThreshold": 0.50,
                    "baseThreshold": 0.50,
                    "effectiveThreshold": 0.50,
                    "valExpectancyR": 0.0,
                    "modelTrainedAt": "",
                    "regime": "BALANCED",
                    "regimeLabel": REGIME_LABELS["BALANCED"],
                    "adaptiveParams": {},
                    "optSummary": {},
                    "lastBar": None,
                    "position": {"hasPos": False, "side": None, "contracts": 0.0, "entryPrice": 0.0, "pnl": 0.0},
                    "openOrders": [],
                }

                dynamic_max_slots = config.resolve_max_concurrent_positions(len(cur_symbols))
                snapshot = {
                    "updatedAt": int(time.time() * 1000),
                    "mode": "demo" if config.DEMO_MODE else "live",
                    "symbol": primary_snap["symbol"],
                    "symbols": cur_symbols,
                    "interval": config.TIMEFRAME,
                    "wsConnected": bool(global_state["ws_connected"]),
                    "wsPacketCount": int(global_state["ws_msg_count"]),
                    "lastPrice": primary_snap["lastPrice"],
                    "modelThreshold": primary_snap["modelThreshold"],
                    "baseThreshold": primary_snap.get("baseThreshold", primary_snap["modelThreshold"]),
                    "effectiveThreshold": primary_snap.get("effectiveThreshold", primary_snap["modelThreshold"]),
                    "valExpectancyR": primary_snap.get("valExpectancyR", 0.0),
                    "modelTrainedAt": primary_snap["modelTrainedAt"],
                    "adaptiveEnabled": bool(getattr(config, "ADAPTIVE_PARAMS_ENABLED", True)),
                    "regime": primary_snap["regime"],
                    "regimeLabel": primary_snap["regimeLabel"],
                    "adaptiveParams": primary_snap["adaptiveParams"],
                    "optSummary": primary_snap["optSummary"],
                    "telegramConfigured": notifier.is_configured,
                    "telegramBound": notifier.is_bound,
                    "maxConcurrentPositions": dynamic_max_slots,
                    "autoMaxPositionsBySymbols": bool(getattr(config, "AUTO_MAX_POSITIONS_BY_SYMBOLS", True)),
                    "lastBar": primary_snap["lastBar"],
                    "position": primary_snap["position"],
                    "symbolStates": symbol_states_out,
                    "openOrders": all_open_orders,
                    "accountMargin": global_state.get("account_margin"),
                    "recentEvents": global_state["recent_events"][:60],
                }
                tmp_path = f"{config.BOT_STATE_PATH}.tmp"
                with open(tmp_path, "w", encoding="utf-8") as f:
                    json.dump(snapshot, f, ensure_ascii=False)
                os.replace(tmp_path, config.BOT_STATE_PATH)
            except Exception as write_err:
                print(f"[状态持久化提示] {write_err}")

    def add_bot_event(symbol: str, event_type: str, title: str, detail: str, meta: dict | None = None):
        with state_write_lock:
            evt = {
                "id": f"{symbol}-{int(time.time() * 1000)}-{len(global_state['recent_events'])}",
                "timestamp": int(time.time() * 1000),
                "symbol": symbol,
                "type": event_type,
                "title": f"[{symbol}] {title}" if not title.startswith("[") else title,
                "detail": detail,
            }
            if isinstance(meta, dict):
                for k, v in meta.items():
                    if v is not None:
                        evt[k] = v
            global_state["recent_events"].insert(0, evt)
            global_state["recent_events"] = global_state["recent_events"][:60]
        persist_bot_state()

    # 首次启动检测真实持仓与写入初始状态
    try:
        pos_map = fetch_positions_map(exchange, active_symbols)
        for sym, pos_info in pos_map.items():
            if sym in sym_states and not pos_info.get("error"):
                sym_states[sym]["had_open_position"] = bool(pos_info.get("has_pos"))
                sym_states[sym]["position"] = {
                    "hasPos": bool(pos_info.get("has_pos")),
                    "side": pos_info.get("side"),
                    "contracts": float(pos_info.get("contracts", 0.0) or 0.0),
                    "entryPrice": float(pos_info.get("entry_price", 0.0) or 0.0),
                    "pnl": float(pos_info.get("pnl", 0.0) or 0.0),
                }
        snap0 = get_account_margin_snapshot(exchange)
        if snap0.get("total_equity", 0.0) > 0:
            util0 = float(getattr(config, "PORTFOLIO_MARGIN_UTILIZATION", 0.85))
            slots0 = config.resolve_max_concurrent_positions(len(active_symbols))
            cap0 = compute_per_trade_margin_cap(
                total_equity=snap0["total_equity"],
                free_margin=snap0["free_margin"],
                effective_leverage=float(config.MAX_LEVERAGE),
                max_concurrent_positions=slots0,
                portfolio_margin_utilization=util0,
            )
            global_state["account_margin"] = {
                "totalEquity": round(float(snap0["total_equity"]), 2),
                "freeMargin": round(float(snap0["free_margin"]), 2),
                "perTradeMarginCap": round(float(cap0), 2),
                "portfolioUtilization": util0,
                "maxConcurrentPositions": slots0,
                "updatedAt": int(time.time() * 1000),
            }
    except Exception:
        pass
    persist_bot_state()

    def handle_closed_bar(symbol: str, closed_bar: dict, source: str = "WS"):
        s_ctx = sym_states.get(symbol)
        lock = sym_locks.get(symbol)
        if not s_ctx or not lock:
            return

        with lock:
            bar_ts = int(closed_bar["ts"])
            if bar_ts <= s_ctx["last_processed_ts"]:
                return
            s_ctx["last_processed_ts"] = bar_ts
            s_ctx["last_price"] = float(closed_bar["close"])

            kline_buffer: deque = s_ctx["kline_buffer"]
            if len(kline_buffer) > 0 and kline_buffer[-1]["ts"] == bar_ts:
                kline_buffer[-1] = closed_bar
            else:
                kline_buffer.append(closed_bar)

            asset_unit = config.get_asset_unit(symbol)
            ccxt_sym = config.to_ccxt_symbol(symbol)
            now = datetime.now(timezone.utc)
            dt_str = datetime.fromtimestamp(bar_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
            print(
                f"\n[{symbol} {source} 5m 收盘] {dt_str} | 收盘价: {format_price(closed_bar['close'])} | "
                f"成交量: {closed_bar['volume']:.3f} | 买盘率: {closed_bar['taker_buy_ratio'] * 100:.1f}%"
            )

            if time.time() < global_state["rest_ban_until"]:
                remain = int(global_state["rest_ban_until"] - time.time())
                print(f"  [{symbol} 冷却等待] 币安 REST 限流冷却中（剩余 {remain}s），持续记录行情中...")
                persist_bot_state()
                return

            if (now - s_ctx["last_retrain_time"]).total_seconds() > config.STEP_WINDOW_BARS * 5 * 60:
                print(f"  [{symbol} 自动进化周期触发] 开始执行 24 小时参数自适应寻优与 Walk-Forward 模型滚动校准...")
                try:
                    raw_df = update_historical_data(symbol=symbol)
                    if len(raw_df) > 100:
                        s_ctx["model_payload"] = run_full_adaptive_retrain(raw_df, symbol=symbol)
                        s_ctx["last_retrain_time"] = now
                        bp = s_ctx["model_payload"].get("best_params") or default_base_params()
                        add_bot_event(
                            symbol,
                            "model_retrain",
                            "双层自适应参数进化完成",
                            f"新门槛 {s_ctx['model_payload']['threshold']*100:.1f}% | 基准波段>={bp['micro_min_wave_atr']}ATR TP={bp['tp_fib_ext']} RRR>={bp['min_rrr']}",
                        )
                        print(f"  [{symbol} 自动进化完成] 策略信号参数与 AI 门槛已自适应最新波动态势！")
                except Exception as retrain_err:
                    print(f"  [{symbol} 自动进化异常] {retrain_err}")

            if len(kline_buffer) < 220:
                print(f"  [{symbol} 缓存预热中] 当前缓存 {len(kline_buffer)}/220 根 K 线，等待积累后开始信号扫描...")
                persist_bot_state()
                return

            df_live = pd.DataFrame(list(kline_buffer))
            df_live["timestamp"] = pd.to_datetime(df_live["ts"], unit="ms", utc=True)
            df_live = df_live.set_index("timestamp")[["open", "high", "low", "close", "volume", "taker_buy_ratio"]]

            tf_mode = getattr(config, "SIGNAL_TIMEFRAME_MODE", "auto_mtf").strip().lower()
            if tf_mode == "15m":
                df_eval = resample_5m_to_15m(df_live)
                if len(df_eval) < 80:
                    print(f"  [{symbol} 15m聚合预热中] 当前 {len(df_eval)}/80 根 15m K线...")
                    persist_bot_state()
                    return
                latest_eval_ts = int(df_eval.index[-1].timestamp() * 1000)
                if latest_eval_ts <= s_ctx.get("last_15m_ts", 0):
                    persist_bot_state()
                    return
                s_ctx["last_15m_ts"] = latest_eval_ts
            else:
                df_eval = df_live

            payload = s_ctx["model_payload"]
            base_params = payload.get("best_params") or default_base_params()
            use_adapt = bool(getattr(config, "ADAPTIVE_PARAMS_ENABLED", True))

            feat_df = build_features(
                df_eval,
                micro_rev_atr=base_params["micro_rev_atr"],
                micro_min_wave_atr=base_params["micro_min_wave_atr"],
                enable_regime_adapt=use_adapt,
            )
            sig_df = generate_signals_and_labels(
                feat_df,
                for_live=True,
                base_params=base_params,
                enable_regime_adapt=use_adapt,
                timeframe_mode=tf_mode,
            )

            last_row = sig_df.iloc[-1]
            cand_sig = int(last_row["cand_signal"])
            active_engine = str(last_row.get("engine_id_str") or "")
            if not active_engine:
                active_engine = "SQUEEZE_BREAKOUT" if int(last_row.get("squeeze_breakout_dir", 0)) != 0 else ("LIQUIDITY_SWEEP" if int(last_row.get("sweep_dir", 0)) != 0 else "FIB_PULLBACK")
            active_engine_label = ENGINE_LABELS.get(active_engine, active_engine)
            htf_trend_dir = int(last_row.get("htf_trend_dir", 0))
            squeeze_on_val = bool(int(last_row.get("squeeze_on", 0)) == 1)
            squeeze_bo_dir = int(last_row.get("squeeze_breakout_dir", 0))
            sweep_dir_val = int(last_row.get("sweep_dir", 0))

            fib_r = last_row["raw_fib_ratio"] if "raw_fib_ratio" in last_row.index else last_row["fib_ratio"]
            wave_d = int(last_row["wave_dir"])
            regime = str(last_row.get("regime", "BALANCED"))
            regime_label = REGIME_LABELS.get(regime, regime)
            active_params = adapt_params_for_regime(base_params, regime) if use_adapt else base_params
            base_th = float(payload.get("threshold", 0.50))
            val_exp_r = float(payload.get("val_expectancy_r") or 0.0)
            effective_th = adapt_threshold_for_regime(base_th, regime, val_exp_r) if use_adapt else base_th

            wave_info = "多头回踩" if wave_d == 1 else "空头反弹" if wave_d == -1 else "震荡无波段"
            fib_val = float(fib_r) if pd.notna(fib_r) else None
            fib_str = f"{fib_val:.3f}" if fib_val is not None else "无有效回撤"
            sl_fib_act = float(active_params.get("sl_fib_level", config.SL_FIB_LEVEL))
            sl_buf_act = float(active_params.get("sl_atr_buffer", getattr(config, "SL_ATR_BUFFER", 0.60)))
            htf_cn = "15m多头" if htf_trend_dir == 1 else "15m空头" if htf_trend_dir == -1 else "15m中性"
            print(
                f"  [{symbol}] 状态:{regime_label} | {htf_cn} | 挤压:{'蓄势' if squeeze_on_val else '常规'} | "
                f"动态门槛:{effective_th:.2f} (基准{base_th:.2f}) | 形态:{wave_info}({fib_str}) | 引擎:{active_engine_label if cand_sig != 0 else '扫描中'} | 候选:{cand_sig}"
            )

            ml_prob = None
            ml_approved = False
            cand_ev_r = None
            sl_price = float(last_row["sl_price"]) if pd.notna(last_row["sl_price"]) else None
            tp_price = float(last_row["tp_price"]) if pd.notna(last_row["tp_price"]) else None
            rrr_val = float(last_row["rrr"]) if pd.notna(last_row["rrr"]) else None

            if cand_sig != 0:
                model = payload["model"]
                x_input = sig_df.iloc[[-1]][FEATURE_COLS].astype(float).fillna({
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
                ml_prob = float(model.predict_proba(x_input)[0, 1])
                ml_approved, cand_ev_r = evaluate_ev_approval(ml_prob, rrr_val, effective_th, regime)

            fib_min_act = float(active_params["fib_min"])
            fib_max_act = float(active_params["fib_max"])
            if cand_sig == 0:
                if squeeze_on_val:
                    decision_summary = f"[{regime_label} · {htf_cn}] {symbol} 布林带/肯特纳低波挤压蓄势中，等待带量突破或扫损收回信号"
                elif wave_d == 0:
                    decision_summary = f"[{regime_label} · {htf_cn}] {symbol} 震荡待方向，三引擎持续扫描挤压突破与前高低扫损"
                elif fib_val is None or fib_val < fib_min_act or fib_val > fib_max_act:
                    decision_summary = f"[{regime_label} · {htf_cn}] {symbol} 处于{wave_info}但回撤 {fib_str} 未落入 [{fib_min_act}~{fib_max_act}] 伏击区"
                else:
                    decision_summary = f"[{regime_label} · {htf_cn}] {symbol} 已入 {wave_info} ({fib_str})，等待反转K线或挤压/扫损共鸣"
            else:
                dir_txt = "做多" if cand_sig == 1 else "做空"
                th_pct = effective_th * 100
                prob_pct = (ml_prob or 0.0) * 100
                ev_str = f" | EV {cand_ev_r:+.2f}R" if cand_ev_r is not None else ""
                if ml_approved:
                    via_ev = " [高盈亏比正期望放行]" if (ml_prob or 0.0) < effective_th else ""
                    decision_summary = f"[{regime_label} · {active_engine_label}] {symbol} 触发{dir_txt}信号且 AI 审批通过 ({prob_pct:.1f}% vs 门槛 {th_pct:.1f}%{ev_str}){via_ev}"
                else:
                    decision_summary = f"[{regime_label} · {active_engine_label}] {symbol} 触发{dir_txt}形态但被 AI 拦截 ({prob_pct:.1f}% < 门槛 {th_pct:.1f}%{ev_str})"

            s_ctx["last_bar"] = {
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
                "baseThreshold": base_th,
                "effectiveThreshold": effective_th,
                "valExpectancyR": round(val_exp_r, 3),
                "fibAligned": int(last_row.get("fib_aligned", 0)) if pd.notna(last_row.get("fib_aligned")) else 0,
                "waveHeightAtr": float(last_row["wave_height_atr"]) if pd.notna(last_row["wave_height_atr"]) else 0.0,
                "rsi": float(last_row["rsi"]) if pd.notna(last_row["rsi"]) else 50.0,
                "adx": float(last_row["adx"]) if pd.notna(last_row["adx"]) else 20.0,
                "ema200Dist": float(last_row["ema200_dist"]) if pd.notna(last_row["ema200_dist"]) else 0.0,
                "lowerWick": float(last_row["lower_wick"]) if pd.notna(last_row["lower_wick"]) else 0.0,
                "upperWick": float(last_row["upper_wick"]) if pd.notna(last_row["upper_wick"]) else 0.0,
                "bodyRatio": float(last_row["body_ratio"]) if pd.notna(last_row["body_ratio"]) else 0.0,
                "prevBodyRatio": float(last_row["prev_body_ratio"]) if pd.notna(last_row["prev_body_ratio"]) else 0.0,
                "slPrice": sl_price,
                "tpPrice": tp_price,
                "rrr": rrr_val,
                "regime": regime,
                "regimeLabel": regime_label,
                "activeEngine": active_engine,
                "activeEngineLabel": active_engine_label,
                "timeframeMode": tf_mode,
                "htfTrendDir": htf_trend_dir,
                "squeezeOn": squeeze_on_val,
                "squeezeBreakoutDir": squeeze_bo_dir,
                "sweepDir": sweep_dir_val,
                "adaptiveParams": {
                    "microRevAtr": float(active_params["micro_rev_atr"]),
                    "microMinWaveAtr": float(active_params["micro_min_wave_atr"]),
                    "fibMin": fib_min_act,
                    "fibMax": fib_max_act,
                    "slFibLevel": sl_fib_act,
                    "slAtrBuffer": sl_buf_act,
                    "tpFibExt": float(active_params["tp_fib_ext"]),
                    "minRrr": float(active_params["min_rrr"]),
                    "minSlPct": float(active_params["min_sl_pct"]),
                },
                "decisionSummary": decision_summary,
            }

            with symbols_lock:
                cur_symbols = list(global_state["symbols"])

            try:
                pos_map = fetch_positions_map(exchange, cur_symbols)
            except Exception as pos_err:
                ban_wait = extract_ban_wait_seconds(str(pos_err))
                if ban_wait > 0:
                    global_state["rest_ban_until"] = time.time() + ban_wait
                    print(f"  [限流保护] 私有接口冷却 {ban_wait}s，期间暂停交易接口但保持 WS 监听。")
                persist_bot_state()
                return

            pos_info = pos_map.get(symbol, {"has_pos": False, "error": True})
            if pos_info.get("error"):
                persist_bot_state()
                return

            # 同步所有已监控标的的最新持仓缓存，便于计算全账户并发持仓数
            open_pos_count = 0
            for s_name, p_data in pos_map.items():
                if s_name in sym_states and not p_data.get("error"):
                    sym_states[s_name]["position"] = {
                        "hasPos": bool(p_data.get("has_pos")),
                        "side": p_data.get("side"),
                        "contracts": float(p_data.get("contracts", 0.0) or 0.0),
                        "entryPrice": float(p_data.get("entry_price", 0.0) or 0.0),
                        "pnl": float(p_data.get("pnl", 0.0) or 0.0),
                    }
                if p_data.get("has_pos"):
                    open_pos_count += 1

            if pos_info["has_pos"]:
                s_ctx["had_open_position"] = True
                try:
                    held_orders = fetch_all_symbol_open_orders(exchange, ccxt_sym)
                    s_ctx["open_orders"] = serialize_open_orders(symbol, held_orders)
                except Exception:
                    pass
                s_ctx["last_bar"]["decisionSummary"] = (
                    f"{symbol} 当前持有 {pos_info['side']} {pos_info['contracts']} {asset_unit} (浮盈 {pos_info['pnl']:.2f} USDT)，跳过重复开仓"
                )
                print(f"  [{symbol}] 当前持仓: {pos_info['side']} {pos_info['contracts']} {asset_unit} (未实现盈亏: {pos_info['pnl']:.2f} USDT)")
                persist_bot_state()
                return

            # 无持仓状态：检查是否之前真正持有过仓位（刚刚平仓），或者交易所是否确有残留孤儿挂单需要清理
            open_ords_check = fetch_all_symbol_open_orders(exchange, ccxt_sym)
            has_leftover_orders = len(open_ords_check) > 0
            was_holding = bool(s_ctx.get("had_open_position", False))
            closed_meta = s_ctx.pop("active_trade_meta", None) if was_holding else None

            if has_leftover_orders:
                ord_ids = [o.get("id") for o in open_ords_check]
                print(f"  [{symbol} 仓位风险同步] 检测到无持仓但交易所仍挂有 {len(open_ords_check)} 个残留挂单（{ord_ids}），正在强制清理...")
                remain_cnt = cancel_all_symbol_orders(exchange, ccxt_sym)
                s_ctx["open_orders"] = [] if remain_cnt == 0 else serialize_open_orders(symbol, fetch_all_symbol_open_orders(exchange, ccxt_sym))
            else:
                s_ctx["open_orders"] = []

            # 严格防误报：
            # 只有在「内存中此前确实记录了真实持仓（如止盈止损成交平仓）」或者「交易所确实挂有残留孤儿单并已清理」时，才触发事件与推送！
            if was_holding or has_leftover_orders:
                closed_summary = {}
                if was_holding:
                    closed_summary = enrich_closed_position_summary(
                        exchange, symbol, ccxt_sym, closed_meta, fallback_px=float(closed_bar["close"])
                    )
                pnl_val = closed_summary.get("pnl")
                pnl_r_val = closed_summary.get("pnlR")
                exit_px_val = closed_summary.get("exitPrice") or float(closed_bar["close"])
                exit_reason_val = closed_summary.get("exitReason") or "CLOSED"
                pnl_txt = (
                    f"{pnl_val:+.2f} U ({pnl_r_val:+.2f}R)"
                    if pnl_val is not None and pnl_r_val is not None
                    else f"{pnl_val:+.2f} U"
                    if pnl_val is not None
                    else ""
                )
                title_label = (
                    f"持仓已平仓 · {exit_reason_val} {pnl_txt}".strip()
                    if was_holding
                    else "风险守护 · 清理残留挂单"
                )
                tg_title = f"🏁 <b>[{symbol}] 持仓已平仓 ({exit_reason_val})</b>" if was_holding else f"🛡 <b>[{symbol}] 风险同步清理残留挂单</b>"
                tg_detail = (
                    f"已触发平仓并自动清空所有残留挂单。\n"
                    f"开仓均价: {format_price(closed_summary.get('entryPrice'))} | 平仓均价: <b>{format_price(exit_px_val)}</b>"
                    + (f"\n本笔净盈亏: <b>{pnl_txt}</b>" if pnl_txt else "")
                    if was_holding
                    else f"检测到交易所存在 {len(open_ords_check)} 个未撤销残留挂单，已强制清理。\n当前价格: <b>{format_price(closed_bar['close'])}</b>"
                )
                tg_ok = notifier.send(f"{tg_title}\n{tg_detail}")
                detail_parts = []
                if closed_summary.get("entryPrice"):
                    detail_parts.append(f"开 {format_price(closed_summary['entryPrice'])} -> 平 {format_price(exit_px_val)}")
                else:
                    detail_parts.append(f"平仓价 {format_price(exit_px_val)}")
                if pnl_txt:
                    detail_parts.append(f"净盈亏 {pnl_txt}")
                if has_leftover_orders:
                    detail_parts.append(f"清理 {len(open_ords_check)} 个残留挂单")
                add_bot_event(
                    symbol,
                    "position_closed" if was_holding else "order_canceled",
                    title_label,
                    " | ".join(detail_parts),
                    {
                        **closed_summary,
                        "leftoverOrdersCount": len(open_ords_check) if has_leftover_orders else 0,
                        "telegramSent": tg_ok,
                    },
                )
            s_ctx["had_open_position"] = False

            if cand_sig != 0:
                th = effective_th
                dir_cn = "做多 (LONG)" if cand_sig == 1 else "做空 (SHORT)"
                dir_code = "LONG" if cand_sig == 1 else "SHORT"
                mode_cn = "模拟盘" if config.DEMO_MODE else "真实实盘"
                print(f"  >>> [{symbol} · {active_engine_label}] 触发候选形态！AI 预测胜率: {ml_prob * 100:.1f}% (动态门槛: {th * 100:.1f}% / OOS基准: {base_th * 100:.1f}%)")

                if ml_approved:
                    with symbols_lock:
                        cur_monitored_cnt = len(global_state["symbols"]) or len(config.SYMBOLS)
                    max_slots = config.resolve_max_concurrent_positions(cur_monitored_cnt)
                    if open_pos_count >= max_slots:
                        msg = (
                            f"当前全账户已持有 {open_pos_count}/{max_slots} 笔仓位"
                            f" (跟随 {cur_monitored_cnt} 个监控币种上限)，跳过 {symbol} 开仓"
                        )
                        print(f"  [风控跳过] {msg}")
                        s_ctx["last_bar"]["decisionSummary"] = f"[{regime_label}] {msg}"
                        persist_bot_state()
                        return

                    print(f"  >>> [{symbol} AI 审批通过] ({active_engine_label}) 满足自适应进化门槛，准备执行挂单！")
                    tg_sig_ok = notifier.send(
                        f"⚡ <b>[{symbol} {mode_cn}] 触发开仓信号（{active_engine_label}）</b>\n"
                        f"方向: <b>{dir_cn}</b> | 大周期: {htf_cn}\n"
                        f"回撤深度: {fib_str} | 盈亏比: {rrr_val:.2f}:1\n"
                        f"AI 预测胜率: <b>{ml_prob * 100:.1f}%</b> (门槛 {th * 100:.1f}%)\n"
                        f"计划入场: {format_price(closed_bar['close'])}\n"
                        f"结构止损: {format_price(sl_price)} | 结构止盈: {format_price(tp_price)}"
                    )
                    add_bot_event(
                        symbol,
                        "signal",
                        f"AI 审批通过 · {active_engine_label} · {dir_cn}",
                        f"价格 {format_price(closed_bar['close'])} | AI胜率 {ml_prob*100:.1f}% (门槛 {th*100:.1f}%) | SL {format_price(sl_price)} / TP {format_price(tp_price)}",
                        {
                            "direction": dir_code,
                            "strategyEngine": active_engine,
                            "entryPrice": float(closed_bar["close"]),
                            "slPrice": sl_price,
                            "tpPrice": tp_price,
                            "mlProbability": ml_prob,
                            "telegramSent": tg_sig_ok,
                        },
                    )

                    margin_snap = get_account_margin_snapshot(exchange, symbol)
                    total_equity = margin_snap["total_equity"]
                    free_margin = margin_snap["free_margin"]
                    eff_leverage = ensure_symbol_leverage(
                        exchange,
                        symbol,
                        int(config.MAX_LEVERAGE),
                        actual_leverage=float(margin_snap.get("actual_leverage") or 0.0),
                    )
                    min_notional = get_symbol_min_notional(exchange, symbol)
                    entry_price = format_exchange_price(exchange, symbol, float(last_row["close"]))
                    sl_exec = format_exchange_price(exchange, symbol, float(sl_price)) if sl_price else None
                    tp_exec = format_exchange_price(exchange, symbol, float(tp_price)) if tp_price else None
                    risk_distance = abs(entry_price - (sl_exec or entry_price))
                    port_util = float(getattr(config, "PORTFOLIO_MARGIN_UTILIZATION", 0.85))

                    if risk_distance > 0 and total_equity > 0 and sl_exec is not None and tp_exec is not None:
                        sizing = compute_safe_order_qty(
                            total_equity=total_equity,
                            free_margin=free_margin,
                            entry_price=entry_price,
                            risk_distance=risk_distance,
                            risk_per_trade=config.RISK_PER_TRADE,
                            effective_leverage=eff_leverage,
                            min_notional=min_notional,
                            margin_safety_ratio=0.88,
                            max_concurrent_positions=max_slots,
                            open_pos_count=open_pos_count,
                            portfolio_margin_utilization=port_util,
                        )
                        per_trade_cap = float(sizing.get("per_trade_margin_cap") or 0.0)
                        global_state["account_margin"] = {
                            "totalEquity": round(float(total_equity), 2),
                            "freeMargin": round(float(free_margin), 2),
                            "perTradeMarginCap": round(per_trade_cap, 2),
                            "portfolioUtilization": port_util,
                            "maxConcurrentPositions": max_slots,
                            "updatedAt": int(time.time() * 1000),
                        }
                        if sizing["margin_insufficient"]:
                            msg = (
                                f"{symbol} 可用保证金不足 ({free_margin:.2f} USDT < 最小开仓约 {sizing['min_margin_needed']:.2f} USDT"
                                f" @ {eff_leverage:.0f}x杠杆, 最小名义 {min_notional:.1f}U)，已保护跳过下单"
                            )
                            print(f"  [保证金保护跳过] {msg}")
                            add_bot_event(symbol, "order_error", "可用保证金不足跳过开仓", msg)
                            persist_bot_state()
                            return

                        final_qty = format_exchange_amount_floor(exchange, symbol, sizing["raw_qty"])
                        if final_qty <= 0:
                            final_qty = format_exchange_amount(exchange, symbol, sizing["raw_qty"])

                        if final_qty <= 0 or final_qty * entry_price < min_notional:
                            msg = (
                                f"{symbol} 计算仓位名义价值过小 ({final_qty * entry_price:.2f} USDT < {min_notional:.1f} USDT"
                                f" | 可用保证金 {free_margin:.2f}U)"
                            )
                            print(f"  [风控跳过] {msg}")
                            add_bot_event(symbol, "order_error", "风控跳过开仓", msg)
                            persist_bot_state()
                            return

                        if sizing.get("clipped_by_budget"):
                            print(
                                f"  [{symbol} 总金额动态配额限仓] 账户总权益 {total_equity:.2f} USDT (单笔上限 ~{per_trade_cap:.2f}U / {max_slots}并发)，"
                                f"数量由 {sizing['qty_by_risk']:.4f} 自动调节为 {final_qty} {asset_unit} ({eff_leverage:.0f}x杠杆)"
                            )
                        elif sizing["clipped_by_margin"]:
                            print(
                                f"  [{symbol} 保证金自动降仓] 可用保证金 {free_margin:.2f} USDT，数量已从 "
                                f"{sizing['qty_by_risk']:.4f} 保护性缩减为 {final_qty} {asset_unit} ({eff_leverage:.0f}x杠杆)"
                            )

                        side = "buy" if cand_sig == 1 else "sell"
                        opposite_side = "sell" if cand_sig == 1 else "buy"
                        use_maker = bool(getattr(config, "USE_MAKER_ENTRY", False))
                        order_mode_cn = "限价" if use_maker else "市价"
                        req_margin_est = (final_qty * entry_price) / max(eff_leverage, 1.0)
                        print(
                            f"  [{symbol}] 下单计划: {side.upper()} {final_qty} {asset_unit} @ {order_mode_cn} {format_price(entry_price)} "
                            f"| 预计保证金 ~{req_margin_est:.2f}U / 单笔配额 ~{per_trade_cap:.2f}U (总权益 {total_equity:.2f}U / 可用 {free_margin:.2f}U, {eff_leverage:.0f}x) "
                            f"| SL: {format_price(sl_exec)} | TP: {format_price(tp_exec)}"
                        )

                        def _place_entry_order(qty_to_send: float):
                            if use_maker:
                                return exchange.create_order(
                                    symbol=ccxt_sym,
                                    type="limit",
                                    side=side,
                                    amount=qty_to_send,
                                    price=entry_price,
                                    params={"timeInForce": "GTC"},
                                )
                            return exchange.create_order(
                                symbol=ccxt_sym,
                                type="market",
                                side=side,
                                amount=qty_to_send,
                            )

                        try:
                            filled_qty = 0.0
                            actual_entry_price = entry_price

                            try:
                                order = _place_entry_order(final_qty)
                            except Exception as entry_err:
                                err_txt = str(entry_err)
                                if "-2019" in err_txt or "Margin is insufficient" in err_txt:
                                    retry_snap = get_account_margin_snapshot(exchange, symbol)
                                    retry_free = float(retry_snap.get("free_margin") or free_margin * 0.85)
                                    retry_cap = format_exchange_amount_floor(
                                        exchange,
                                        symbol,
                                        min(final_qty * 0.82, (retry_free * 0.78 * eff_leverage) / entry_price),
                                    )
                                    if retry_cap > 0 and retry_cap < final_qty and (retry_cap * entry_price) >= min_notional:
                                        print(
                                            f"  [{symbol} 保证金重试] 触发 -2019，实时可用 {retry_free:.2f}U，自动降仓为 {retry_cap} {asset_unit} 重试一次..."
                                        )
                                        final_qty = retry_cap
                                        order = _place_entry_order(final_qty)
                                    else:
                                        raise RuntimeError(
                                            f"{err_txt} (可用保证金 {retry_free:.2f}U 不足以按 {eff_leverage:.0f}x 杠杆开出最小名义 {min_notional:.1f}U)"
                                        ) from entry_err
                                else:
                                    raise

                            if use_maker:
                                order_id = order["id"]
                                print(f"  [{symbol} 挂单成功] 入场限价单 ID: {order_id}，等待成交确认...")
                                add_bot_event(
                                    symbol,
                                    "order_placed",
                                    f"已挂限价单 {side.upper()} {final_qty} {asset_unit}",
                                    f"委托价 {format_price(entry_price)} | 委托ID: {order_id}",
                                    {
                                        "direction": dir_code,
                                        "entryPrice": entry_price,
                                        "slPrice": sl_exec,
                                        "tpPrice": tp_exec,
                                        "contracts": final_qty,
                                    },
                                )

                                for _ in range(12):
                                    time.sleep(5)
                                    fetched = exchange.fetch_order(order_id, ccxt_sym)
                                    filled_qty = float(fetched.get("filled", 0.0) or 0.0)
                                    if float(fetched.get("average") or 0.0) > 0:
                                        actual_entry_price = format_exchange_price(exchange, symbol, float(fetched["average"]))
                                    if fetched.get("status") == "closed" or filled_qty >= final_qty * 0.99:
                                        break

                                if filled_qty <= 0:
                                    print(f"  [{symbol} 超时撤单] 入场限价单 60 秒未成交，撤销挂单 {order_id} 避免追高。")
                                    try:
                                        exchange.cancel_order(order_id, ccxt_sym)
                                    except Exception:
                                        pass
                                    tg_cancel_ok = notifier.send(
                                        f"⏱ <b>[{symbol} {mode_cn}] 限价单超时撤单</b>\n"
                                        f"方向: {dir_cn} | 委托价: {format_price(entry_price)}\n"
                                        f"60 秒未成交已自动撤单，避免追高滑点。"
                                    )
                                    add_bot_event(
                                        symbol,
                                        "order_canceled",
                                        "60秒未成交自动撤单",
                                        f"委托 {order_id} 已撤销，避免追高",
                                        {
                                            "direction": dir_code,
                                            "entryPrice": entry_price,
                                            "slPrice": sl_exec,
                                            "tpPrice": tp_exec,
                                            "telegramSent": tg_cancel_ok,
                                        },
                                    )
                                    persist_bot_state()
                                    return

                                try:
                                    exchange.cancel_order(order_id, ccxt_sym)
                                except Exception:
                                    pass
                            else:
                                # 市价秒成交：避免限价挂单踏空错过反弹主升/主跌浪
                                order_id = order["id"]
                                filled_qty = float(order.get("filled", 0.0) or 0.0)
                                avg_px = float(order.get("average") or order.get("price") or 0.0)
                                if filled_qty <= 0 or avg_px <= 0:
                                    time.sleep(0.5)
                                    try:
                                        fetched = exchange.fetch_order(order_id, ccxt_sym)
                                        filled_qty = float(fetched.get("filled", 0.0) or filled_qty or final_qty)
                                        avg_px = float(fetched.get("average") or fetched.get("price") or avg_px)
                                    except Exception:
                                        if filled_qty <= 0:
                                            filled_qty = final_qty
                                if avg_px > 0:
                                    actual_entry_price = format_exchange_price(exchange, symbol, avg_px)
                                print(f"  [{symbol} 市价成交] ID: {order_id} | 均价: {format_price(actual_entry_price)} | 数量: {filled_qty} {asset_unit}")

                            protect_qty = format_exchange_amount(exchange, symbol, filled_qty)
                            if protect_qty <= 0:
                                protect_qty = final_qty

                            # 若市价成交价轻微滑点导致与 SL/TP 过于贴近或越界，做最后防线保护校验
                            min_sl_guard = max(float(active_params.get("min_sl_pct", config.MIN_SL_PCT)), float(config.MIN_SL_PCT))
                            if cand_sig == 1:
                                if sl_exec >= actual_entry_price:
                                    sl_exec = format_exchange_price(exchange, symbol, actual_entry_price * (1 - min_sl_guard))
                                if tp_exec <= actual_entry_price:
                                    tp_exec = format_exchange_price(exchange, symbol, actual_entry_price + abs(actual_entry_price - sl_exec) * max(1.75, float(active_params["min_rrr"])))
                            else:
                                if sl_exec <= actual_entry_price:
                                    sl_exec = format_exchange_price(exchange, symbol, actual_entry_price * (1 + min_sl_guard))
                                if tp_exec >= actual_entry_price:
                                    tp_exec = format_exchange_price(exchange, symbol, actual_entry_price - abs(sl_exec - actual_entry_price) * max(1.75, float(active_params["min_rrr"])))

                            s_ctx["had_open_position"] = True
                            s_ctx["position"] = {
                                "hasPos": True,
                                "side": "long" if cand_sig == 1 else "short",
                                "contracts": protect_qty,
                                "entryPrice": actual_entry_price,
                                "pnl": 0.0,
                            }

                            sl_order = exchange.create_order(
                                symbol=ccxt_sym,
                                type="STOP_MARKET",
                                side=opposite_side,
                                amount=protect_qty,
                                params={"stopPrice": sl_exec, "reduceOnly": True},
                            )
                            print(f"  [{symbol} 止损生效] 数量: {protect_qty} {asset_unit} | 条件单 ID: {sl_order['id']} @ {format_price(sl_exec)}")

                            tp_order = exchange.create_order(
                                symbol=ccxt_sym,
                                type="TAKE_PROFIT_MARKET",
                                side=opposite_side,
                                amount=protect_qty,
                                params={"stopPrice": tp_exec, "reduceOnly": True},
                            )
                            print(f"  [{symbol} 止盈生效] 数量: {protect_qty} {asset_unit} | 条件单 ID: {tp_order['id']} @ {format_price(tp_exec)}")

                            now_fill_ms = int(time.time() * 1000)
                            s_ctx["active_trade_meta"] = {
                                "side": "long" if cand_sig == 1 else "short",
                                "entry_price": float(actual_entry_price),
                                "initial_sl": float(sl_exec),
                                "current_sl": float(sl_exec),
                                "tp_price": float(tp_exec),
                                "initial_risk": abs(float(actual_entry_price) - float(sl_exec)),
                                "atr": float(last_row.get("atr", 0.0) or 0.0),
                                "qty": float(protect_qty),
                                "opened_ms": now_fill_ms,
                                "be_locked": False,
                                "last_trail_update_ts": time.time(),
                                "engine": active_engine,
                            }
                            s_ctx["open_orders"] = [
                                {
                                    "id": str(sl_order.get("id") or ""),
                                    "symbol": symbol,
                                    "type": "STOP_MARKET",
                                    "side": opposite_side,
                                    "price": 0.0,
                                    "stopPrice": float(sl_exec),
                                    "amount": float(protect_qty),
                                    "isAlgo": True,
                                    "reduceOnly": True,
                                    "timestamp": now_fill_ms,
                                },
                                {
                                    "id": str(tp_order.get("id") or ""),
                                    "symbol": symbol,
                                    "type": "TAKE_PROFIT_MARKET",
                                    "side": opposite_side,
                                    "price": 0.0,
                                    "stopPrice": float(tp_exec),
                                    "amount": float(protect_qty),
                                    "isAlgo": True,
                                    "reduceOnly": True,
                                    "timestamp": now_fill_ms + 1,
                                },
                            ]

                            trail_note = "已开启 +1.75R 锁 +0.45R / +2.25R ATR 追踪保护" if getattr(config, "TRAILING_STOP_ENABLED", True) else "固定止盈止损保护"
                            tg_fill_ok = notifier.send(
                                f"✅ <b>[{symbol} {mode_cn}] {order_mode_cn}开仓成交 ({active_engine_label})</b>\n"
                                f"方向: <b>{dir_cn}</b>\n"
                                f"成交数量: <b>{protect_qty} {asset_unit}</b> ({order_mode_cn}均价 {format_price(actual_entry_price)})\n"
                                f"止损保护: <b>{format_price(sl_exec)}</b> (ID: {sl_order['id']})\n"
                                f"止盈目标: <b>{format_price(tp_exec)}</b> (ID: {tp_order['id']})\n"
                                f"动态守护: {trail_note}"
                            )
                            add_bot_event(
                                symbol,
                                "order_filled",
                                f"{order_mode_cn}开仓成交 · {active_engine_label} · {dir_cn}",
                                f"成交 {protect_qty} {asset_unit} @ {format_price(actual_entry_price)} | SL {format_price(sl_exec)} / TP {format_price(tp_exec)}",
                                {
                                    "direction": dir_code,
                                    "strategyEngine": active_engine,
                                    "entryPrice": actual_entry_price,
                                    "slPrice": sl_exec,
                                    "tpPrice": tp_exec,
                                    "contracts": protect_qty,
                                    "mlProbability": ml_prob,
                                    "telegramSent": tg_fill_ok,
                                },
                            )
                        except Exception as order_err:
                            ban_wait = extract_ban_wait_seconds(str(order_err))
                            if ban_wait > 0:
                                global_state["rest_ban_until"] = time.time() + ban_wait
                            print(f"  [{symbol} 下单执行异常] {order_err}")
                            add_bot_event(symbol, "order_error", "下单执行异常", str(order_err)[:180])
                            notifier.send(f"⚠️ <b>[{symbol} {mode_cn}] 下单异常</b>\n原因: {str(order_err)[:200]}")
                    else:
                        msg = f"账户可用权益不足或止损距无效 (权益: {total_equity:.2f} USDT)"
                        print(f"  [{symbol} 风控跳过] {msg}")
                        add_bot_event(symbol, "order_error", "权益或风控校验未通过", msg)
                else:
                    print(f"  >>> [{symbol} AI 拦截] 预测概率低于自适应门槛，成功规避假突破噪音。")
                    tg_rej_ok = notifier.send(
                        f"🛡 <b>[{symbol} {mode_cn}] 触发候选形态但已被 AI 拦截</b>\n"
                        f"方向: {dir_cn} | 现价: {format_price(closed_bar['close'])}\n"
                        f"回撤深度: {fib_str} | AI胜率: {ml_prob * 100:.1f}% &lt; 门槛 {th * 100:.1f}%\n"
                        f"已跳过该笔低胜算噪音单。"
                    )
                    add_bot_event(
                        symbol,
                        "ai_rejected",
                        f"AI 拦截候选信号 · {dir_cn}",
                        f"价格 {format_price(closed_bar['close'])} | AI胜率 {ml_prob*100:.1f}% < 门槛 {th*100:.1f}%",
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

    def watchdog_loop():
        while True:
            time.sleep(10)
            now_sec = time.time()
            now_ms = int(now_sec * 1000)

            if notifier.is_configured and not notifier.is_bound:
                if notifier.try_auto_bind_chat_id():
                    add_bot_event(global_state["symbols"][0], "telegram", "Telegram 通知已自动绑定", f"Chat ID: {notifier.chat_id}")

            # 0. 检查 Web 控制台是否更新了 data/monitored_symbols.json
            latest_symbols = config.load_active_symbols()
            with symbols_lock:
                changed = latest_symbols != global_state["symbols"]
            if changed:
                print(f"[监控列表热更新] 检测到标的列表变更: {', '.join(latest_symbols)}，正在初始化新标并重连组合 WebSocket...")
                try:
                    exchange.load_markets(True)
                except Exception:
                    pass
                configure_symbol_leverage(exchange, latest_symbols)
                for sym in latest_symbols:
                    if sym not in sym_states:
                        try:
                            init_symbol_context(sym)
                        except Exception as init_err:
                            print(f"[{sym} 热加载失败] {init_err}")
                with symbols_lock:
                    global_state["symbols"] = [s for s in latest_symbols if s in sym_states] or list(global_state["symbols"])
                    new_sym_cnt = len(global_state["symbols"])
                new_max_slots = config.resolve_max_concurrent_positions(new_sym_cnt)
                config.MAX_CONCURRENT_POSITIONS = new_max_slots
                am = global_state.get("account_margin")
                if isinstance(am, dict) and float(am.get("totalEquity") or 0.0) > 0:
                    port_util_hot = float(getattr(config, "PORTFOLIO_MARGIN_UTILIZATION", 0.85))
                    new_cap = compute_per_trade_margin_cap(
                        total_equity=float(am["totalEquity"]),
                        free_margin=float(am.get("freeMargin") or am["totalEquity"]),
                        effective_leverage=float(config.MAX_LEVERAGE),
                        max_concurrent_positions=new_max_slots,
                        portfolio_margin_utilization=port_util_hot,
                    )
                    global_state["account_margin"] = {
                        **am,
                        "perTradeMarginCap": round(float(new_cap), 2),
                        "maxConcurrentPositions": new_max_slots,
                        "updatedAt": int(time.time() * 1000),
                    }
                print(f"[并发上限自动同步] 当前监控 {new_sym_cnt} 个币种 -> 最大同时开仓数量已自动调整为 {new_max_slots} 笔")
                persist_bot_state()
                if global_state["active_ws"] is not None:
                    try:
                        global_state["active_ws"].close()
                    except Exception:
                        pass

            with symbols_lock:
                cur_symbols = list(global_state["symbols"])

            # 1. 每 60 秒打印一次多币种心跳，并刷新前端状态文件
            if now_sec - global_state["last_heartbeat_time"] >= 60:
                global_state["last_heartbeat_time"] = now_sec
                parts = []
                for sym in cur_symbols:
                    s_ctx = sym_states.get(sym)
                    if not s_ctx:
                        continue
                    fb = s_ctx["forming_bar"]
                    p_val = fb["close"] if fb else float(s_ctx.get("last_price") or 0.0)
                    parts.append(f"{sym}:{format_price(p_val) if p_val > 0 else '等待首包'}")
                idle_sec = int(now_sec - global_state["last_ws_msg_time"])
                print(
                    f"[WS 心跳] {' | '.join(parts)} | "
                    f"累计推送: {global_state['ws_msg_count']} 条 | 距上次消息: {idle_sec}s"
                )
                persist_bot_state()

            # 2. 若超过 90 秒没有任何 WS 推送，主动重连 WS
            if now_sec - global_state["last_ws_msg_time"] > 90 and global_state["active_ws"] is not None:
                print("[WS 看门狗] 超过 90 秒未收到任何 WebSocket 推送，正在主动重连...")
                global_state["last_ws_msg_time"] = now_sec
                try:
                    global_state["active_ws"].close()
                except Exception:
                    pass

            # 3. 轻量 REST 兜底补齐每个标的可能遗漏的 5m 收盘 K 线
            expected_latest_closed_open_ms = ((now_ms // 300_000) - 1) * 300_000
            bar_close_elapsed_ms = now_ms - (expected_latest_closed_open_ms + 300_000)
            if bar_close_elapsed_ms >= 14_000 and now_sec >= global_state["rest_ban_until"]:
                for sym in cur_symbols:
                    s_ctx = sym_states.get(sym)
                    if not s_ctx:
                        continue
                    if (
                        expected_latest_closed_open_ms > s_ctx["last_processed_ts"]
                        and expected_latest_closed_open_ms > s_ctx["last_watchdog_rest_ts"]
                    ):
                        s_ctx["last_watchdog_rest_ts"] = expected_latest_closed_open_ms
                        try:
                            recent = fetch_latest_closed_klines(sym, limit=4)
                            for bar in recent:
                                if bar["ts"] > s_ctx["last_processed_ts"]:
                                    bar_executor.submit(handle_closed_bar, sym, bar, "看门狗兜底")
                        except Exception as wd_err:
                            ban_wait = extract_ban_wait_seconds(str(wd_err))
                            if ban_wait > 0:
                                global_state["rest_ban_until"] = time.time() + ban_wait
                            print(f"[{sym} 看门狗补齐提示] {wd_err}")

    threading.Thread(target=watchdog_loop, daemon=True).start()

    def risk_guardian_loop():
        """独立后台风控守护线程：每 10 秒巡检所有监控标的，同步持仓与挂单，发现无持仓但交易所仍有残留挂单（含 Algo 条件单）立即强力清理"""
        print("[风险守护进程] 启动成功，正在以 10 秒周期巡检持仓与残留孤儿挂单...")
        last_warn_ts: dict[str, float] = {}
        guardian_tick = 0
        while True:
            try:
                time.sleep(10)
                guardian_tick += 1
                if time.time() < global_state["rest_ban_until"]:
                    continue
                with symbols_lock:
                    cur_symbols = list(global_state["symbols"])
                if not cur_symbols:
                    continue

                try:
                    pos_map = fetch_positions_map(exchange, cur_symbols)
                except Exception as pos_err:
                    ban_wait = extract_ban_wait_seconds(str(pos_err))
                    if ban_wait > 0:
                        global_state["rest_ban_until"] = time.time() + ban_wait
                    continue

                should_persist = False
                for symbol in cur_symbols:
                    pos_info = pos_map.get(symbol, {"has_pos": False, "error": True})
                    if pos_info.get("error"):
                        continue

                    lock = sym_locks.get(symbol)
                    if lock is not None and not lock.acquire(blocking=False):
                        continue
                    try:
                        has_pos = bool(pos_info.get("has_pos"))
                        s_ctx = sym_states.get(symbol)
                        new_pos = {
                            "hasPos": has_pos,
                            "side": pos_info.get("side"),
                            "contracts": float(pos_info.get("contracts", 0.0) or 0.0),
                            "entryPrice": float(pos_info.get("entry_price", 0.0) or 0.0),
                            "pnl": float(pos_info.get("pnl", 0.0) or 0.0),
                        }
                        if s_ctx:
                            if s_ctx.get("position") != new_pos:
                                should_persist = True
                            s_ctx["position"] = new_pos
                            if has_pos:
                                s_ctx["had_open_position"] = True

                        ccxt_sym = config.to_ccxt_symbol(symbol)
                        if has_pos:
                            held_ords = None
                            if guardian_tick % 3 == 0 or not (s_ctx and s_ctx.get("open_orders")):
                                held_ords = fetch_all_symbol_open_orders(exchange, ccxt_sym)
                                serialized_ords = serialize_open_orders(symbol, held_ords)
                                if s_ctx and s_ctx.get("open_orders") != serialized_ords:
                                    s_ctx["open_orders"] = serialized_ords
                                    should_persist = True

                            if s_ctx and getattr(config, "TRAILING_STOP_ENABLED", True):
                                meta = s_ctx.get("active_trade_meta")
                                pos_side = str(pos_info.get("side") or "long").lower()
                                pos_entry = float(pos_info.get("entry_price") or 0.0)
                                pos_qty = float(pos_info.get("contracts") or 0.0)
                                cur_fb = s_ctx.get("forming_bar")
                                cur_px = float(cur_fb["close"]) if cur_fb and cur_fb.get("close") else float(s_ctx.get("last_price") or pos_entry)
                                cur_atr = float((meta or {}).get("atr") or (pos_entry * config.MIN_SL_PCT))
                                if cur_atr <= 0:
                                    cur_atr = pos_entry * config.MIN_SL_PCT

                                if meta is None and pos_entry > 0:
                                    if held_ords is None:
                                        held_ords = fetch_all_symbol_open_orders(exchange, ccxt_sym)
                                        s_ctx["open_orders"] = serialize_open_orders(symbol, held_ords)
                                    existing_sl = 0.0
                                    for ho in s_ctx.get("open_orders") or []:
                                        ht = str(ho.get("type") or "").upper()
                                        if "STOP" in ht and "TAKE_PROFIT" not in ht and float(ho.get("stopPrice") or 0.0) > 0:
                                            existing_sl = float(ho["stopPrice"])
                                            break
                                    init_risk = abs(pos_entry - existing_sl) if existing_sl > 0 else max(cur_atr * 1.5, pos_entry * config.MIN_SL_PCT)
                                    meta = {
                                        "side": pos_side,
                                        "entry_price": pos_entry,
                                        "initial_sl": existing_sl or (pos_entry - init_risk if pos_side == "long" else pos_entry + init_risk),
                                        "current_sl": existing_sl or (pos_entry - init_risk if pos_side == "long" else pos_entry + init_risk),
                                        "initial_risk": init_risk,
                                        "atr": cur_atr,
                                        "qty": pos_qty,
                                        "be_locked": False,
                                        "last_trail_update_ts": 0.0,
                                        "engine": "LIVE",
                                    }
                                    s_ctx["active_trade_meta"] = meta

                                if meta and cur_px > 0 and meta.get("initial_risk", 0) > 0:
                                    init_risk = float(meta["initial_risk"])
                                    entry_px = float(meta["entry_price"] or pos_entry)
                                    cur_sl = float(meta["current_sl"])
                                    is_long = pos_side == "long"
                                    fav_move = (cur_px - entry_px) if is_long else (entry_px - cur_px)
                                    now_t = time.time()

                                    target_sl = None
                                    stage_label = None
                                    if fav_move >= 2.25 * init_risk:
                                        trail_dist = max(1.05 * cur_atr, 0.75 * init_risk)
                                        raw_cand = (cur_px - trail_dist) if is_long else (cur_px + trail_dist)
                                        safe_cap = cur_px * (0.9992 if is_long else 1.0008)
                                        cand_sl = min(raw_cand, safe_cap) if is_long else max(raw_cand, safe_cap)
                                        if (is_long and cand_sl > cur_sl) or (not is_long and cand_sl < cur_sl):
                                            target_sl = cand_sl
                                            stage_label = "ATR追踪止盈移位 (+2.25R)"
                                    elif fav_move >= 1.75 * init_risk and not meta.get("be_locked"):
                                        fee_buf = config.TAKER_FEE * 2.0 + config.SLIPPAGE
                                        lock_offset = 0.45 * init_risk
                                        be_cand = (
                                            entry_px * (1.0 + fee_buf) + lock_offset
                                            if is_long
                                            else entry_px * (1.0 - fee_buf) - lock_offset
                                        )
                                        safe_cap = cur_px * (0.9992 if is_long else 1.0008)
                                        be_cand = min(be_cand, safe_cap) if is_long else max(be_cand, safe_cap)
                                        if (is_long and be_cand > cur_sl) or (not is_long and be_cand < cur_sl):
                                            target_sl = be_cand
                                            stage_label = "移动锁盈 (+1.75R -> +0.45R净利)"

                                    min_step = max(0.05 * cur_atr, cur_px * 0.0003)
                                    if (
                                        target_sl is not None
                                        and abs(target_sl - cur_sl) >= min_step
                                        and (now_t - float(meta.get("last_trail_update_ts") or 0.0) >= 30.0 or (fav_move >= 1.75 * init_risk and not meta.get("be_locked")))
                                    ):
                                        if held_ords is None:
                                            held_ords = fetch_all_symbol_open_orders(exchange, ccxt_sym)
                                        opp_side = "sell" if is_long else "buy"
                                        new_sl_ord, canceled_cnt = replace_symbol_sl_order(
                                            exchange, symbol, ccxt_sym, opp_side, pos_qty, target_sl, held_ords
                                        )
                                        if new_sl_ord is not None:
                                            formatted_sl = float(format_exchange_price(exchange, symbol, target_sl))
                                            was_be = bool(meta.get("be_locked"))
                                            meta["current_sl"] = formatted_sl
                                            meta["be_locked"] = True
                                            meta["last_trail_update_ts"] = now_t
                                            refreshed = fetch_all_symbol_open_orders(exchange, ccxt_sym)
                                            s_ctx["open_orders"] = serialize_open_orders(symbol, refreshed)
                                            should_persist = True
                                            print(f"  [{symbol} {stage_label}] 止损已从 {format_price(cur_sl)} 移至 {format_price(formatted_sl)} (已撤旧止损 {canceled_cnt} 笔，保留止盈单)")
                                            if not was_be:
                                                notifier.send(
                                                    f"🛡 <b>[{symbol}] {stage_label}</b>\n"
                                                    f"方向: {'做多' if is_long else '做空'} | 现价: {format_price(cur_px)}\n"
                                                    f"止损位已推至: <b>{format_price(formatted_sl)}</b>（原止损 {format_price(cur_sl)}）"
                                                )
                                            add_bot_event(
                                                symbol,
                                                "order_placed",
                                                stage_label or "移动止损更新",
                                                f"止损由 {format_price(cur_sl)} 调整至 {format_price(formatted_sl)} (保留止盈单)",
                                                {"direction": "LONG" if is_long else "SHORT", "slPrice": formatted_sl},
                                            )
                            continue

                        was_holding_rg = bool(s_ctx.get("had_open_position", False)) if s_ctx else False
                        closed_meta_rg = s_ctx.pop("active_trade_meta", None) if s_ctx else None
                        if closed_meta_rg is not None:
                            should_persist = True

                        open_ords = fetch_all_symbol_open_orders(exchange, ccxt_sym)
                        if len(open_ords) > 0:
                            ord_ids = [o["id"] for o in open_ords]
                            print(f"  [风险守护] 🚨 检测到 {symbol} 无持仓但交易所仍挂有 {len(open_ords)} 个残留孤儿挂单（ID: {ord_ids}），正在执行紧急强清...")
                            remain_cnt = cancel_all_symbol_orders(exchange, ccxt_sym)
                            if s_ctx:
                                s_ctx["had_open_position"] = False
                                s_ctx["open_orders"] = [] if remain_cnt == 0 else serialize_open_orders(symbol, fetch_all_symbol_open_orders(exchange, ccxt_sym))
                                should_persist = True

                            now_t = time.time()
                            if remain_cnt == 0 or (now_t - last_warn_ts.get(symbol, 0.0) >= 60):
                                last_warn_ts[symbol] = now_t
                                if remain_cnt == 0:
                                    closed_summary_rg = enrich_closed_position_summary(
                                        exchange, symbol, ccxt_sym, closed_meta_rg,
                                        fallback_px=float(s_ctx.get("last_price") or 0.0) if s_ctx else 0.0,
                                    ) if (was_holding_rg or closed_meta_rg) else {}
                                    pnl_v = closed_summary_rg.get("pnl")
                                    pnl_r_v = closed_summary_rg.get("pnlR")
                                    pnl_txt = (
                                        f"{pnl_v:+.2f} U ({pnl_r_v:+.2f}R)"
                                        if pnl_v is not None and pnl_r_v is not None
                                        else f"{pnl_v:+.2f} U"
                                        if pnl_v is not None
                                        else ""
                                    )
                                    reason_v = closed_summary_rg.get("exitReason") or "CLOSED"
                                    tg_ok = notifier.send(
                                        f"🏁 <b>[{symbol}] 持仓已平仓 ({reason_v}) · 已清空残留挂单</b>\n"
                                        + (
                                            f"开仓 {format_price(closed_summary_rg.get('entryPrice'))} -> 平仓 <b>{format_price(closed_summary_rg.get('exitPrice'))}</b>\n"
                                            f"本笔净盈亏: <b>{pnl_txt or '--'}</b>\n"
                                            if closed_summary_rg
                                            else ""
                                        )
                                        + f"已自动撤销 {len(open_ords)} 个残留挂单，防止仓位裸奔。"
                                    )
                                    detail_msg = (
                                        f"净盈亏 {pnl_txt} | 已清空 {len(open_ords)} 个残留挂单（ID: {', '.join(ord_ids)}）"
                                        if pnl_txt
                                        else f"已清空 {len(open_ords)} 个残留挂单（ID: {', '.join(ord_ids)}）"
                                    )
                                    add_bot_event(
                                        symbol,
                                        "position_closed",
                                        f"风险守护 · 平仓 ({reason_v}) {pnl_txt}".strip(),
                                        detail_msg,
                                        {**closed_summary_rg, "leftoverOrdersCount": len(open_ords), "telegramSent": tg_ok},
                                    )
                                else:
                                    tg_ok = notifier.send(
                                        f"⚠️ <b>[{symbol}] 风险守护告警</b>\n"
                                        f"检测到 {len(open_ords)} 个残留挂单，清理后仍剩余 {remain_cnt} 个，请登录交易所核查。"
                                    )
                                    add_bot_event(
                                        symbol,
                                        "order_error",
                                        "风险守护 · 部分挂单清理失败",
                                        f"剩余 {remain_cnt} 个挂单未撤销",
                                        {"leftoverOrdersCount": remain_cnt, "telegramSent": tg_ok},
                                    )
                        elif s_ctx and s_ctx.get("open_orders"):
                            s_ctx["open_orders"] = []
                            should_persist = True
                    except Exception as sym_err:
                        ban_wait = extract_ban_wait_seconds(str(sym_err))
                        if ban_wait > 0:
                            global_state["rest_ban_until"] = time.time() + ban_wait
                        else:
                            print(f"[风险守护 {symbol} 检查异常] {sym_err}")
                    finally:
                        if lock is not None:
                            lock.release()
                if should_persist:
                    persist_bot_state()
            except Exception as rg_err:
                print(f"[风险守护进程异常] {rg_err}")

    threading.Thread(target=risk_guardian_loop, daemon=True).start()

    def deepseek_daily_scheduler_loop():
        """DeepSeek 每日智能策略诊断与自适应改进后台调度器"""
        last_overrides_mtime = 0.0
        last_deepseek_run_ts = 0.0
        if os.path.exists(config.DEEPSEEK_LATEST_REPORT_PATH):
            try:
                with open(config.DEEPSEEK_LATEST_REPORT_PATH, "r", encoding="utf-8") as f:
                    rep = json.load(f)
                    gen_at = float(rep.get("generatedAt") or 0) / 1000.0
                    if gen_at > 0:
                        last_deepseek_run_ts = gen_at
            except Exception:
                pass

        while True:
            try:
                # 1. 监测热重载：若 deepseek_overrides.json 被修改则热更新生效
                if os.path.exists(config.DEEPSEEK_OVERRIDES_PATH):
                    cur_mtime = os.path.getmtime(config.DEEPSEEK_OVERRIDES_PATH)
                    if cur_mtime > last_overrides_mtime:
                        last_overrides_mtime = cur_mtime
                        config.apply_deepseek_overrides_to_globals()
                        print(f"[DeepSeek 参数热重载] 已生效最新参数: MIN_SL_PCT={config.MIN_SL_PCT}, SL_ATR_BUFFER={config.SL_ATR_BUFFER}, MIN_RRR={config.MIN_RRR}")

                # 2. 定时自动执行每日归因与自进化
                now_t = time.time()
                interval_sec = max(3600.0, config.DEEPSEEK_OPTIMIZE_INTERVAL_HOURS * 3600.0)
                if config.DEEPSEEK_API_KEY and (now_t - last_deepseek_run_ts >= interval_sec):
                    print(f"[DeepSeek 每日自进化] 触发每日智能诊断与参数优化 (周期 {config.DEEPSEEK_OPTIMIZE_INTERVAL_HOURS}h)...")
                    try:
                        from auto_deepseek_optimizer import execute_daily_optimization
                        report = execute_daily_optimization(
                            target_url=config.DEEPSEEK_TARGET_URL,
                            days=7,
                            auto_apply=config.DEEPSEEK_AUTO_OPTIMIZE_ENABLED,
                            notifier=notifier,
                        )
                        last_deepseek_run_ts = now_t
                        if report.get("success"):
                            score = report.get("healthScore", 75)
                            add_bot_event(
                                config.SYMBOL_RAW,
                                "deepseek_diagnosis",
                                f"DeepSeek 每日策略诊断完成 · 评分 {score}",
                                f"核心归因: {report.get('summary', '')[:120]} (自动落地: {report.get('autoApplied', False)})",
                                report,
                            )
                    except Exception as opt_err:
                        print(f"[DeepSeek 每日自进化异常] {opt_err}")

                sleep_with_interrupt(60)
            except Exception as loop_err:
                print(f"[DeepSeek 调度循环异常] {loop_err}")
                sleep_with_interrupt(60)

    threading.Thread(target=deepseek_daily_scheduler_loop, daemon=True).start()

    # 主循环：持久化组合 WebSocket 订阅与自动断线重连
    while True:
        with symbols_lock:
            stream_symbols = list(global_state["symbols"])
        ws_url = build_combined_ws_url(stream_symbols)

        def on_open(_ws):
            global_state["ws_connected"] = True
            global_state["last_ws_msg_time"] = time.time()
            print(f"[WebSocket 已连接] 实时组合订阅 {', '.join(stream_symbols)} 5分钟 K 线推送（零 REST 轮询损耗）")
            persist_bot_state()

        def on_message(_ws, raw_msg: str):
            try:
                data = json.loads(raw_msg)
                payload = data.get("data", data) if isinstance(data, dict) else {}
                k = payload.get("k") if isinstance(payload, dict) else None
                if not k:
                    return

                msg_sym = str(k.get("s") or payload.get("s") or "").upper()
                if not msg_sym and isinstance(data.get("stream"), str):
                    msg_sym = data["stream"].split("@")[0].upper()

                s_ctx = sym_states.get(msg_sym)
                if not s_ctx:
                    return

                global_state["last_ws_msg_time"] = time.time()
                global_state["ws_msg_count"] += 1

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
                s_ctx["last_price"] = bar["close"]

                if not s_ctx["first_packet_logged"]:
                    s_ctx["first_packet_logged"] = True
                    print(f"[{msg_sym} WS 首包到达] 实时价格: {format_price(bar['close'])} | 推送通道正常！")
                    persist_bot_state()

                prev_forming = s_ctx["forming_bar"]
                if prev_forming is not None and bar["ts"] > prev_forming["ts"]:
                    bar_executor.submit(handle_closed_bar, msg_sym, prev_forming, "WS换线")

                if k.get("x") is True:
                    s_ctx["forming_bar"] = None
                    bar_executor.submit(handle_closed_bar, msg_sym, bar, "WS")
                else:
                    s_ctx["forming_bar"] = bar
            except Exception as msg_err:
                print(f"[WS 消息处理异常] {msg_err!r}")

        def on_error(_ws, error):
            global_state["ws_connected"] = False
            print(f"[WebSocket 异常] {type(error).__name__}: {error!r}")

        def on_close(_ws, close_status_code, close_msg):
            global_state["ws_connected"] = False
            print(f"[WebSocket 断开] code={close_status_code} msg={close_msg}，5秒后自动重连...")
            persist_bot_state()

        ws_app = websocket.WebSocketApp(
            ws_url,
            on_open=on_open,
            on_message=on_message,
            on_error=on_error,
            on_close=on_close,
        )
        global_state["active_ws"] = ws_app

        disconnected_at = time.time()
        ws_app.run_forever(ping_interval=30, ping_timeout=15)
        global_state["active_ws"] = None
        global_state["ws_connected"] = False
        sleep_with_interrupt(3)

        if time.time() - disconnected_at > 300 and time.time() >= global_state["rest_ban_until"]:
            with symbols_lock:
                cur_symbols = list(global_state["symbols"])
            for sym in cur_symbols:
                if sym in sym_states:
                    sym_states[sym]["kline_buffer"] = seed_kline_buffer(sym, limit=650)


if __name__ == "__main__":
    run_live_bot()
