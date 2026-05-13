import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync, existsSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  enableAuditLog,
  disableAuditLog,
  logOperation,
  isAuditEnabled,
  getAuditLogPath,
  withAuditLog,
  _resetAuditState,
} from './ontap-audit-logger.js';

vi.mock('../logger.js', () => ({
  logger: { child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}));

const testDir = join(tmpdir(), `gcnv-audit-test-${Date.now()}`);

function readLog(): string {
  const path = getAuditLogPath();
  return path ? readFileSync(path, 'utf-8') : '';
}

describe('ontap-audit-logger', () => {
  beforeEach(() => {
    _resetAuditState();
  });

  afterEach(() => {
    _resetAuditState();
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe('enableAuditLog', () => {
    it('creates a log file with markdown header', () => {
      const path = enableAuditLog(testDir);
      expect(existsSync(path)).toBe(true);
      const content = readFileSync(path, 'utf-8');
      expect(content).toContain('# ONTAP Operation Audit Log');
      expect(content).toContain('Session started');
    });

    it('sets enabled state', () => {
      expect(isAuditEnabled()).toBe(false);
      enableAuditLog(testDir);
      expect(isAuditEnabled()).toBe(true);
    });

    it('returns the log file path', () => {
      const path = enableAuditLog(testDir);
      expect(path).toContain('ontap-audit-');
      expect(path).toContain('.md');
      expect(getAuditLogPath()).toBe(path);
    });
  });

  describe('disableAuditLog', () => {
    it('writes session summary and disables', () => {
      enableAuditLog(testDir);
      const path = disableAuditLog();
      expect(path).not.toBeNull();
      expect(isAuditEnabled()).toBe(false);
      const content = readFileSync(path!, 'utf-8');
      expect(content).toContain('Session Summary');
      expect(content).toContain('Total operations');
    });

    it('returns null when not enabled', () => {
      expect(disableAuditLog()).toBeNull();
    });
  });

  describe('logOperation', () => {
    it('appends a SUCCESS entry to the log file', () => {
      enableAuditLog(testDir);
      logOperation(
        'ontap_svm_list',
        { locationId: 'us-east1', storagePoolId: 'pool1' },
        {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ result: { svmName: 'svm1', aggregateName: 'aggr1' } }),
            },
          ],
        },
        150
      );

      const content = readLog();
      expect(content).toContain('ontap_svm_list');
      expect(content).toContain('SUCCESS');
      expect(content).toContain('svm1');
      expect(content).toContain('us-east1');
    });

    it('appends an ERROR entry to the log file', () => {
      enableAuditLog(testDir);
      logOperation(
        'ontap_execute',
        {
          method: 'POST',
          ontapApiPath: '/api/storage/volumes',
          locationId: 'us-east1',
          storagePoolId: 'pool1',
        },
        {
          isError: true,
          content: [{ type: 'text', text: 'ONTAP proxy returned 400: Bad request' }],
        },
        200
      );

      const content = readLog();
      expect(content).toContain('**ERROR**');
      expect(content).toContain('POST');
      expect(content).toContain('/api/storage/volumes');
    });

    it('appends a PREVIEW entry for delete previews', () => {
      enableAuditLog(testDir);
      logOperation(
        'ontap_execute',
        { method: 'DELETE', ontapApiPath: '/api/cluster/peers/uuid1', storagePoolId: 'pool1' },
        {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                action: 'confirm_delete',
                method: 'DELETE',
                path: '/api/cluster/peers/uuid1',
                storagePoolId: 'pool1',
              }),
            },
          ],
        },
        50
      );

      const content = readLog();
      expect(content).toContain('**PREVIEW**');
      expect(content).toContain('Delete preview');
    });

    it('sanitizes projectId from logged args', () => {
      enableAuditLog(testDir);
      logOperation(
        'ontap_svm_list',
        { projectId: 'secret-project-123', locationId: 'us-east1', storagePoolId: 'pool1' },
        { content: [{ type: 'text', text: '{}' }] },
        100
      );

      const content = readLog();
      expect(content).not.toContain('secret-project-123');
      expect(content).toContain('us-east1');
    });

    it('displays userIntent as a query group heading', () => {
      enableAuditLog(testDir);
      logOperation(
        'ontap_volume_list',
        {
          locationId: 'us-east4',
          storagePoolId: 'pool1',
          userIntent: 'User asked to list all volumes in the east4 pool',
        },
        { content: [{ type: 'text', text: '{}' }] },
        100
      );

      const content = readLog();
      expect(content).toContain('## Query 1: User asked to list all volumes in the east4 pool');
      // userIntent now also appears in the per-operation parameter table for full traceability
      expect(content).toContain('| userIntent |');
    });

    it('groups operations with the same userIntent under one query heading', () => {
      enableAuditLog(testDir);
      const baseResult = { content: [{ type: 'text' as const, text: '{}' }] };
      const intent = 'Show cluster peering status';

      logOperation(
        'ontap_discover',
        { resource: 'cluster_peer', userIntent: intent },
        baseResult,
        50
      );
      logOperation(
        'ontap_execute',
        { method: 'GET', ontapApiPath: '/api/cluster/peers', userIntent: intent },
        baseResult,
        200
      );

      const content = readLog();
      const queryHeadings = content.match(/## Query \d+/g) ?? [];
      expect(queryHeadings).toHaveLength(1);
      expect(content).toContain('## Query 1: Show cluster peering status');
      expect(content).toContain('### 1. ontap_discover');
      expect(content).toContain('### 2. ontap_execute');
    });

    it('starts a new query group when userIntent changes', () => {
      enableAuditLog(testDir);
      const baseResult = { content: [{ type: 'text' as const, text: '{}' }] };

      logOperation(
        'ontap_discover',
        { resource: 'volume', userIntent: 'List volumes' },
        baseResult,
        50
      );
      logOperation(
        'ontap_execute',
        { method: 'GET', ontapApiPath: '/api/storage/volumes', userIntent: 'List volumes' },
        baseResult,
        200
      );
      logOperation(
        'ontap_discover',
        { resource: 'cluster_peer', userIntent: 'Check cluster peers' },
        baseResult,
        50
      );

      const content = readLog();
      const queryHeadings = content.match(/## Query \d+/g) ?? [];
      expect(queryHeadings).toHaveLength(2);
      expect(content).toContain('## Query 1: List volumes');
      expect(content).toContain('## Query 2: Check cluster peers');
    });

    it('omits userIntent from query heading when not provided', () => {
      enableAuditLog(testDir);
      logOperation(
        'ontap_volume_list',
        { locationId: 'us-east4', storagePoolId: 'pool1' },
        { content: [{ type: 'text', text: '{}' }] },
        100
      );

      const content = readLog();
      expect(content).toContain('## Query 1\n');
      expect(content).not.toContain('## Query 1:');
    });

    it('does nothing when logging is disabled', () => {
      logOperation(
        'ontap_svm_list',
        { locationId: 'us-east1' },
        { content: [{ type: 'text', text: '{}' }] },
        100
      );
      expect(getAuditLogPath()).toBeNull();
    });

    it('increments operation numbers sequentially', () => {
      enableAuditLog(testDir);
      const baseResult = { content: [{ type: 'text' as const, text: '{}' }] };

      logOperation('ontap_svm_list', {}, baseResult, 100);
      logOperation('ontap_volume_list', {}, baseResult, 100);
      logOperation('ontap_job_get', {}, baseResult, 100);

      const content = readLog();
      expect(content).toContain('### 1. ontap_svm_list');
      expect(content).toContain('### 2. ontap_volume_list');
      expect(content).toContain('### 3. ontap_job_get');
    });
  });

  describe('session summary', () => {
    it('includes failed operations table when there are errors', () => {
      enableAuditLog(testDir);

      logOperation(
        'ontap_svm_list',
        { storagePoolId: 'pool1', locationId: 'us-east1' },
        { content: [{ type: 'text', text: '{}' }] },
        100
      );
      logOperation(
        'ontap_execute',
        {
          method: 'POST',
          ontapApiPath: '/api/storage/volumes',
          storagePoolId: 'pool1',
          locationId: 'us-east1',
        },
        { isError: true, content: [{ type: 'text', text: 'Volume creation failed' }] },
        500
      );
      logOperation(
        'ontap_volume_list',
        { storagePoolId: 'pool1', locationId: 'us-east1' },
        { content: [{ type: 'text', text: '{}' }] },
        100
      );

      disableAuditLog();
      const content = readLog();

      expect(content).toContain('User queries**: 1');
      expect(content).toContain('Total operations**: 3');
      expect(content).toContain('Successful**: 2');
      expect(content).toContain('Failed**: 1');
      expect(content).toContain('Failed Operations');
      expect(content).toContain('ontap_execute');
      expect(content).toContain('Pools used**: us-east1/pool1');
    });
  });

  describe('withAuditLog', () => {
    it('calls handler directly when logging is disabled', async () => {
      const handler = vi.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'ok' }],
      });

      const wrapped = withAuditLog(handler, 'test_tool');
      await wrapped({ foo: 'bar' });

      expect(handler).toHaveBeenCalledWith({ foo: 'bar' });
    });

    it('logs operation when logging is enabled', async () => {
      enableAuditLog(testDir);

      const handler = vi.fn().mockResolvedValue({
        content: [
          { type: 'text', text: JSON.stringify({ result: { records: [{ name: 'v1' }] } }) },
        ],
      });

      const wrapped = withAuditLog(handler, 'ontap_volume_list');
      const result = await wrapped({ locationId: 'us-east1', storagePoolId: 'pool1' });

      expect(handler).toHaveBeenCalled();
      expect(result.content[0].text).toContain('records');

      const content = readLog();
      expect(content).toContain('ontap_volume_list');
      expect(content).toContain('1 record(s)');
    });

    it('logs errors from handler', async () => {
      enableAuditLog(testDir);

      const handler = vi.fn().mockResolvedValue({
        isError: true,
        content: [{ type: 'text', text: 'Something went wrong' }],
      });

      const wrapped = withAuditLog(handler, 'ontap_execute');
      await wrapped({ method: 'POST', ontapApiPath: '/api/storage/volumes' });

      const content = readLog();
      expect(content).toContain('**ERROR**');
      expect(content).toContain('Something went wrong');
    });
  });
});
