import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createStoragePoolTool, updateStoragePoolTool } from './storage-pool-tools.js';

describe('storage-pool-tools', () => {
  it('createStoragePoolTool accepts FLEX service level (case-insensitive)', () => {
    const schema = z.object(createStoragePoolTool.inputSchema);

    expect(() =>
      schema.parse({
        projectId: 'p1',
        location: 'us-central1',
        storagePoolId: 'sp1',
        capacityGib: 100,
        serviceLevel: 'FLEX',
        mode: 'DEFAULT',
      })
    ).not.toThrow();

    expect(() =>
      schema.parse({
        projectId: 'p1',
        location: 'us-central1',
        storagePoolId: 'sp1',
        capacityGib: 100,
        serviceLevel: 'flex',
        mode: 'ONTAP',
      })
    ).not.toThrow();
  });

  it('createStoragePoolTool accepts totalThroughputMibps for FLEX pools (validation is enforced in handler)', () => {
    const schema = z.object(createStoragePoolTool.inputSchema);

    expect(() =>
      schema.parse({
        projectId: 'p1',
        location: 'us-central1',
        storagePoolId: 'sp1',
        capacityGib: 100,
        serviceLevel: 'FLEX',
        totalThroughputMibps: 512,
        mode: 'DEFAULT',
      })
    ).not.toThrow();
  });

  it('createStoragePoolTool accepts storagePoolType values (validation is enforced in handler)', () => {
    const schema = z.object(createStoragePoolTool.inputSchema);

    expect(() =>
      schema.parse({
        projectId: 'p1',
        location: 'us-central1',
        storagePoolId: 'sp1',
        capacityGib: 100,
        serviceLevel: 'FLEX',
        storagePoolType: 'UNIFIED_LARGE_CAPACITY',
        mode: 'ONTAP',
      })
    ).not.toThrow();

    expect(() =>
      schema.parse({
        projectId: 'p1',
        location: 'us-central1',
        storagePoolId: 'sp1',
        capacityGib: 100,
        serviceLevel: 'standard',
        storagePoolType: 'FILE',
        mode: 'DEFAULT',
      })
    ).not.toThrow();
  });

  it('updateStoragePoolTool accepts totalThroughputMibps input', () => {
    const schema = z.object(updateStoragePoolTool.inputSchema);

    expect(() =>
      schema.parse({
        projectId: 'p1',
        location: 'us-central1',
        storagePoolId: 'sp1',
        totalThroughputMibps: 512,
      })
    ).not.toThrow();
  });
});
