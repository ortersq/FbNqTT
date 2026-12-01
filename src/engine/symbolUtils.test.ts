import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MONITORED_SYMBOLS,
  MAX_MONITORED_SYMBOLS,
  formatSymbolPrice,
  getAssetUnit,
  getPriceDecimals,
  isValidUsdtSymbol,
  normalizeSymbol,
  normalizeSymbolList,
  roundSymbolPrice,
} from './symbolUtils';

test('normalizeSymbol and isValidUsdtSymbol handle presets, short bases, and reject invalid inputs', () => {
  assert.equal(normalizeSymbol('btc'), 'BTCUSDT');
  assert.equal(normalizeSymbol(' ethusdt '), 'ETHUSDT');
  assert.equal(normalizeSymbol('SOL-USDT'), 'SOLUSDT');
  assert.equal(normalizeSymbol('../etc/passwd'), null);
  assert.equal(normalizeSymbol('A'), null);
  assert.equal(isValidUsdtSymbol('BTCUSDT'), true);
  assert.equal(isValidUsdtSymbol('XAUUSDT'), true);
  assert.equal(isValidUsdtSymbol('btc'), false);
});

test('normalizeSymbolList deduplicates, caps at MAX_MONITORED_SYMBOLS, and falls back to defaults', () => {
  assert.deepEqual(normalizeSymbolList(null), [...DEFAULT_MONITORED_SYMBOLS]);
  assert.deepEqual(normalizeSymbolList([]), [...DEFAULT_MONITORED_SYMBOLS]);
  assert.deepEqual(
    normalizeSymbolList(['btc', 'BTCUSDT', 'ethusdt', 'invalid!']),
    ['BTCUSDT', 'ETHUSDT']
  );

  const many = ['A1USDT', 'B2USDT', 'C3USDT', 'D4USDT', 'E5USDT', 'F6USDT', 'G7USDT', 'H8USDT', 'I9USDT'];
  const normalized = normalizeSymbolList(many);
  assert.equal(normalized.length, MAX_MONITORED_SYMBOLS);
});

test('price precision & formatting scale cleanly from BTC ($96k) down to DOGE ($0.38)', () => {
  assert.equal(getAssetUnit('BTCUSDT'), 'BTC');
  assert.equal(getAssetUnit('XAUUSDT'), 'XAU');
  assert.equal(getPriceDecimals(96420.5), 2);
  assert.equal(getPriceDecimals(18.25), 3);
  assert.equal(getPriceDecimals(2.345), 4);
  assert.equal(getPriceDecimals(0.38451), 5);

  assert.equal(roundSymbolPrice(0.384567, 0.3845), 0.38457);
  assert.equal(roundSymbolPrice(96420.129, 96420), 96420.13);
  assert.equal(formatSymbolPrice(96420.1), '$96420.10');
  assert.equal(formatSymbolPrice(0.38451), '$0.38451');
  assert.equal(formatSymbolPrice(0), '--');
});
