import test from 'node:test';
import assert from 'node:assert/strict';

// DeepSeek Safety Bounds reference
const DEEPSEEK_SAFETY_BOUNDS: Record<string, [number, number, string]> = {
  min_sl_pct: [0.0035, 0.015, '最小止损幅度比率'],
  sl_atr_buffer: [0.5, 1.5, '止损防扫损 ATR 缓冲'],
  min_rrr: [1.5, 2.8, '最低结构盈亏比要求'],
  tp_fib_ext: [0.35, 0.85, '斐波那契止盈扩展位'],
  fib_min: [0.382, 0.618, '回撤入场深折价下限'],
  fib_max: [0.7, 0.886, '回撤入场上限'],
  sl_fib_level: [1.0, 1.25, '斐波那契止损锚定位'],
  micro_min_wave_atr: [2.0, 4.5, '微周期最小波段高度 ATR'],
  micro_rev_atr: [1.2, 2.5, '微周期反转阈值 ATR'],
  risk_per_trade: [0.005, 0.025, '单笔风险占用比率'],
};

function validateParameterUpdates(proposed: Record<string, any>): {
  validated: Record<string, number>;
  warnings: string[];
} {
  const validated: Record<string, number> = {};
  const warnings: string[] = [];

  for (const [k, [minV, maxV, desc]] of Object.entries(DEEPSEEK_SAFETY_BOUNDS)) {
    if (k in proposed) {
      const val = Number(proposed[k]);
      if (Number.isFinite(val)) {
        if (val < minV) {
          warnings.push(`${desc} (${k}) 设定值 ${val} 低于安全下限 ${minV}，已自动兜底为 ${minV}`);
          validated[k] = minV;
        } else if (val > maxV) {
          warnings.push(`${desc} (${k}) 设定值 ${val} 高于安全上限 ${maxV}，已自动兜底为 ${maxV}`);
          validated[k] = maxV;
        } else {
          validated[k] = k === 'min_sl_pct' ? Math.round(val * 100000) / 100000 : Math.round(val * 1000) / 1000;
        }
      } else {
        warnings.push(`参数 ${k} 无法转换为有效数字`);
      }
    }
  }

  return { validated, warnings };
}

function parseModelActionJson(rawText: string): Record<string, any> | null {
  const match = rawText.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  if (match) {
    try {
      return JSON.parse(match[1]);
    } catch {
      // fallback
    }
  }
  const matchBrace = rawText.match(/(\{[\s\S]*\})/);
  if (matchBrace) {
    try {
      return JSON.parse(matchBrace[1]);
    } catch {
      return null;
    }
  }
  return null;
}

test('validateParameterUpdates clamps out-of-bound recommendations and preserves safe ones', () => {
  const input = {
    min_sl_pct: 0.0010, // below 0.0035 safety limit -> clamp to 0.0035
    sl_atr_buffer: 2.20, // above 1.50 safety limit -> clamp to 1.50
    min_rrr: 1.85, // within [1.50, 2.80] -> preserved
    tp_fib_ext: 0.55, // within [0.35, 0.85] -> preserved
    unrecognized_param: 999, // ignored
  };

  const { validated, warnings } = validateParameterUpdates(input);
  assert.equal(validated.min_sl_pct, 0.0035);
  assert.equal(validated.sl_atr_buffer, 1.5);
  assert.equal(validated.min_rrr, 1.85);
  assert.equal(validated.tp_fib_ext, 0.55);
  assert.equal((validated as any).unrecognized_param, undefined);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /低于安全下限 0.0035/);
  assert.match(warnings[1], /高于安全上限 1.5/);
});

test('parseModelActionJson reliably extracts JSON action blocks from markdown', () => {
  const responseMarkdown = `
# 诊断结论
当前 7 天胜率 30.8%，主要受到流动性假破损单拖累。

\`\`\`json
{
  "health_score": 78,
  "summary": "建议上调止损宽度并收紧微波段识别",
  "parameter_updates": {
    "min_sl_pct": 0.0048,
    "sl_atr_buffer": 0.85,
    "min_rrr": 1.80
  },
  "engine_toggles": {
    "enable_fib_engine": true,
    "enable_squeeze_engine": true,
    "enable_sweep_engine": false
  }
}
\`\`\`
请确认后应用。
`;

  const parsed = parseModelActionJson(responseMarkdown);
  assert.ok(parsed);
  assert.equal(parsed!.health_score, 78);
  assert.equal(parsed!.parameter_updates.min_sl_pct, 0.0048);
  assert.equal(parsed!.parameter_updates.sl_atr_buffer, 0.85);
  assert.equal(parsed!.engine_toggles.enable_sweep_engine, false);
});
