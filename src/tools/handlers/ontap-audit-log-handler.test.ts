import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ontapAuditLogHandler } from './ontap-audit-log-handler.js';
import { _resetAuditState } from '../../utils/ontap-audit-logger.js';

vi.mock('../../logger.js', () => ({
  logger: { child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}));

const testDir = join(tmpdir(), `gcnv-audit-handler-test-${Date.now()}`);

describe('ontapAuditLogHandler', () => {
  beforeEach(() => {
    _resetAuditState();
  });

  afterEach(() => {
    _resetAuditState();
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  it('enable creates log file and returns path', async () => {
    const result = await ontapAuditLogHandler({ action: 'enable', outputDir: testDir });
    const data = JSON.parse(result.content[0].text);

    expect(data.enabled).toBe(true);
    expect(data.logFilePath).toContain('ontap-audit-');
    expect(existsSync(data.logFilePath)).toBe(true);
  });

  it('enable when already enabled returns existing path', async () => {
    await ontapAuditLogHandler({ action: 'enable', outputDir: testDir });
    const result = await ontapAuditLogHandler({ action: 'enable', outputDir: testDir });
    const data = JSON.parse(result.content[0].text);

    expect(data.enabled).toBe(true);
    expect(data.message).toContain('already enabled');
  });

  it('disable after enable returns log path', async () => {
    await ontapAuditLogHandler({ action: 'enable', outputDir: testDir });
    const result = await ontapAuditLogHandler({ action: 'disable' });
    const data = JSON.parse(result.content[0].text);

    expect(data.enabled).toBe(false);
    expect(data.logFilePath).toContain('ontap-audit-');
    expect(data.message).toContain('summary written');
  });

  it('disable when not enabled returns null path', async () => {
    const result = await ontapAuditLogHandler({ action: 'disable' });
    const data = JSON.parse(result.content[0].text);

    expect(data.enabled).toBe(false);
    expect(data.logFilePath).toBeNull();
    expect(data.message).toContain('not active');
  });

  it('status returns enabled=false initially', async () => {
    const result = await ontapAuditLogHandler({ action: 'status' });
    const data = JSON.parse(result.content[0].text);

    expect(data.enabled).toBe(false);
    expect(data.logFilePath).toBeNull();
  });

  it('status returns enabled=true after enable', async () => {
    await ontapAuditLogHandler({ action: 'enable', outputDir: testDir });
    const result = await ontapAuditLogHandler({ action: 'status' });
    const data = JSON.parse(result.content[0].text);

    expect(data.enabled).toBe(true);
    expect(data.logFilePath).toContain('ontap-audit-');
  });

  it('invalid action returns error', async () => {
    const result = await ontapAuditLogHandler({ action: 'invalid' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Invalid action');
  });
});
