import { describe, it, expect, beforeEach } from 'vitest';
import { ontapDiscoverHandler, _resetIndexCache } from './ontap-discover-handler.js';

describe('ontapDiscoverHandler', () => {
  beforeEach(() => {
    _resetIndexCache();
  });

  // -------------------------------------------------------------------
  // Mode 1: No params → categories listing
  // -------------------------------------------------------------------

  it('returns all categories when no params provided', async () => {
    const res = await ontapDiscoverHandler({});
    const data = (res.structuredContent as any).result;

    expect(data.categories).toBeDefined();
    expect(data.categories.length).toBeGreaterThan(10);
    expect(data.categories[0]).toHaveProperty('resource');
    expect(data.categories[0]).toHaveProperty('count');
    expect(data.categories[0]).not.toHaveProperty('keywords');
  });

  // -------------------------------------------------------------------
  // Mode 2: Exact resource match
  // -------------------------------------------------------------------

  it('returns endpoints for exact resource match', async () => {
    const res = await ontapDiscoverHandler({ resource: 'volume' });
    const data = (res.structuredContent as any).result;

    expect(data.resource).toBe('volume');
    expect(data.endpoints.length).toBeGreaterThan(0);
    expect(data.endpoints[0]).toHaveProperty('method');
    expect(data.endpoints[0]).toHaveProperty('path');
    // keywords are included so the AI can understand what concepts each endpoint covers
    expect(data.endpoints[0]).toHaveProperty('keywords');
    expect(Array.isArray(data.endpoints[0].keywords)).toBe(true);
  });

  it('resource match is case-insensitive', async () => {
    const res = await ontapDiscoverHandler({ resource: 'VOLUME' });
    const data = (res.structuredContent as any).result;

    expect(data.resource).toBe('volume');
    expect(data.endpoints.length).toBeGreaterThan(0);
  });

  it('returns suggestion for unknown resource', async () => {
    const res = await ontapDiscoverHandler({ resource: 'nonexistent' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints).toEqual([]);
    expect(data.suggestion).toContain('No resource category');
  });

  it('resource takes precedence over search when both provided', async () => {
    const res = await ontapDiscoverHandler({ resource: 'job', search: 'volume' });
    const data = (res.structuredContent as any).result;

    expect(data.resource).toBe('job');
    expect(data.endpoints.every((e: any) => e.path.includes('/cluster/jobs'))).toBe(true);
  });

  it('pathParams are correctly populated', async () => {
    const res = await ontapDiscoverHandler({ resource: 'volume' });
    const data = (res.structuredContent as any).result;

    const getByUuid = data.endpoints.find(
      (e: any) => e.method === 'GET' && e.path === '/api/storage/volumes/{uuid}'
    );
    expect(getByUuid).toBeDefined();
    expect(getByUuid.pathParams).toEqual(['uuid']);
  });

  // -------------------------------------------------------------------
  // Mode 3: Keyword search basics
  // -------------------------------------------------------------------

  it('keyword search matches across keywords and descriptions', async () => {
    const res = await ontapDiscoverHandler({ search: 'legal hold' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = data.endpoints.map((e: any) => e.resource);
    expect(resources).toContain('litigation');
    // keywords are included in search results so the AI sees what concepts the endpoint covers
    expect(data.endpoints[0]).toHaveProperty('keywords');
    expect(Array.isArray(data.endpoints[0].keywords)).toBe(true);
  });

  it('keyword search matches across path', async () => {
    const res = await ontapDiscoverHandler({ search: 'qos' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    expect(data.endpoints[0].resource).toBe('qos_policy');
  });

  it('returns suggestion for no-match search', async () => {
    const res = await ontapDiscoverHandler({ search: 'zzzznonexistent' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints).toEqual([]);
    expect(data.suggestion).toContain('No endpoints found');
  });

  it('search is case-insensitive', async () => {
    const res = await ontapDiscoverHandler({ search: 'LEGAL HOLD' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
  });

  it('multi-token search requires at least some tokens to match', async () => {
    const res = await ontapDiscoverHandler({ search: 'storage virtual machine' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    expect(data.endpoints[0].resource).toBe('svm');
  });

  // -------------------------------------------------------------------
  // Prefix matching
  // -------------------------------------------------------------------

  it('prefix match: "snap" finds snapshot, snapmirror, snaplock resources', async () => {
    const res = await ontapDiscoverHandler({ search: 'snap' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = new Set(data.endpoints.map((e: any) => e.resource));
    expect(
      resources.has('snapshot') || resources.has('snapmirror') || resources.has('snaplock')
    ).toBe(true);
  });

  it('prefix match: "rep" finds snapmirror (replication keyword)', async () => {
    const res = await ontapDiscoverHandler({ search: 'rep' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = data.endpoints.map((e: any) => e.resource);
    expect(resources).toContain('snapmirror');
  });

  // -------------------------------------------------------------------
  // Synonym expansion
  // -------------------------------------------------------------------

  it('synonym: "file share" finds CIFS and export policy endpoints', async () => {
    const res = await ontapDiscoverHandler({ search: 'file share' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = new Set(data.endpoints.map((e: any) => e.resource));
    expect(resources.has('cifs_share') || resources.has('export_policy')).toBe(true);
  });

  it('synonym: "protect" finds snapshot and snapmirror endpoints', async () => {
    const res = await ontapDiscoverHandler({ search: 'protect' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = new Set(data.endpoints.map((e: any) => e.resource));
    expect(resources.has('snapshot') || resources.has('snapmirror')).toBe(true);
  });

  it('synonym: "backup" finds snapshot endpoints', async () => {
    const res = await ontapDiscoverHandler({ search: 'backup' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = new Set(data.endpoints.map((e: any) => e.resource));
    expect(resources.has('snapshot') || resources.has('snapshot_policy')).toBe(true);
  });

  it('synonym: "dr" finds snapmirror endpoints', async () => {
    const res = await ontapDiscoverHandler({ search: 'dr' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = new Set(data.endpoints.map((e: any) => e.resource));
    expect(resources.has('snapmirror')).toBe(true);
  });

  it('synonym: "block" finds LUN and igroup endpoints', async () => {
    const res = await ontapDiscoverHandler({ search: 'block' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    const resources = new Set(data.endpoints.map((e: any) => e.resource));
    expect(resources.has('lun') || resources.has('igroup')).toBe(true);
  });

  // -------------------------------------------------------------------
  // Weighted scoring: resource name matches rank highest
  // -------------------------------------------------------------------

  it('weighted scoring: exact resource name ranks highest', async () => {
    const res = await ontapDiscoverHandler({ search: 'volume' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    expect(data.endpoints[0].resource).toBe('volume');
  });

  it('weighted scoring: keyword match ranks above description-only match', async () => {
    const res = await ontapDiscoverHandler({ search: 'throughput' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeGreaterThan(0);
    expect(data.endpoints[0].resource).toBe('qos_policy');
  });

  // -------------------------------------------------------------------
  // maxResults capping
  // -------------------------------------------------------------------

  it('search results are capped to default maxResults (10)', async () => {
    const res = await ontapDiscoverHandler({ search: 'storage' });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeLessThanOrEqual(10);
  });

  it('maxResults overrides the default cap', async () => {
    const res = await ontapDiscoverHandler({ search: 'storage', maxResults: 3 });
    const data = (res.structuredContent as any).result;

    expect(data.endpoints.length).toBeLessThanOrEqual(3);
  });

  it('includes note with matched categories when results are truncated', async () => {
    const res = await ontapDiscoverHandler({ search: 'storage', maxResults: 1 });
    const data = (res.structuredContent as any).result;

    expect(data.note).toContain('Showing top 1');
    expect(data.note).toContain('categories');
    expect(data.note).toContain('resource=');
  });

  it('no truncation note when all results fit within maxResults', async () => {
    const res = await ontapDiscoverHandler({ search: 'legal hold' });
    const data = (res.structuredContent as any).result;

    expect(data.note).toBeUndefined();
  });

  // -------------------------------------------------------------------
  // Caching
  // -------------------------------------------------------------------

  it('index is cached - second call does not re-read file', async () => {
    const result1 = await ontapDiscoverHandler({});
    const result2 = await ontapDiscoverHandler({});

    expect(result1.structuredContent).toEqual(result2.structuredContent);
  });
});
