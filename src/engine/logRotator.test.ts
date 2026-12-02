import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  isActiveLogFilename,
  rotateLogFileIfNeeded,
  rotateLogsInDirectory,
} from './logRotator';

function createTempLogsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xau-log-rotator-'));
}

test('isActiveLogFilename matches active .log files and skips rotated archives', () => {
  assert.equal(isActiveLogFilename('bot-out.log'), true);
  assert.equal(isActiveLogFilename('web-error.log'), true);
  assert.equal(isActiveLogFilename('bot-out.2026-12-01_23-00-00.log.gz'), false);
  assert.equal(isActiveLogFilename('bot-out.2026-12-01_23-00-00.log'), false);
  assert.equal(isActiveLogFilename('bot-out__2026-12-01_23-00-00.log'), false);
  assert.equal(isActiveLogFilename('notes.txt'), false);
});

test('rotateLogFileIfNeeded compresses oversized log and truncates active file in place', async () => {
  const dir = createTempLogsDir();
  try {
    const logPath = path.join(dir, 'bot-out.log');
    const payload = '2026-12-01 23:00:00 [WS 心跳] XAUUSDT:$3620.00\n'.repeat(120);
    fs.writeFileSync(logPath, payload, 'utf-8');
    const originalInode = fs.statSync(logPath).ino;

    const smallOutcome = await rotateLogFileIfNeeded(logPath, {
      maxBytes: Buffer.byteLength(payload, 'utf-8') + 100,
    });
    assert.equal(smallOutcome.rotated, false);

    const rotatedOutcome = await rotateLogFileIfNeeded(logPath, {
      maxBytes: 1024,
      maxArchives: 3,
      compress: true,
      now: new Date(2026, 11, 1, 23, 15, 30),
    });

    assert.equal(rotatedOutcome.rotated, true);
    assert.ok(rotatedOutcome.archivePath);
    assert.equal(fs.existsSync(rotatedOutcome.archivePath!), true);
    assert.equal(rotatedOutcome.archivePath!.endsWith('.log.gz'), true);

    const truncatedStat = fs.statSync(logPath);
    assert.equal(truncatedStat.size, 0);
    assert.equal(truncatedStat.ino, originalInode);

    const restored = zlib.gunzipSync(fs.readFileSync(rotatedOutcome.archivePath!)).toString('utf-8');
    assert.equal(restored, payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rotateLogsInDirectory enforces archive retention limit and skips already-rotated logs', async () => {
  const dir = createTempLogsDir();
  try {
    const botOut = path.join(dir, 'bot-out.log');
    const webOut = path.join(dir, 'web-out.log');

    const oldA = path.join(dir, 'bot-out.2026-11-28_00-00-00.log.gz');
    const oldB = path.join(dir, 'bot-out.2026-11-29_00-00-00.log.gz');
    const oldC = path.join(dir, 'bot-out.2026-11-30_00-00-00.log.gz');
    fs.writeFileSync(oldA, 'oldA');
    fs.writeFileSync(oldB, 'oldB');
    fs.writeFileSync(oldC, 'oldC');
    fs.utimesSync(oldA, new Date(2026, 10, 28), new Date(2026, 10, 28));
    fs.utimesSync(oldB, new Date(2026, 10, 29), new Date(2026, 10, 29));
    fs.utimesSync(oldC, new Date(2026, 10, 30), new Date(2026, 10, 30));

    fs.writeFileSync(botOut, 'A'.repeat(2048), 'utf-8');
    fs.writeFileSync(webOut, 'small', 'utf-8');

    const result = await rotateLogsInDirectory(dir, {
      maxBytes: 1024,
      maxArchives: 2,
      compress: true,
      now: new Date(2026, 11, 1, 12, 0, 0),
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.rotatedFiles.length, 1);
    assert.equal(result.deletedArchives.length, 2);
    assert.equal(fs.existsSync(oldA), false);
    assert.equal(fs.existsSync(oldB), false);
    assert.equal(fs.existsSync(oldC), true);
    assert.equal(fs.statSync(botOut).size, 0);
    assert.equal(fs.statSync(webOut).size, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
