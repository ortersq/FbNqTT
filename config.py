import json
import os
import re
from dotenv import load_dotenv

# 加载本地 .env 环境变量
load_dotenv()

# ================= 交易标的配置 =================
DEFAULT_SYMBOLS = ["XAUUSDT", "BTCUSDT", "ETHUSDT"]
MAX_MONITORED_SYMBOLS = 8
SYMBOL_REGEX = re.compile(r"^[A-Z0-9]{2,15}USDT$")

TIMEFRAME = "5m"
DAYS_TO_FETCH = 180               # 增量拉取最近 180 天 (~51,840 根5m K线)

DATA_DIR = "data"
MODEL_DIR = "models"
MONITORED_SYMBOLS_PATH = os.path.join(DATA_DIR, "monitored_symbols.json")
BOT_STATE_PATH = os.path.join(DATA_DIR, "bot_live_state.json")
TELEGRAM_CHAT_CACHE = os.path.join(DATA_DIR, "telegram_chat_id.txt")


def normalize_symbol(raw: str) -> str | None:
    if not isinstance(raw, str):
        return None
    trimmed = raw.strip().upper()
    if not trimmed or not re.fullmatch(r"[A-Z0-9\-_/ ]+", trimmed):
        return None
    cleaned = re.sub(r"[\-_/ ]", "", trimmed)
    if not cleaned:
        return None
    with_quote = cleaned if cleaned.endswith("USDT") else f"{cleaned}USDT"
    return with_quote if SYMBOL_REGEX.match(with_quote) else None


def normalize_symbol_list(items) -> list[str]:
    if not isinstance(items, (list, tuple)):
        return list(DEFAULT_SYMBOLS)
    seen = set()
    out = []
    for item in items:
        norm = normalize_symbol(item)
        if norm and norm not in seen:
            seen.add(norm)
            out.append(norm)
            if len(out) >= MAX_MONITORED_SYMBOLS:
                break
    return out if out else list(DEFAULT_SYMBOLS)


def load_active_symbols() -> list[str]:
    """优先读取 Web 控制台持久化的 data/monitored_symbols.json，其次读取 .env 中的 SYMBOLS"""
    if os.path.exists(MONITORED_SYMBOLS_PATH):
        try:
            with open(MONITORED_SYMBOLS_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, list):
                return normalize_symbol_list(data)
        except Exception:
            pass

    env_symbols = os.getenv("SYMBOLS", "").strip()
    if env_symbols:
        return normalize_symbol_list([s.strip() for s in env_symbols.split(",") if s.strip()])

    return list(DEFAULT_SYMBOLS)


def to_ccxt_symbol(symbol: str) -> str:
    norm = normalize_symbol(symbol) or "XAUUSDT"
    base = norm[:-4]
    return f"{base}/USDT:USDT"


def get_asset_unit(symbol: str) -> str:
    norm = normalize_symbol(symbol) or "XAUUSDT"
    return norm[:-4] if norm.endswith("USDT") and len(norm) > 4 else norm


def get_data_path(symbol: str = "XAUUSDT") -> str:
    norm = normalize_symbol(symbol) or "XAUUSDT"
    return os.path.join(DATA_DIR, f"{norm}_5m.csv")


def get_model_path(symbol: str = "XAUUSDT", for_write: bool = False) -> str:
    norm = normalize_symbol(symbol) or "XAUUSDT"
    standard_path = os.path.join(MODEL_DIR, f"{norm}_fib_model.pkl")
    legacy_xau_path = os.path.join(MODEL_DIR, "xau_fib_model.pkl")
    if not for_write and norm == "XAUUSDT" and not os.path.exists(standard_path) and os.path.exists(legacy_xau_path):
        return legacy_xau_path
    return standard_path


SYMBOLS = load_active_symbols()
SYMBOL_RAW = SYMBOLS[0]           # 主默认标的 (向后兼容单标的配置)
SYMBOL_CCXT = to_ccxt_symbol(SYMBOL_RAW)
DATA_PATH = get_data_path(SYMBOL_RAW)
MODEL_PATH = get_model_path(SYMBOL_RAW)

# ================= 多引擎融合、多周期降噪与移动止盈止损配置 =================
ADAPTIVE_PARAMS_ENABLED = True    # True=实时行情状态自适应 + Walk-Forward 定期寻优
SIGNAL_TIMEFRAME_MODE = os.getenv("SIGNAL_TIMEFRAME_MODE", "auto_mtf").strip().lower()  # auto_mtf | 15m | 5m
ENABLE_FIB_ENGINE = os.getenv("ENABLE_FIB_ENGINE", "true").lower() in ("true", "1", "yes")
ENABLE_SQUEEZE_ENGINE = os.getenv("ENABLE_SQUEEZE_ENGINE", "true").lower() in ("true", "1", "yes")
ENABLE_SWEEP_ENGINE = os.getenv("ENABLE_SWEEP_ENGINE", "true").lower() in ("true", "1", "yes")
TRAILING_STOP_ENABLED = os.getenv("TRAILING_STOP_ENABLED", "true").lower() in ("true", "1", "yes")

MICRO_REV_ATR = 1.6               # 微周期 ZigZag 反转阈值基准 (ATR倍数，过滤毛刺)
MICRO_MIN_WAVE_ATR = 2.8          # 微周期最小有效波段高度基准
MESO_REV_ATR = 3.2                # 中周期 ZigZag 反转阈值 (捕捉大小周期共振)
MESO_MIN_WAVE_ATR = 6.0           # 中周期最小有效波段高度

FIB_MIN = 0.48                    # 斐波那契回撤入场区间下限基准 (深回撤买在便宜区，显著扩大潜在盈亏比)
FIB_MAX = 0.786                   # 斐波那契回撤入场区间上限基准
SL_FIB_LEVEL = 1.050              # 止损锚定在波段起点外侧 (1.050x 波幅) 防假破扫损
SL_ATR_BUFFER = 0.60              # 止损外侧防扫损 ATR 缓冲倍数 (高波状态可自适应升至 0.75 ATR)
TP_FIB_EXT = 0.50                 # 止盈目标基准：顺势扩展至前高/前低外侧 0.50 波幅，让单笔盈利足以覆盖多次止损
MAX_HOLD_BARS = 96                # 最大持仓 96 根 5m K线 (8小时超时强平)
MIN_RRR = 1.75                    # 最低结构盈亏比基准 (严格非对称盈亏比，单笔赢利 >= 1.75 倍初始止损)
MIN_SL_PCT = 0.0022               # 最小止损空间 >= 0.22% (显著压低双边 Taker 手续费 R 磨损)

# ================= 成本与风控参数 =================
MAKER_FEE = 0.0002                # 币安 USDT-M 合约 Maker 0.02%
TAKER_FEE = 0.0005                # 币安 USDT-M 合约 Taker 0.05%
SLIPPAGE = 0.0001                 # 预估单边滑点 0.01%
RISK_PER_TRADE = 0.01             # 以损定仓：单笔最大风险 1%
MAX_LEVERAGE = 5.0                # 严控名义杠杆上限 5x
AUTO_MAX_POSITIONS_BY_SYMBOLS = os.getenv("AUTO_MAX_POSITIONS_BY_SYMBOLS", "true").lower() in ("true", "1", "yes")
_RAW_MAX_CONCURRENT_POSITIONS = os.getenv("MAX_CONCURRENT_POSITIONS", "auto").strip().lower()


def resolve_max_concurrent_positions(monitored_count: int | None = None) -> int:
    """根据当前监控币种数量动态调节最大同时开仓上限；关闭自动模式且配置显式数字时才锁定固定上限。"""
    count = int(monitored_count if monitored_count is not None else len(load_active_symbols()))
    dynamic_slots = max(1, min(MAX_MONITORED_SYMBOLS, count))
    if AUTO_MAX_POSITIONS_BY_SYMBOLS or _RAW_MAX_CONCURRENT_POSITIONS in ("", "auto", "0"):
        return dynamic_slots
    try:
        fixed = int(_RAW_MAX_CONCURRENT_POSITIONS)
        return max(1, min(MAX_MONITORED_SYMBOLS, fixed))
    except Exception:
        return dynamic_slots


MAX_CONCURRENT_POSITIONS = resolve_max_concurrent_positions(len(SYMBOLS))  # 默认跟随监控币种数量动态变化
PORTFOLIO_MARGIN_UTILIZATION = float(os.getenv("PORTFOLIO_MARGIN_UTILIZATION", "0.85"))  # 全账户最大有效保证金分配比例（保留 15% 抗回撤与手续费缓冲）
DAILY_MAX_LOSS_PCT = 0.03         # 单日亏损熔断 3%

# ================= Walk-Forward 自动进化参数 =================
TRAIN_WINDOW_BARS = 12960         # 滚动训练窗口：45天 (45 * 288)
STEP_WINDOW_BARS = 288            # 自适应进化步长：每 24 小时自动重训与参数寻优一次 (288 根 5m)
EMBARGO_BARS = 72                 # 训练/测试隔离带，杜绝标签重叠泄露

# ================= 实盘/模拟盘开关与通知 =================
DEMO_MODE = os.getenv("DEMO_MODE", "true").lower() in ("true", "1", "yes")
USE_MAKER_ENTRY = os.getenv("USE_MAKER_ENTRY", "false").lower() in ("true", "1", "yes")  # False=市价秒成交防踏空 (Taker 0.05%)；True=限价挂单 (Maker 0.02%)
API_KEY = os.getenv("BINANCE_API_KEY", "")
API_SECRET = os.getenv("BINANCE_API_SECRET", "")
TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "").strip()
