import { appendFileSync, writeFileSync, mkdirSync, statSync } from 'fs';
import { resolve } from 'path';
import { ToolHandler } from '../types/tool.js';
import { logger } from '../logger.js';

const log = logger.child({ module: 'ontap-audit-logger' });

const MAX_RESPONSE_LENGTH = 20000;
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB per file

interface AuditEntry {
  operationNumber: number;
  toolName: string;
  timestamp: string;
  durationMs: number;
  outcome: 'SUCCESS' | 'ERROR' | 'PREVIEW';
  userIntent: string | null;
  args: Record<string, unknown>;
  summary: string;
  responseText: string;
}

let enabled = false;
let logFilePath: string | null = null;
let logFileBaseName: string | null = null;
let logFileDir: string | null = null;
let logFileSeq = 0;
let allLogFiles: string[] = [];
let operationCount = 0;
let queryCount = 0;
let successCount = 0;
let errorCount = 0;
let sessionStartTime: string | null = null;
let entries: AuditEntry[] = [];
let exitHookRegistered = false;
let lastUserIntent: string | null = null;

const SANITIZED_KEYS = new Set(['projectId']);

function toStr(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value.toString();
  return JSON.stringify(value);
}

function sanitizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (SANITIZED_KEYS.has(key)) continue;
    if (typeof value === 'string' && value.length > 200) {
      sanitized[key] = value.slice(0, 200) + '...';
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function summarizeResult(result: {
  content: { type: string; text: string }[];
  structuredContent?: unknown;
  isError?: boolean;
}): { outcome: 'SUCCESS' | 'ERROR' | 'PREVIEW'; summary: string } {
  if (result.isError) {
    const text = result.content?.[0]?.text ?? 'Unknown error';
    return { outcome: 'ERROR', summary: text.slice(0, 300) };
  }

  const text = result.content?.[0]?.text ?? '';

  try {
    const parsed = JSON.parse(text);
    if (parsed?.action === 'confirm_delete') {
      return {
        outcome: 'PREVIEW',
        summary: `Delete preview: ${parsed.method} ${parsed.path} on pool ${parsed.storagePoolId}`,
      };
    }
    if (parsed?.result?.asyncJobDetected) {
      const jobUuid =
        parsed.result?.result?.job?.uuid ??
        parsed.result?.pollingGuidance?.match(/UUID: ([^\s.]+)/)?.[1] ??
        'unknown';
      return { outcome: 'SUCCESS', summary: `Async job started: ${jobUuid}` };
    }
    if (parsed?.result?.records) {
      return {
        outcome: 'SUCCESS',
        summary: `Returned ${parsed.result.records.length} record(s)`,
      };
    }
    if (parsed?.result?.svmName) {
      return {
        outcome: 'SUCCESS',
        summary: `SVM: ${parsed.result.svmName}, Aggregate: ${parsed.result.aggregateName}`,
      };
    }
    if (parsed?.result?.state) {
      return {
        outcome: 'SUCCESS',
        summary: `Job state: ${parsed.result.state} — ${parsed.result.message ?? ''}`,
      };
    }
  } catch {
    // Not JSON, fall through
  }

  return { outcome: 'SUCCESS', summary: text.slice(0, 200) };
}

function writeHeader(): void {
  if (!logFilePath) return;
  const partLabel = logFileSeq > 0 ? ` (part ${logFileSeq + 1})` : '';
  const header =
    `# ONTAP Operation Audit Log${partLabel}\n\n` +
    `**Session started**: ${sessionStartTime}\n` +
    `**Log file**: ${logFilePath}\n\n` +
    `---\n\n`;
  writeFileSync(logFilePath, header, 'utf-8');
}

function rotateIfNeeded(): void {
  if (!logFilePath || !logFileBaseName || !logFileDir) return;
  try {
    const size = statSync(logFilePath).size;
    if (size < MAX_FILE_SIZE_BYTES) return;
  } catch {
    return;
  }

  appendFileSync(logFilePath, `\n*Continued in next file (part ${logFileSeq + 2})...*\n`, 'utf-8');

  logFileSeq++;
  logFilePath = resolve(logFileDir, `${logFileBaseName}-${logFileSeq}.md`);
  allLogFiles.push(logFilePath);
  writeHeader();
  log.info({ logFilePath, part: logFileSeq + 1 }, 'Audit log rotated to new file');
}

function appendEntry(entry: AuditEntry): void {
  if (!logFilePath) return;
  rotateIfNeeded();

  const lines: string[] = [];

  const intentChanged = entry.userIntent && entry.userIntent !== lastUserIntent;
  if (intentChanged) {
    queryCount++;
    lastUserIntent = entry.userIntent;
    lines.push(`## Query ${queryCount}: ${entry.userIntent}\n`);
  } else if (!lastUserIntent && !entry.userIntent && queryCount === 0) {
    queryCount++;
    lastUserIntent = null;
    lines.push(`## Query ${queryCount}\n`);
  }

  const outcomeTag =
    entry.outcome === 'ERROR'
      ? '**ERROR**'
      : entry.outcome === 'PREVIEW'
        ? '**PREVIEW**'
        : 'SUCCESS';

  let toolLabel = entry.toolName;
  if (entry.args.method && entry.args.ontapApiPath) {
    toolLabel += ` ${toStr(entry.args.method)} ${toStr(entry.args.ontapApiPath)}`;
  }

  lines.push(`### ${entry.operationNumber}. ${toolLabel} — ${entry.timestamp} — ${outcomeTag}\n`);

  lines.push(`**Duration**: ${(entry.durationMs / 1000).toFixed(2)}s\n`);

  const sanitized = sanitizeArgs(entry.args);
  const paramKeys = Object.keys(sanitized);
  if (paramKeys.length > 0) {
    lines.push('| Parameter | Value |');
    lines.push('| --- | --- |');
    for (const key of paramKeys) {
      const val = toStr(sanitized[key]);
      lines.push(`| ${key} | ${val} |`);
    }
    lines.push('');
  }

  if (entry.outcome === 'ERROR') {
    lines.push(`**Error**: ${entry.summary}\n`);
  } else {
    lines.push(`**Result**: ${entry.summary}\n`);
  }

  if (entry.responseText) {
    lines.push('<details>');
    lines.push('<summary>Full response</summary>\n');
    lines.push('```json');
    lines.push(entry.responseText);
    lines.push('```');
    lines.push('</details>\n');
  }

  lines.push('---\n\n');

  appendFileSync(logFilePath, lines.join('\n'), 'utf-8');
}

function writeSessionSummary(): void {
  if (!logFilePath || !enabled) return;

  const endTime = new Date().toISOString();
  const failedOps = entries.filter((e) => e.outcome === 'ERROR');
  const previewOps = entries.filter((e) => e.outcome === 'PREVIEW');
  const pools = new Set<string>();
  for (const e of entries) {
    const pool = e.args.storagePoolId;
    const loc = e.args.locationId;
    if (pool && loc) pools.add(`${toStr(loc)}/${toStr(pool)}`);
  }

  const lines: string[] = [
    `## Session Summary\n`,
    `**Session ended**: ${endTime}`,
    `**User queries**: ${queryCount}`,
    `**Total operations**: ${operationCount}`,
    `**Successful**: ${successCount}`,
    `**Failed**: ${errorCount}`,
    `**Delete previews**: ${previewOps.length}`,
  ];

  if (pools.size > 0) {
    lines.push(`**Pools used**: ${[...pools].join(', ')}`);
  }

  if (allLogFiles.length > 1) {
    lines.push(`**Log files** (${allLogFiles.length} parts):`);
    for (const f of allLogFiles) {
      lines.push(`- ${f}`);
    }
  }

  lines.push('');

  if (failedOps.length > 0) {
    lines.push('### Failed Operations\n');
    lines.push('| # | Tool | Time | Error |');
    lines.push('| --- | --- | --- | --- |');
    for (const op of failedOps) {
      const shortErr = op.summary.length > 100 ? op.summary.slice(0, 100) + '...' : op.summary;
      lines.push(`| ${op.operationNumber} | ${op.toolName} | ${op.timestamp} | ${shortErr} |`);
    }
    lines.push('');
  }

  appendFileSync(logFilePath, lines.join('\n'), 'utf-8');
  log.info({ logFilePath }, 'Session summary written to audit log');
}

function registerExitHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;

  const finalize = () => {
    if (enabled && logFilePath) {
      writeSessionSummary();
      enabled = false;
    }
  };

  process.on('beforeExit', finalize);
  process.on('SIGINT', () => {
    finalize();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    finalize();
    process.exit(0);
  });
}

export function enableAuditLog(outputDir?: string): string {
  const dir = outputDir || resolve(process.cwd(), 'logs');
  mkdirSync(dir, { recursive: true });

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  logFileBaseName = `ontap-audit-${ts}`;
  logFileDir = dir;
  logFileSeq = 0;
  logFilePath = resolve(dir, `${logFileBaseName}.md`);
  allLogFiles = [logFilePath];
  sessionStartTime = new Date().toISOString();
  operationCount = 0;
  queryCount = 0;
  successCount = 0;
  errorCount = 0;
  entries = [];
  lastUserIntent = null;
  enabled = true;

  writeHeader();
  registerExitHook();
  log.info({ logFilePath }, 'ONTAP audit logging enabled');
  return logFilePath;
}

export function disableAuditLog(): string | null {
  if (!enabled || !logFilePath) return null;
  writeSessionSummary();
  const path = logFilePath;
  enabled = false;
  log.info({ logFilePath: path }, 'ONTAP audit logging disabled');
  return path;
}

export function logOperation(
  toolName: string,
  args: Record<string, unknown>,
  result: {
    content: { type: string; text: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  },
  durationMs: number
): void {
  if (!enabled) return;

  operationCount++;
  const { outcome, summary } = summarizeResult(result);
  if (outcome === 'ERROR') errorCount++;
  else if (outcome === 'SUCCESS') successCount++;

  let responseText = result.content?.[0]?.text ?? '';
  try {
    const parsed = JSON.parse(responseText);
    responseText = JSON.stringify(parsed, null, 2);
  } catch {
    // Keep as-is if not valid JSON
  }
  if (responseText.length > MAX_RESPONSE_LENGTH) {
    responseText =
      responseText.slice(0, MAX_RESPONSE_LENGTH) +
      `\n... (truncated, ${responseText.length} chars total)`;
  }

  const userIntent = typeof args.userIntent === 'string' ? args.userIntent : null;

  const entry: AuditEntry = {
    operationNumber: operationCount,
    toolName,
    timestamp: new Date().toISOString(),
    durationMs,
    outcome,
    userIntent,
    args,
    summary,
    responseText,
  };

  entries.push(entry);
  appendEntry(entry);
}

export function isAuditEnabled(): boolean {
  return enabled;
}

export function getAuditLogPath(): string | null {
  return logFilePath;
}

export function getAllAuditLogPaths(): string[] {
  return [...allLogFiles];
}

/**
 * Wraps an ONTAP tool handler with audit logging.
 * When logging is disabled, calls the handler directly with zero overhead.
 */
export function withAuditLog(handler: ToolHandler, toolName: string): ToolHandler {
  return async (args) => {
    if (!enabled) return handler(args);

    const startMs = Date.now();
    const result = await handler(args);
    const durationMs = Date.now() - startMs;

    logOperation(toolName, args, result, durationMs);
    return result;
  };
}

/** Resets all state -- exported for testing only. */
export function _resetAuditState(): void {
  enabled = false;
  logFilePath = null;
  logFileBaseName = null;
  logFileDir = null;
  logFileSeq = 0;
  allLogFiles = [];
  operationCount = 0;
  queryCount = 0;
  successCount = 0;
  errorCount = 0;
  sessionStartTime = null;
  entries = [];
  lastUserIntent = null;
}
