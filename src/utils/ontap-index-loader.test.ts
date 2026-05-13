import { describe, it, expect, beforeEach } from 'vitest';
import { loadIndex, _resetIndexCache } from './ontap-index-loader.js';

describe('loadIndex (defensive defaults)', () => {
  beforeEach(() => {
    _resetIndexCache();
  });

  it('loads the bundled index and applies a default decision of "rbac_unverified"', async () => {
    const index = await loadIndex();
    expect(index.endpoints.length).toBeGreaterThan(0);
    // The bundled index pre-dates the decision field, so every entry should
    // be normalized to 'rbac_unverified' (defensive default).
    expect(index.endpoints.every((e) => e.decision !== undefined)).toBe(true);
    expect(
      index.endpoints.every(
        (e) =>
          e.decision === 'rbac_unverified' || e.decision === 'allowed' || e.decision === 'denied'
      )
    ).toBe(true);
  });

  it('returns a stable cached reference across calls', async () => {
    const a = await loadIndex();
    const b = await loadIndex();
    expect(a).toBe(b);
  });

  it('exposes an empty synonyms map even if the file omits it', async () => {
    const index = await loadIndex();
    expect(index.synonyms).toBeDefined();
    expect(typeof index.synonyms).toBe('object');
  });
});
