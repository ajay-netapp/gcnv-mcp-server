import { ApiIndex, IndexEndpoint } from './ontap-index-loader.js';
import {
  buildScopeDeniedEnvelope,
  isPrivateCliPath,
  PRIVATE_CLI_REJECTION_REASON,
  ScopeDeniedEnvelope,
} from './scope-denied-envelope.js';

export interface ValidationResult {
  valid: boolean;
  error?: string;
  suggestion?: string;
  expectedBody?: unknown;
  /**
   * Canonical denial envelope. Set whenever the caller crossed a hard scope
   * boundary (Private-CLI, unknown endpoint, statically denied endpoint).
   * The execute handler emits this verbatim to the AI client.
   */
  scopeDenied?: ScopeDeniedEnvelope;
}

function pathToSegments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function templateMatches(templatePath: string, actualPath: string): boolean {
  const tSegs = pathToSegments(templatePath);
  const aSegs = pathToSegments(actualPath);
  if (tSegs.length !== aSegs.length) return false;
  return tSegs.every((s, i) => (s.startsWith('{') && s.endsWith('}') ? true : s === aSegs[i]));
}

function findEndpointsForPath(actualPath: string, endpoints: IndexEndpoint[]): IndexEndpoint[] {
  return endpoints.filter((ep) => templateMatches(ep.path, actualPath));
}

function findExactMatch(
  method: string,
  actualPath: string,
  endpoints: IndexEndpoint[]
): IndexEndpoint | undefined {
  return endpoints.find((ep) => ep.method === method && templateMatches(ep.path, actualPath));
}

/**
 * Pre-flight validation of ontap_execute inputs against the API index.
 *
 * Rejection ladder (first match wins):
 *   1. /api/private/cli/* paths        → scope_denied (out of scope for this tool)
 *   2. Endpoint marked decision=denied → scope_denied (RBAC or proxy overlay)
 *   3. Method not valid for path       → legacy validation error
 *   4. Unresolved {placeholders}       → legacy validation error
 *   5. Missing/empty body for POST/PATCH that requires one → legacy error
 *
 * Paths not present in the index pass through here unchanged. The runtime
 * envelope (proxy/ONTAP errors) is the safety net for those.
 *
 * Returning { valid: true } means the request can proceed to the proxy.
 */
export function preflightValidate(
  method: string,
  ontapApiPath: string,
  body: Record<string, unknown> | undefined,
  index: ApiIndex
): ValidationResult {
  // 1. Out-of-scope guard: hard-reject all /api/private/cli/* calls.
  if (isPrivateCliPath(ontapApiPath)) {
    const envelope = buildScopeDeniedEnvelope({
      source: 'preflight',
      reason: PRIVATE_CLI_REJECTION_REASON,
    });
    return {
      valid: false,
      error: PRIVATE_CLI_REJECTION_REASON,
      scopeDenied: envelope,
    };
  }

  // 2. Find every endpoint whose template matches this path.
  const matchingEndpoints = findEndpointsForPath(ontapApiPath, index.endpoints);

  // Unknown endpoints fall through to the proxy. The runtime envelope (the
  // execute handler normalizing proxy/ONTAP error responses) is the safety
  // net for those.
  if (matchingEndpoints.length === 0) {
    return { valid: true };
  }

  // 3. If every match for this path is denied, treat it as a scope boundary.
  //    (We only have static decisions per (method, path); this catches the
  //    "endpoint exists but is wholly off-limits" case.)
  const allDenied = matchingEndpoints.every((ep) => ep.decision === 'denied');
  if (allDenied) {
    const first = matchingEndpoints[0];
    const reason =
      first.decisionReason ??
      `${method} ${ontapApiPath} is not permitted by the proxy or RBAC scope for this pool.`;
    const envelope = buildScopeDeniedEnvelope({
      source: 'preflight',
      reason,
      suggested_tool: first.suggestedTool,
    });
    return {
      valid: false,
      error: reason,
      suggestion: first.suggestedTool ? `Use ${first.suggestedTool} instead.` : undefined,
      scopeDenied: envelope,
    };
  }

  // 4. Method check: is this method valid for this path?
  const validMethods = matchingEndpoints.map((ep) => ep.method);
  if (!validMethods.includes(method)) {
    return {
      valid: false,
      error: `Method ${method} is not valid for path ${ontapApiPath}.`,
      suggestion: `Available methods for this endpoint: ${validMethods.join(', ')}. Use ontap_discover to verify the correct method.`,
    };
  }

  // 5. If the (method, path) match itself is denied, reject with envelope.
  const exactMatch = findExactMatch(method, ontapApiPath, index.endpoints);
  if (exactMatch && exactMatch.decision === 'denied') {
    const reason =
      exactMatch.decisionReason ??
      `${method} ${ontapApiPath} is not permitted by the proxy or RBAC scope for this pool.`;
    const envelope = buildScopeDeniedEnvelope({
      source: 'preflight',
      reason,
      suggested_tool: exactMatch.suggestedTool,
    });
    return {
      valid: false,
      error: reason,
      suggestion: exactMatch.suggestedTool ? `Use ${exactMatch.suggestedTool} instead.` : undefined,
      scopeDenied: envelope,
    };
  }

  // 6. Path param placeholder check
  if (ontapApiPath.includes('{') && ontapApiPath.includes('}')) {
    const placeholders = ontapApiPath.match(/\{[^}]+\}/g) || [];
    return {
      valid: false,
      error: `Path contains unresolved placeholders: ${placeholders.join(', ')}.`,
      suggestion: `Replace ${placeholders.join(', ')} with actual values (e.g. UUIDs from a prior list/get call).`,
    };
  }

  // 7. Body checks for POST/PATCH
  if (exactMatch && (method === 'POST' || method === 'PATCH')) {
    const expectedBody = exactMatch.body;

    if (expectedBody && typeof expectedBody === 'object' && Object.keys(expectedBody).length > 0) {
      if (!body || Object.keys(body).length === 0) {
        return {
          valid: false,
          error: `${method} ${ontapApiPath} requires a request body.`,
          suggestion: `Provide a body with these fields: ${Object.keys(expectedBody as Record<string, unknown>).join(', ')}.`,
          expectedBody,
        };
      }

      // Lenient check: blocks only when ALL expected keys are missing (likely wrong body shape).
      // Partial matches pass — the caller may intentionally omit optional fields.
      const expectedKeys = Object.keys(expectedBody as Record<string, unknown>);
      const providedKeys = Object.keys(body);
      const missingKeys = expectedKeys.filter((k) => !providedKeys.includes(k));
      if (missingKeys.length > 0 && missingKeys.length === expectedKeys.length) {
        return {
          valid: false,
          error: `${method} ${ontapApiPath} body is missing all expected fields: ${missingKeys.join(', ')}.`,
          suggestion: `The body should contain at least: ${expectedKeys.join(', ')}. See the expected body template.`,
          expectedBody,
        };
      }
    }
  }

  return { valid: true };
}
