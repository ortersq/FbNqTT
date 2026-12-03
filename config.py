import json
import os
import re
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    env_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    if os.path.exists(env_file):
        with open(env_file, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip("'\"")
                    if k and k not in os.environ:
                        os.environ[k] = v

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
SL_ATR_BUFFER = 0.75              # 止损外侧防扫损 ATR 缓冲倍数 (扩大容错防插针，高波状态升至 0.90 ATR)
TP_FIB_EXT = 0.50                 # 止盈目标基准：顺势扩展至前高/前低外侧 0.50 波幅，让单笔盈利足以覆盖多次止损
MAX_HOLD_BARS = 96                # 最大持仓 96 根 5m K线 (8小时超时强平)
MIN_RRR = 1.75                    # 最低结构盈亏比基准 (严格非对称盈亏比，单笔赢利 >= 1.75 倍初始止损)
MIN_SL_PCT = 0.0045               # 最小止损空间 >= 0.45% (大幅压低双边 Taker 手续费 R 磨损并避开 5m 随机毛刺)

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

# ================= DeepSeek AI 每日智能诊断与自适应改进配置 =================
DEEPSEEK_API_KEY = os.getenv("DEEPSEEK_API_KEY", "").strip()
DEEPSEEK_BASE_URL = os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com").strip().rstrip("/")
DEEPSEEK_MODEL = os.getenv("DEEPSEEK_MODEL", "deepseek-chat").strip()
DEEPSEEK_AUTO_OPTIMIZE_ENABLED = os.getenv("DEEPSEEK_AUTO_OPTIMIZE_ENABLED", "true").lower() in ("true", "1", "yes")
DEEPSEEK_OPTIMIZE_INTERVAL_HOURS = float(os.getenv("DEEPSEEK_OPTIMIZE_INTERVAL_HOURS", "24"))
DEEPSEEK_TARGET_URL = os.getenv("DEEPSEEK_TARGET_URL", "http://127.0.0.1:3000").strip().rstrip("/")
DEEPSEEK_OVERRIDES_PATH = os.path.join(DATA_DIR, "deepseek_overrides.json")
DEEPSEEK_REPORTS_DIR = os.path.join(DATA_DIR, "deepseek_reports")
DEEPSEEK_LATEST_REPORT_PATH = os.path.join(DATA_DIR, "deepseek_latest_report.json")

# 严谨的量化参数安全边界字典 (min, max, description)，杜绝任何越界破坏风险
DEEPSEEK_SAFETY_BOUNDS: dict[str, tuple[float, float, str]] = {
    "min_sl_pct": (0.0035, 0.0150, "最小止损幅度比率"),
    "sl_atr_buffer": (0.50, 1.50, "止损防扫损 ATR 缓冲"),
    "min_rrr": (1.50, 2.80, "最低结构盈亏比要求"),
    "tp_fib_ext": (0.35, 0.85, "斐波那契止盈扩展位"),
    "fib_min": (0.382, 0.618, "回撤入场深折价下限"),
    "fib_max": (0.700, 0.886, "回撤入场上限"),
    "sl_fib_level": (1.000, 1.250, "斐波那契止损锚定位"),
    "micro_min_wave_atr": (2.0, 4.5, "微周期最小波段高度 ATR"),
    "micro_rev_atr": (1.2, 2.5, "微周期反转阈值 ATR"),
    "risk_per_trade": (0.005, 0.025, "单笔风险占用比率"),
}


def load_deepseek_overrides() -> dict:
    """安全读取持久化的 DeepSeek 参数微调与引擎开关配置"""
    if not os.path.exists(DEEPSEEK_OVERRIDES_PATH):
        return {}
    try:
        with open(DEEPSEEK_OVERRIDES_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def apply_deepseek_overrides_to_globals():
    """将经过安全边界校验的 DeepSeek 优化参数直接动态应用到全局运行参数"""
    overrides = load_deepseek_overrides()
    params = overrides.get("parameters") or {}
    engines = overrides.get("engines") or {}

    global MIN_SL_PCT, SL_ATR_BUFFER, MIN_RRR, TP_FIB_EXT, FIB_MIN, FIB_MAX
    global SL_FIB_LEVEL, MICRO_MIN_WAVE_ATR, MICRO_REV_ATR, RISK_PER_TRADE
    global ENABLE_FIB_ENGINE, ENABLE_SQUEEZE_ENGINE, ENABLE_SWEEP_ENGINE, TRAILING_STOP_ENABLED

    if "min_sl_pct" in params and isinstance(params["min_sl_pct"], (int, float)):
        MIN_SL_PCT = max(0.0035, min(0.0150, float(params["min_sl_pct"])))
    if "sl_atr_buffer" in params and isinstance(params["sl_atr_buffer"], (int, float)):
        SL_ATR_BUFFER = max(0.50, min(1.50, float(params["sl_atr_buffer"])))
    if "min_rrr" in params and isinstance(params["min_rrr"], (int, float)):
        MIN_RRR = max(1.50, min(2.80, float(params["min_rrr"])))
    if "tp_fib_ext" in params and isinstance(params["tp_fib_ext"], (int, float)):
        TP_FIB_EXT = max(0.35, min(0.85, float(params["tp_fib_ext"])))
    if "fib_min" in params and isinstance(params["fib_min"], (int, float)):
        FIB_MIN = max(0.382, min(0.618, float(params["fib_min"])))
    if "fib_max" in params and isinstance(params["fib_max"], (int, float)):
        FIB_MAX = max(0.700, min(0.886, float(params["fib_max"])))
    if "sl_fib_level" in params and isinstance(params["sl_fib_level"], (int, float)):
        SL_FIB_LEVEL = max(1.000, min(1.250, float(params["sl_fib_level"])))
    if "micro_min_wave_atr" in params and isinstance(params["micro_min_wave_atr"], (int, float)):
        MICRO_MIN_WAVE_ATR = max(2.0, min(4.5, float(params["micro_min_wave_atr"])))
    if "micro_rev_atr" in params and isinstance(params["micro_rev_atr"], (int, float)):
        MICRO_REV_ATR = max(1.2, min(2.5, float(params["micro_rev_atr"])))
    if "risk_per_trade" in params and isinstance(params["risk_per_trade"], (int, float)):
        RISK_PER_TRADE = max(0.005, min(0.025, float(params["risk_per_trade"])))

    if "enable_fib_engine" in engines and isinstance(engines["enable_fib_engine"], bool):
        ENABLE_FIB_ENGINE = engines["enable_fib_engine"]
    if "enable_squeeze_engine" in engines and isinstance(engines["enable_squeeze_engine"], bool):
        ENABLE_SQUEEZE_ENGINE = engines["enable_squeeze_engine"]
    if "enable_sweep_engine" in engines and isinstance(engines["enable_sweep_engine"], bool):
        ENABLE_SWEEP_ENGINE = engines["enable_sweep_engine"]
    if "trailing_stop_enabled" in engines and isinstance(engines["trailing_stop_enabled"], bool):
        TRAILING_STOP_ENABLED = engines["trailing_stop_enabled"]


# 初始化时自动加载生效
apply_deepseek_overrides_to_globals()

