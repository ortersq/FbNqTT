import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';

export interface LogRotationOptions {
  maxBytes?: number;
  maxArchives?: number;
  compress?: boolean;
  now?: Date;
}

export interface LogRotationResult {
  rotatedFiles: string[];
  deletedArchives: string[];
  errors: string[];
}

export const DEFAULT_LOG_MAX_BYTES = 20 * 1024 * 1024; // 单文件超过 20 MB 自动分割
export const DEFAULT_LOG_MAX_ARCHIVES = 7; // 每个日志流保留最近 7 份归档

const ROTATED_ARCHIVE_SUFFIX_RE = /(\.|__)\d{4}-\d{2}-\d{2}(?:[_T-]\d{2}-\d{2}-\d{2})?(?:-\d+)?\.log(?:\.gz)?$/;

export function formatLogArchiveTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  );
}

export function isActiveLogFilename(filename: string): boolean {
  if (!filename.endsWith('.log')) return false;
  if (ROTATED_ARCHIVE_SUFFIX_RE.test(filename)) return false;
  return true;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildArchivePath(dir: string, stem: string, stamp: string, compress: boolean): string {
  const ext = compress ? '.log.gz' : '.log';
  let candidate = path.join(dir, `${stem}.${stamp}${ext}`);
  let seq = 1;
  while (fs.existsSync(candidate) || fs.existsSync(`${candidate}.tmp`)) {
    candidate = path.join(dir, `${stem}.${stamp}-${seq}${ext}`);
    seq += 1;
  }
  return candidate;
}

export function pruneOldLogArchives(
  dir: string,
  stem: string,
  maxArchives: number = DEFAULT_LOG_MAX_ARCHIVES
): string[] {
  if (maxArchives < 0 || !fs.existsSync(dir)) return [];

  const archivePattern = new RegExp(
    `^${escapeRegExp(stem)}(?:\\.|__)\\d{4}-\\d{2}-\\d{2}.*\\.log(?:\\.gz)?$`
  );

  const candidates = fs
    .readdirSync(dir)
    .filter((name) => archivePattern.test(name))
    .map((name) => {
      const fullPath = path.join(dir, name);
      try {
        const st = fs.statSync(fullPath);
        return { name, fullPath, mtimeMs: st.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((item): item is { name: string; fullPath: string; mtimeMs: number } => item !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  const deleted: string[] = [];
  for (const stale of candidates.slice(maxArchives)) {
    try {
      fs.unlinkSync(stale.fullPath);
      deleted.push(stale.fullPath);
    } catch {
      // ignore unlink error
    }
  }
  return deleted;
}

export async function rotateLogFileIfNeeded(
  filePath: string,
  options: LogRotationOptions = {}
): Promise<{ rotated: boolean; archivePath?: string; deletedArchives: string[] }> {
  const maxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : DEFAULT_LOG_MAX_BYTES;
  const maxArchives =
    typeof options.maxArchives === 'number' && options.maxArchives >= 0
      ? Math.floor(options.maxArchives)
      : DEFAULT_LOG_MAX_ARCHIVES;
  const compress = options.compress !== false;

  if (!fs.existsSync(filePath)) {
    return { rotated: false, deletedArchives: [] };
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < maxBytes) {
    return { rotated: false, deletedArchives: [] };
  }

  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath);
  const stem = baseName.endsWith('.log') ? baseName.slice(0, -4) : baseName;
  const stamp = formatLogArchiveTimestamp(options.now ?? new Date());
  const archivePath = buildArchivePath(dir, stem, stamp, compress);
  const tmpArchivePath = `${archivePath}.tmp`;

  try {
    const readEnd = Math.max(0, stat.size - 1);
    if (compress) {
      await pipeline(
        fs.createReadStream(filePath, { start: 0, end: readEnd }),
        zlib.createGzip({ level: 6 }),
        fs.createWriteStream(tmpArchivePath)
      );
    } else {
      await pipeline(
        fs.createReadStream(filePath, { start: 0, end: readEnd }),
        fs.createWriteStream(tmpArchivePath)
      );
    }
    fs.renameSync(tmpArchivePath, archivePath);
    // 原地截断文件而不是删除/重命名，确保 PM2 O_APPEND 日志句柄继续无缝写入新日志
    fs.truncateSync(filePath, 0);
  } catch (err) {
    try {
      if (fs.existsSync(tmpArchivePath)) fs.unlinkSync(tmpArchivePath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  const deletedArchives = pruneOldLogArchives(dir, stem, maxArchives);
  return { rotated: true, archivePath, deletedArchives };
}

export async function rotateLogsInDirectory(
  logsDir: string,
  options: LogRotationOptions = {}
): Promise<LogRotationResult> {
  const result: LogRotationResult = {
    rotatedFiles: [],
    deletedArchives: [],
    errors: [],
  };

  if (!fs.existsSync(logsDir)) {
    return result;
  }

  const entries = fs.readdirSync(logsDir);
  for (const name of entries) {
    if (!isActiveLogFilename(name)) continue;
    const fullPath = path.join(logsDir, name);
    try {
      const outcome = await rotateLogFileIfNeeded(fullPath, options);
      if (outcome.rotated) {
        result.rotatedFiles.push(outcome.archivePath || fullPath);
      }
      if (outcome.deletedArchives.length > 0) {
        result.deletedArchives.push(...outcome.deletedArchives);
      }
    } catch (err: any) {
      result.errors.push(`${name}: ${err?.message || String(err)}`);
    }
  }

  return result;
}

export function resolveLogRotationOptionsFromEnv(): {
  maxBytes: number;
  maxArchives: number;
} {
  const rawMaxMb = Number(process.env.LOG_MAX_SIZE_MB);
  const maxMb = Number.isFinite(rawMaxMb) && rawMaxMb > 0 ? rawMaxMb : 20;

  const rawMaxFiles = Number(process.env.LOG_MAX_FILES);
  const maxArchives = Number.isFinite(rawMaxFiles) && rawMaxFiles >= 1 ? Math.floor(rawMaxFiles) : 7;

  return {
    maxBytes: Math.round(maxMb * 1024 * 1024),
    maxArchives,
  };
}

export function startLogRotationScheduler(
  logsDir: string,
  intervalMs: number = 5 * 60 * 1000
): () => void {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const opts = resolveLogRotationOptionsFromEnv();
      const res = await rotateLogsInDirectory(logsDir, opts);
      if (res.rotatedFiles.length > 0) {
        console.log(
          `[LogRotate] 已自动分割并压缩 ${res.rotatedFiles.length} 个日志文件` +
            (res.deletedArchives.length > 0 ? `，清理过期归档 ${res.deletedArchives.length} 个` : '')
        );
      }
      if (res.errors.length > 0) {
        console.warn(`[LogRotate] 部分日志分割异常: ${res.errors.join('; ')}`);
      }
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref?.();

  return () => clearInterval(timer);
}
