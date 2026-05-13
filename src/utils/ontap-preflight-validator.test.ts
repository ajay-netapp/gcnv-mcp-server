import { describe, it, expect } from 'vitest';
import { preflightValidate } from './ontap-preflight-validator.js';
import { ApiIndex } from './ontap-index-loader.js';

const testIndex: ApiIndex = {
  version: '1.0',
  synonyms: {},
  categories: [
    { resource: 'volume', keywords: ['vol'], count: 4 },
    { resource: 'qos_policy', keywords: ['qos'], count: 3 },
  ],
  endpoints: [
    {
      resource: 'volume',
      keywords: ['vol'],
      method: 'GET',
      path: '/api/storage/volumes',
      pathParams: [],
      description: 'List volumes',
      hint: null,
      body: null,
      decision: 'rbac_unverified',
    },
    {
      resource: 'volume',
      keywords: ['vol'],
      method: 'GET',
      path: '/api/storage/volumes/{uuid}',
      pathParams: ['uuid'],
      description: 'Get volume by UUID',
      hint: null,
      body: null,
      decision: 'rbac_unverified',
    },
    {
      resource: 'volume',
      keywords: ['vol'],
      method: 'POST',
      path: '/api/storage/volumes',
      pathParams: [],
      description: 'Create volume',
      hint: null,
      body: { name: 'vol1', svm: { name: 'vs0' }, size: '2GB' },
      decision: 'rbac_unverified',
    },
    {
      resource: 'volume',
      keywords: ['vol'],
      method: 'DELETE',
      path: '/api/storage/volumes/{uuid}',
      pathParams: ['uuid'],
      description: 'Delete volume',
      hint: null,
      body: null,
      decision: 'rbac_unverified',
    },
    {
      resource: 'qos_policy',
      keywords: ['qos'],
      method: 'GET',
      path: '/api/storage/qos/policies',
      pathParams: [],
      description: 'List QoS policies',
      hint: null,
      body: null,
      decision: 'rbac_unverified',
    },
    {
      resource: 'qos_policy',
      keywords: ['qos'],
      method: 'POST',
      path: '/api/storage/qos/policies',
      pathParams: [],
      description: 'Create QoS policy',
      hint: null,
      body: { name: 'my-policy', svm: { name: 'vs0' }, fixed: { max_throughput_iops: '1000' } },
      decision: 'rbac_unverified',
    },
    {
      resource: 'qos_policy',
      keywords: ['qos'],
      method: 'PATCH',
      path: '/api/storage/qos/policies/{uuid}',
      pathParams: ['uuid'],
      description: 'Update QoS policy',
      hint: null,
      body: {},
      decision: 'rbac_unverified',
    },
  ],
};

describe('preflightValidate', () => {
  describe('unknown endpoints', () => {
    it('passes validation for unrecognized paths (does not block)', () => {
      const result = preflightValidate('GET', '/api/some/unknown/path', undefined, testIndex);
      expect(result.valid).toBe(true);
    });
  });

  describe('method check', () => {
    it('rejects invalid method for a known path', () => {
      const result = preflightValidate('DELETE', '/api/storage/volumes', undefined, testIndex);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('Method DELETE is not valid');
      expect(result.suggestion).toContain('GET, POST');
    });

    it('accepts valid method for a known path', () => {
      const result = preflightValidate('GET', '/api/storage/volumes', undefined, testIndex);
      expect(result.valid).toBe(true);
    });

    it('accepts method when path has concrete UUID segment', () => {
      const result = preflightValidate('GET', '/api/storage/volumes/abc-123', undefined, testIndex);
      expect(result.valid).toBe(true);
    });
  });

  describe('path placeholder check', () => {
    it('rejects path with unresolved {uuid} placeholder', () => {
      const result = preflightValidate('GET', '/api/storage/volumes/{uuid}', undefined, testIndex);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('unresolved placeholders');
      expect(result.suggestion).toContain('{uuid}');
    });
  });

  describe('body check for POST/PATCH', () => {
    it('rejects POST with missing body when index expects body', () => {
      const result = preflightValidate('POST', '/api/storage/volumes', undefined, testIndex);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('requires a request body');
      expect(result.suggestion).toContain('name, svm, size');
      expect(result.expectedBody).toBeDefined();
    });

    it('rejects POST with empty body when index expects body', () => {
      const result = preflightValidate('POST', '/api/storage/volumes', {}, testIndex);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('requires a request body');
    });

    it('rejects POST with body that has none of the expected keys', () => {
      const result = preflightValidate(
        'POST',
        '/api/storage/qos/policies',
        { something: 'else' },
        testIndex
      );
      expect(result.valid).toBe(false);
      expect(result.error).toContain('missing all expected fields');
    });

    it('accepts POST with body containing some expected keys', () => {
      const result = preflightValidate(
        'POST',
        '/api/storage/qos/policies',
        { name: 'my-policy', svm: { name: 'vs0' } },
        testIndex
      );
      expect(result.valid).toBe(true);
    });

    it('accepts PATCH with empty body when index body template is empty', () => {
      const result = preflightValidate('PATCH', '/api/storage/qos/policies/abc-123', {}, testIndex);
      expect(result.valid).toBe(true);
    });

    it('does not check body for GET requests', () => {
      const result = preflightValidate('GET', '/api/storage/volumes', undefined, testIndex);
      expect(result.valid).toBe(true);
    });
  });

  describe('combined checks', () => {
    it('method check fires before body check', () => {
      const result = preflightValidate('PATCH', '/api/storage/volumes', undefined, testIndex);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('Method PATCH is not valid');
    });
  });

  describe('Private-CLI scope exclusion', () => {
    it('rejects /api/private/cli/* with a scope_denied envelope', () => {
      const result = preflightValidate('GET', '/api/private/cli/volume', undefined, testIndex);
      expect(result.valid).toBe(false);
      expect(result.scopeDenied).toBeDefined();
      expect(result.scopeDenied?.error).toBe('scope_denied');
      expect(result.scopeDenied?.retryability).toBe(false);
      expect(result.scopeDenied?.source).toBe('preflight');
      expect(result.scopeDenied?.reason).toContain('out of scope');
    });

    it('rejects nested Private-CLI paths', () => {
      const result = preflightValidate(
        'POST',
        '/api/private/cli/storage/aggregate/show',
        { foo: 'bar' },
        testIndex
      );
      expect(result.valid).toBe(false);
      expect(result.scopeDenied?.source).toBe('preflight');
    });

    it('does not reject paths that merely contain /private/ outside the cli prefix', () => {
      // Boundary: only /api/private/cli/ is excluded.
      const otherPrivate: ApiIndex = {
        ...testIndex,
        endpoints: [
          {
            ...testIndex.endpoints[0],
            method: 'GET',
            path: '/api/private/something/else',
          },
        ],
      };
      const result = preflightValidate(
        'GET',
        '/api/private/something/else',
        undefined,
        otherPrivate
      );
      expect(result.valid).toBe(true);
    });
  });

  describe('decision=denied endpoints', () => {
    const deniedIndex: ApiIndex = {
      ...testIndex,
      endpoints: [
        {
          resource: 'volume',
          keywords: ['vol'],
          method: 'PATCH',
          path: '/api/storage/volumes/{uuid}',
          pathParams: ['uuid'],
          description: 'Update volume',
          hint: null,
          body: {},
          decision: 'denied',
          decisionSource: 'proxy_overlay',
          decisionReason: 'PATCH /api/storage/volumes is blocked by the proxy rule engine.',
          suggestedTool: 'gcnv_volume_update',
        },
      ],
    };

    it('rejects a (method, path) marked decision=denied with a scope_denied envelope', () => {
      const result = preflightValidate(
        'PATCH',
        '/api/storage/volumes/abc-123',
        { size: '5GB' },
        deniedIndex
      );
      expect(result.valid).toBe(false);
      expect(result.scopeDenied?.error).toBe('scope_denied');
      expect(result.scopeDenied?.source).toBe('preflight');
      expect(result.scopeDenied?.reason).toContain('blocked by the proxy rule engine');
      expect(result.scopeDenied?.suggested_tool).toBe('gcnv_volume_update');
    });

    it('preserves the decisionReason verbatim in the envelope', () => {
      const result = preflightValidate(
        'PATCH',
        '/api/storage/volumes/abc-123',
        { size: '5GB' },
        deniedIndex
      );
      expect(result.scopeDenied?.reason).toBe(
        'PATCH /api/storage/volumes is blocked by the proxy rule engine.'
      );
    });
  });

  describe('unknown endpoints (pass through to proxy)', () => {
    it('passes validation for unrecognized paths so the runtime envelope can catch them', () => {
      const result = preflightValidate(
        'GET',
        '/api/some/never/heard/of/endpoint',
        undefined,
        testIndex
      );
      expect(result.valid).toBe(true);
      expect(result.scopeDenied).toBeUndefined();
    });
  });
});
