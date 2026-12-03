#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DeepSeek AI 每日量化策略诊断与自适应改进引擎 (DeepSeek CTA Auto-Optimizer)
========================================================================
功能概述:
  1. 自动化访问本地/远端控制台或磁盘状态，提取实盘/模拟盘已平仓交易、手续费、开仓信号、拦截原因与持仓；
  2. 调用 DeepSeek 大模型 (OpenAI 兼容接口: /chat/completions, 默认 deepseek-chat / deepseek-reasoner)；
  3. 进行深度量化归因诊断：胜率、盈亏比(Payoff Ratio)、手续费侵蚀比、三引擎质量与移动止损出场效率；
  4. 给出严谨参数微调建议，并通过内置数学安全边界(Safety Bounds)自动校验防穿仓/防过度拟合；
  5. 安全持久化至 data/deepseek_overrides.json，并生成每日报告及 Telegram 摘要推送。
"""

import os
import sys
import json
import time
import re
import argparse
from datetime import datetime, timezone
try:
    import requests
except ImportError:
    requests = None

import config

def http_get_json(url: str, timeout: float = 8.0) -> tuple[bool, dict | list | None, int, str]:
    """发起 HTTP GET 请求并解析 JSON，优先使用 requests，自动降级标准库 urllib"""
    if requests is not None:
        try:
            r = requests.get(url, timeout=timeout)
            return r.ok, (r.json() if r.ok else None), r.status_code, (r.text if not r.ok else "")
        except Exception as e:
            return False, None, 0, str(e)

    import urllib.request
    import urllib.error
    req = urllib.request.Request(url, headers={"User-Agent": "DeepSeek-CTA-Optimizer/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status_code = resp.status
            body = resp.read().decode("utf-8")
            return (200 <= status_code < 300), json.loads(body), status_code, ""
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="ignore")
        return False, None, e.code, err_body
    except Exception as e:
        return False, None, 0, str(e)


def http_post_json(url: str, headers: dict, payload: dict, timeout: float = 60.0) -> tuple[bool, dict | None, int, str]:
    """发起 HTTP POST JSON 请求，优先使用 requests，自动降级标准库 urllib"""
    if requests is not None:
        try:
            r = requests.post(url, headers=headers, json=payload, timeout=timeout)
            return r.ok, (r.json() if r.ok else None), r.status_code, (r.text if not r.ok else "")
        except Exception as e:
            return False, None, 0, str(e)

    import urllib.request
    import urllib.error
    data_bytes = json.dumps(payload).encode("utf-8")
    req_headers = dict(headers)
    req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data_bytes, headers=req_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status_code = resp.status
            body = resp.read().decode("utf-8")
            return (200 <= status_code < 300), json.loads(body), status_code, ""
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="ignore")
        return False, None, e.code, err_body
    except Exception as e:
        return False, None, 0, str(e)

# ================= 安全边界校验规则 =================
SAFETY_BOUNDS: dict[str, tuple[float, float, str]] = config.DEEPSEEK_SAFETY_BOUNDS


def validate_parameter_updates(proposed: dict) -> tuple[dict, list[str]]:
    """严格根据量化风控安全边界校验 DeepSeek 建议的参数微调，过滤非法键或越界值"""
    validated = {}
    warnings = []
    if not isinstance(proposed, dict):
        return validated, ["建议参数格式错误，非 JSON 字典"]

    for k, v in proposed.items():
        if k not in SAFETY_BOUNDS:
            continue
        try:
            val = float(v)
        except (ValueError, TypeError):
            warnings.append(f"参数 {k} 的值 {v!r} 无法转为浮点数，已忽略")
            continue

        min_v, max_v, desc = SAFETY_BOUNDS[k]
        if val < min_v:
            clamped = min_v
            warnings.append(f"{desc} ({k}) 建议值 {val} 低于安全下限 {min_v}，已自动兜底至 {clamped}")
            validated[k] = clamped
        elif val > max_v:
            clamped = max_v
            warnings.append(f"{desc} ({k}) 建议值 {val} 高于安全上限 {max_v}，已自动兜底至 {clamped}")
            validated[k] = clamped
        else:
            # 保持合理精度
            if k in ("min_sl_pct",):
                validated[k] = round(val, 5)
            elif k in ("fib_min", "fib_max", "sl_fib_level", "tp_fib_ext"):
                validated[k] = round(val, 3)
            else:
                validated[k] = round(val, 2)

    return validated, warnings


def validate_engine_toggles(proposed: dict) -> dict:
    """校验三引擎与移动止盈开关布尔值"""
    valid_keys = ("enable_fib_engine", "enable_squeeze_engine", "enable_sweep_engine", "trailing_stop_enabled")
    toggles = {}
    if not isinstance(proposed, dict):
        return toggles
    for k in valid_keys:
        if k in proposed:
            toggles[k] = bool(proposed[k])
    return toggles


def fetch_live_forensics(target_url: str = "http://127.0.0.1:3000", days: int = 7) -> dict:
    """从本地/远端控制台或本地磁盘提取完整交易账单与系统状态数据"""
    base_url = target_url.rstrip("/")
    forensics = {
        "fetchedAt": int(time.time() * 1000),
        "targetUrl": base_url,
        "days": days,
        "source": "network",
        "status": {},
        "botState": {},
        "closedTrades": [],
        "metrics": {},
        "logsTail": [],
    }

    # 1. 尝试从 HTTP 接口获取实盘状态
    ok_st, data_st, _, err_st = http_get_json(f"{base_url}/api/status", timeout=6)
    if ok_st and isinstance(data_st, dict):
        forensics["status"] = data_st
    elif err_st:
        forensics["statusError"] = err_st

    ok_bot, data_bot, _, err_bot = http_get_json(f"{base_url}/api/bot/state", timeout=6)
    if ok_bot and isinstance(data_bot, dict):
        forensics["botState"] = data_bot
    elif err_bot:
        forensics["botStateError"] = err_bot

    ok_tr, data_tr, _, err_tr = http_get_json(f"{base_url}/api/bot/closed-trades?days={days}", timeout=8)
    if ok_tr and isinstance(data_tr, dict):
        forensics["closedTrades"] = data_tr.get("trades") or []
    elif err_tr:
        forensics["closedTradesError"] = err_tr

    # 2. 如果网络接口为空（例如未启动 Web 进程），回退直接读取本地磁盘状态
    if not forensics["botState"] and os.path.exists(config.BOT_STATE_PATH):
        try:
            with open(config.BOT_STATE_PATH, "r", encoding="utf-8") as f:
                forensics["botState"] = json.load(f)
            forensics["source"] = "disk_fallback"
        except Exception:
            pass

    # 3. 提取最近运行日志最后 60 行
    log_file = os.path.join(os.path.dirname(__file__), "logs", "bot-out.log")
    if os.path.exists(log_file):
        try:
            with open(log_file, "r", encoding="utf-8", errors="ignore") as f:
                lines = f.readlines()
                forensics["logsTail"] = [ln.strip() for ln in lines[-60:] if ln.strip()]
        except Exception:
            pass

    # 4. 计算量化取证核心衍生指标
    trades = forensics["closedTrades"]
    total = len(trades)
    wins = [t for t in trades if float(t.get("netPnl") or 0) > 0]
    losses = [t for t in trades if float(t.get("netPnl") or 0) < 0]
    scratches = [t for t in trades if float(t.get("netPnl") or 0) == 0]

    gross_profit = sum(float(t.get("realizedPnl") or 0) for t in wins if float(t.get("realizedPnl") or 0) > 0)
    gross_loss = sum(abs(float(t.get("realizedPnl") or 0)) for t in losses if float(t.get("realizedPnl") or 0) < 0)
    total_fees = sum(float(t.get("fee") or 0) for t in trades)
    net_pnl = sum(float(t.get("netPnl") or 0) for t in trades)

    win_count = len(wins)
    loss_count = len(losses)
    win_rate = (win_count / total * 100.0) if total > 0 else 0.0
    avg_win = (gross_profit / win_count) if win_count > 0 else 0.0
    avg_loss = (gross_loss / loss_count) if loss_count > 0 else 0.0
    payoff_ratio = (avg_win / avg_loss) if avg_loss > 0 else (9.99 if avg_win > 0 else 0.0)
    profit_factor = (gross_profit / gross_loss) if gross_loss > 0 else (9.99 if gross_profit > 0 else 1.0)
    fee_drag_pct = (total_fees / max(1.0, gross_profit) * 100.0) if gross_profit > 0 else 100.0

    # 统计出场原因
    exit_reasons = {}
    for t in trades:
        reason = str(t.get("exitReason") or "CLOSED").upper()
        exit_reasons[reason] = exit_reasons.get(reason, 0) + 1

    # 统计分币种盈亏
    by_symbol = {}
    for t in trades:
        sym = str(t.get("symbol") or "UNKNOWN").upper()
        s_item = by_symbol.setdefault(sym, {"trades": 0, "wins": 0, "losses": 0, "netPnl": 0.0, "fees": 0.0})
        s_item["trades"] += 1
        npnl = float(t.get("netPnl") or 0)
        s_item["netPnl"] += npnl
        s_item["fees"] += float(t.get("fee") or 0)
        if npnl > 0:
            s_item["wins"] += 1
        elif npnl < 0:
            s_item["losses"] += 1

    # 当前生效参数
    overrides = config.load_deepseek_overrides()
    current_params = {
        "min_sl_pct": config.MIN_SL_PCT,
        "sl_atr_buffer": config.SL_ATR_BUFFER,
        "min_rrr": config.MIN_RRR,
        "tp_fib_ext": config.TP_FIB_EXT,
        "fib_min": config.FIB_MIN,
        "fib_max": config.FIB_MAX,
        "sl_fib_level": config.SL_FIB_LEVEL,
        "micro_min_wave_atr": config.MICRO_MIN_WAVE_ATR,
        "micro_rev_atr": config.MICRO_REV_ATR,
        "risk_per_trade": config.RISK_PER_TRADE,
        "enable_fib_engine": config.ENABLE_FIB_ENGINE,
        "enable_squeeze_engine": config.ENABLE_SQUEEZE_ENGINE,
        "enable_sweep_engine": config.ENABLE_SWEEP_ENGINE,
        "trailing_stop_enabled": config.TRAILING_STOP_ENABLED,
    }

    forensics["metrics"] = {
        "totalTrades": total,
        "winCount": win_count,
        "lossCount": loss_count,
        "scratchCount": len(scratches),
        "winRatePct": round(win_rate, 1),
        "grossProfit": round(gross_profit, 2),
        "grossLoss": round(gross_loss, 2),
        "totalFees": round(total_fees, 2),
        "netPnl": round(net_pnl, 2),
        "avgWin": round(avg_win, 2),
        "avgLoss": round(avg_loss, 2),
        "payoffRatio": round(payoff_ratio, 2),
        "profitFactor": round(profit_factor, 2),
        "feeDragPct": round(fee_drag_pct, 1),
        "exitReasons": exit_reasons,
        "bySymbol": by_symbol,
        "currentParams": current_params,
        "hasOverrides": bool(overrides),
    }

    return forensics


def build_deepseek_prompt(forensics: dict) -> tuple[str, str]:
    """构建高质量、高度量化且严格遵循风控安全的 DeepSeek Prompt"""
    metrics = forensics.get("metrics") or {}
    cur_params = metrics.get("currentParams") or {}
    status = forensics.get("status") or {}
    bot_state = forensics.get("botState") or {}
    recent_events = (bot_state.get("recent_events") or [])[-12:]
    logs_tail = (forensics.get("logsTail") or [])[-20:]

    system_prompt = (
        "你是一位顶级高频量化对冲基金的风险管理总监兼 CTA 策略架构师。"
        "正在对运行在币安 USDT 永续合约上的因果多币种量化机器人进行【每日盈亏归因诊断与策略代码自进化改进】。\n"
        "该系统核心机制：\n"
        "1. 5m因果 ZigZag 斐波那契回踩 (FIB_PULLBACK) + 15m高周期顺势 + 盘口主动买卖比过滤；\n"
        "2. 紧缩通道放量突破 (SQUEEZE_BREAKOUT)；\n"
        "3. 24K流动性扫损收回 (LIQUIDITY_SWEEP)；\n"
        "4. 动态移动保本与 ATR 追踪锁盈 (+1.75R 锁 +0.45R，+2.25R 启动 ATR 追踪)；\n"
        "5. 零未来函数与 Walk-Forward 滚动机器学习校准。\n\n"
        "你的任务：\n"
        "1. 深度剖析当前实盘/模拟盘表现（胜率、盈亏比覆盖情况、手续费侵蚀程度、扫损假破、各币种盈利贡献）；\n"
        "2. 指出当前策略在 5m 噪声或插针下的痛点并给出具体代码/逻辑优化方向；\n"
        "3. 在给定的严格安全边界内给出具体的数值微调建议；\n"
        "4. 输出必须包含两部分：\n"
        "   - 第一部分：详细专业的中文量化诊断报告 (Markdown 格式)；\n"
        "   - 第二部分：严格合法的 JSON Action 块，供程序自动化解析和安全落地（包裹在 ```json 与 ``` 之间）。"
    )

    user_prompt = f"""
【量化机器人运行取证数据 (最近 {forensics.get('days', 7)} 天)】
- 目标监控币种: {', '.join(status.get('symbols', config.DEFAULT_SYMBOLS))}
- 运行模式: {'真实实盘 (Live)' if not status.get('isTestnet', True) else '模拟盘 (Demo)'}
- 总平仓交易数: {metrics.get('totalTrades', 0)} 笔 (胜: {metrics.get('winCount', 0)}, 负: {metrics.get('lossCount', 0)})
- 胜率: {metrics.get('winRatePct', 0)}%
- 毛利: +${metrics.get('grossProfit', 0):.2f} | 毛亏: -${metrics.get('grossLoss', 0):.2f}
- 累计扣除手续费: -${metrics.get('totalFees', 0):.2f} (手续费占毛利磨损比: {metrics.get('feeDragPct', 0):.1f}%)
- 净盈亏 (Net PnL): ${metrics.get('netPnl', 0):+.2f}
- 平均单笔盈利: ${metrics.get('avgWin', 0):.2f} | 平均单笔亏损: ${metrics.get('avgLoss', 0):.2f}
- 盈亏覆盖比 (Payoff Ratio): {metrics.get('payoffRatio', 0):.2f}x (需 >= 1.75x 才能实现非对称盈利覆盖)
- 盈利因子 (Profit Factor): {metrics.get('profitFactor', 0):.2f}
- 平仓原因分布: {json.dumps(metrics.get('exitReasons', {}), ensure_ascii=False)}
- 分币种盈亏明细: {json.dumps(metrics.get('bySymbol', {}), ensure_ascii=False)}

【当前生效策略参数】
- 最小止损空间 (min_sl_pct): {cur_params.get('min_sl_pct', config.MIN_SL_PCT):.4f} (对应 {cur_params.get('min_sl_pct', config.MIN_SL_PCT)*100:.2f}%)
- 防扫损 ATR 缓冲 (sl_atr_buffer): {cur_params.get('sl_atr_buffer', config.SL_ATR_BUFFER)} ATR
- 最低结构盈亏比 (min_rrr): {cur_params.get('min_rrr', config.MIN_RRR)}
- 斐波那契止盈扩展 (tp_fib_ext): {cur_params.get('tp_fib_ext', config.TP_FIB_EXT)}
- 回撤入场区间: [{cur_params.get('fib_min', config.FIB_MIN)}, {cur_params.get('fib_max', config.FIB_MAX)}]
- 最小微波段高度 (micro_min_wave_atr): {cur_params.get('micro_min_wave_atr', config.MICRO_MIN_WAVE_ATR)} ATR
- 微波段反转阈值 (micro_rev_atr): {cur_params.get('micro_rev_atr', config.MICRO_REV_ATR)} ATR
- 移动止盈开关 (trailing_stop_enabled): {cur_params.get('trailing_stop_enabled', True)}
- 三引擎启用状态: Fib={cur_params.get('enable_fib_engine')}, Squeeze={cur_params.get('enable_squeeze_engine')}, Sweep={cur_params.get('enable_sweep_engine')}

【系统允许的安全微调参数范围 (严禁越界)】
{json.dumps({k: {'min': v[0], 'max': v[1], 'desc': v[2]} for k, v in SAFETY_BOUNDS.items()}, ensure_ascii=False, indent=2)}

【最近重要机器人日志与告警片段】
{chr(10).join(logs_tail) if logs_tail else '暂无异常告警'}

【请给出诊断与改进】
请在最后附带严格合法的 JSON 块：
```json
{{
  "health_score": 85,
  "summary": "...",
  "key_findings": ["...", "..."],
  "parameter_updates": {{
    "min_sl_pct": 0.0048,
    "sl_atr_buffer": 0.80,
    "min_rrr": 1.80,
    "tp_fib_ext": 0.55,
    "micro_min_wave_atr": 2.8,
    "micro_rev_atr": 1.6
  }},
  "engine_toggles": {{
    "enable_fib_engine": true,
    "enable_squeeze_engine": true,
    "enable_sweep_engine": true,
    "trailing_stop_enabled": true
  }},
  "code_recommendations": [
    "建议1...",
    "建议2..."
  ]
}}
```
"""
    return system_prompt, user_prompt


def call_deepseek_api(system_prompt: str, user_prompt: str) -> dict:
    """调用 DeepSeek 兼容接口进行深度归因与自适应策略优化"""
    api_key = config.DEEPSEEK_API_KEY
    if not api_key:
        return {
            "ok": False,
            "error": "服务端未配置 DEEPSEEK_API_KEY，请在 .env 中设置后重启。",
        }

    base_url = config.DEEPSEEK_BASE_URL.rstrip("/")
    model = config.DEEPSEEK_MODEL or "deepseek-chat"
    endpoint = f"{base_url}/chat/completions"

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": 0.25,
        "max_tokens": 3500,
    }

    t0 = time.time()
    ok, data, status_code, err_text = http_post_json(endpoint, headers=headers, payload=payload, timeout=60)
    elapsed = round(time.time() - t0, 2)
    if not ok or not isinstance(data, dict):
        return {
            "ok": False,
            "status_code": status_code,
            "error": f"DeepSeek API 响应异常 ({status_code}): {err_text[:300] if err_text else '未返回有效 JSON 数据'}",
        }

    choices = data.get("choices") or []
    if not choices:
        return {"ok": False, "error": "DeepSeek 返回了空的 choices 列表"}

    content = choices[0].get("message", {}).get("content", "")
    return {
        "ok": True,
        "model": model,
        "elapsed_seconds": elapsed,
        "raw_content": content,
        "usage": data.get("usage", {}),
    }


def parse_deepseek_output(raw_content: str) -> dict:
    """从 DeepSeek 响应中提取 Markdown 分析报告与格式化 JSON 建议"""
    # 查找 ```json ... ``` 块
    match = re.search(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", raw_content, re.IGNORECASE)
    parsed_json = {}
    if match:
        try:
            parsed_json = json.loads(match.group(1))
        except Exception:
            pass

    # 兜底直接找最外层花括号
    if not parsed_json:
        match_brace = re.search(r"(\{[\s\S]*\})", raw_content)
        if match_brace:
            try:
                parsed_json = json.loads(match_brace.group(1))
            except Exception:
                pass

    return {
        "markdownReport": raw_content.strip(),
        "parsedAction": parsed_json,
    }


def execute_daily_optimization(
    target_url: str = None,
    days: int = 7,
    auto_apply: bool = False,
    notifier=None,
) -> dict:
    """主执行流程：取证 -> 调用 DeepSeek -> 校验安全边界 -> 持久化报告与参数 -> Telegram 通知"""
    url = target_url or config.DEEPSEEK_TARGET_URL or "http://127.0.0.1:3000"
    forensics = fetch_live_forensics(url, days=days)
    system_prompt, user_prompt = build_deepseek_prompt(forensics)

    api_res = call_deepseek_api(system_prompt, user_prompt)
    now_ts = int(time.time() * 1000)
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

    report_payload = {
        "generatedAt": now_ts,
        "generatedAtIso": now_iso,
        "targetUrl": url,
        "metricsSnapshot": forensics.get("metrics"),
        "success": False,
        "autoApplied": False,
        "validationWarnings": [],
        "healthScore": 70,
        "summary": "",
        "keyFindings": [],
        "proposedParameters": {},
        "validatedParameters": {},
        "proposedEngines": {},
        "codeRecommendations": [],
        "markdownReport": "",
        "error": None,
    }

    if not api_res.get("ok"):
        report_payload["error"] = api_res.get("error")
        # 即使 API 调用失败，也记录快照
        os.makedirs(config.DEEPSEEK_REPORTS_DIR, exist_ok=True)
        with open(config.DEEPSEEK_LATEST_REPORT_PATH, "w", encoding="utf-8") as f:
            json.dump(report_payload, f, ensure_ascii=False, indent=2)
        return report_payload

    parsed = parse_deepseek_output(api_res["raw_content"])
    action = parsed.get("parsedAction") or {}
    report_payload["markdownReport"] = parsed.get("markdownReport") or ""
    report_payload["healthScore"] = int(action.get("health_score", 75))
    report_payload["summary"] = action.get("summary") or "DeepSeek 每日诊断分析已完成"
    report_payload["keyFindings"] = action.get("key_findings") or []
    report_payload["codeRecommendations"] = action.get("code_recommendations") or []
    report_payload["proposedParameters"] = action.get("parameter_updates") or {}
    report_payload["proposedEngines"] = validate_engine_toggles(action.get("engine_toggles") or {})

    # 安全边界校验
    val_params, warnings = validate_parameter_updates(report_payload["proposedParameters"])
    report_payload["validatedParameters"] = val_params
    report_payload["validationWarnings"] = warnings
    report_payload["success"] = True

    # 保存报告至历史目录与最新文件
    os.makedirs(config.DEEPSEEK_REPORTS_DIR, exist_ok=True)
    report_filename = f"deepseek_report_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}.json"
    full_report_path = os.path.join(config.DEEPSEEK_REPORTS_DIR, report_filename)
    with open(full_report_path, "w", encoding="utf-8") as f:
        json.dump(report_payload, f, ensure_ascii=False, indent=2)
    with open(config.DEEPSEEK_LATEST_REPORT_PATH, "w", encoding="utf-8") as f:
        json.dump(report_payload, f, ensure_ascii=False, indent=2)

    # 如果启用了自动落地或显式请求应用，写入 data/deepseek_overrides.json
    if auto_apply and val_params:
        overrides_data = {
            "updatedAt": now_ts,
            "updatedAtIso": now_iso,
            "appliedBy": "deepseek_auto_optimizer",
            "healthScore": report_payload["healthScore"],
            "summary": report_payload["summary"],
            "parameters": val_params,
            "engines": report_payload["proposedEngines"],
        }
        with open(config.DEEPSEEK_OVERRIDES_PATH, "w", encoding="utf-8") as f:
            json.dump(overrides_data, f, ensure_ascii=False, indent=2)
        config.apply_deepseek_overrides_to_globals()
        report_payload["autoApplied"] = True

    # Telegram 通知
    if notifier and notifier.is_bound:
        try:
            tg_text = (
                f"🤖 <b>[DeepSeek AI 每日量化策略诊断与优化]</b>\n"
                f"策略健康评分: <b>{report_payload['healthScore']}/100</b>\n"
                f"核心诊断: {report_payload['summary'][:160]}\n"
            )
            if report_payload["autoApplied"]:
                param_strs = [f"{k}: {v}" for k, v in val_params.items()]
                tg_text += f"\n✅ <b>已安全自适应微调参数:</b>\n" + "\n".join(f"• {s}" for s in param_strs[:5])
            notifier.send(tg_text)
        except Exception as e:
            print(f"[DeepSeek Telegram 推送异常] {e}")

    return report_payload


def main():
    parser = argparse.ArgumentParser(description="DeepSeek AI 每日量化策略诊断与自适应改进")
    parser.add_argument("--target-url", default=None, help="目标量化控制台 URL (默认 http://127.0.0.1:3000)")
    parser.add_argument("--days", type=int, default=7, help="分析历史天数 (默认 7 天)")
    parser.add_argument("--apply", action="store_true", help="自动将校验通过的参数覆盖并落地到运行中")
    parser.add_argument("--json", action="store_true", help="仅输出机器可读的 JSON 结构")
    args = parser.parse_args()

    res = execute_daily_optimization(
        target_url=args.target_url,
        days=args.days,
        auto_apply=args.apply or config.DEEPSEEK_AUTO_OPTIMIZE_ENABLED,
    )

    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        if res.get("success"):
            print(f"\n=======================================================")
            print(f"  DeepSeek 每日智能策略诊断完成！健康评分: {res.get('healthScore')}/100")
            print(f"  核心摘要: {res.get('summary')}")
            print(f"=======================================================\n")
            print("【安全校验生效参数】:")
            for k, v in res.get("validatedParameters", {}).items():
                desc = SAFETY_BOUNDS.get(k, (0, 0, k))[2]
                print(f"  • {desc} ({k}): {v}")
            if res.get("autoApplied"):
                print(f"\n✅ 已自动写入 {config.DEEPSEEK_OVERRIDES_PATH} 并热更新至策略引擎！")
            else:
                print(f"\n⏸️ 自动应用未启用（可使用 --apply 或在控制台一键应用）。")
        else:
            print(f"❌ DeepSeek 诊断失败: {res.get('error')}")


if __name__ == "__main__":
    main()
