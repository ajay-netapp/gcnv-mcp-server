import { ToolHandler } from '../../types/tool.js';
import { OntapHttpClient } from '../../utils/ontap-http-client.js';
import {
  wrapAsyncJobResponse,
  formatOntapError,
  sanitizeStructuredContent,
} from '../../utils/ontap-response-utils.js';
import { loadIndex } from '../../utils/ontap-index-loader.js';
import { preflightValidate } from '../../utils/ontap-preflight-validator.js';
import { buildScopeDeniedEnvelope } from '../../utils/scope-denied-envelope.js';
import { logger } from '../../logger.js';

const log = logger.child({ module: 'ontap-execute-handler' });

const EXECUTE_OUTPUT_KEYS = ['result', 'note'];

/**
 * Parse a value that may be a JSON string or already a parsed object.
 * Some MCP clients send body/queryParams as JSON strings; others send objects.
 *
 * Includes auto-recovery for common malformations:
 *   - Single quotes instead of double quotes
 *   - Python-style True/False/None
 */
function parseJsonParam<T>(value: unknown, paramName: string): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'object') return value as T;
  if (typeof value === 'string') {
    // First try: parse as-is
    try {
      return JSON.parse(value) as T;
    } catch {
      // noop -- try recovery below
    }
    // Auto-recovery: replace single quotes → double quotes, Python booleans/None
    const fixed = value
      .replace(/'/g, '"')
      .replace(/\bTrue\b/g, 'true')
      .replace(/\bFalse\b/g, 'false')
      .replace(/\bNone\b/g, 'null');
    try {
      return JSON.parse(fixed) as T;
    } catch {
      const snippet = value.length > 120 ? value.slice(0, 120) + '...' : value;
      throw new Error(
        `Invalid JSON in ${paramName}: ${snippet}\n` +
          `Hint: use double quotes (not single), e.g. ${paramName}: '{"snapshot_policy":{"name":"my-policy"}}'`
      );
    }
  }
  return value as T;
}

function isRetryable(method: string, statusCode?: number): boolean {
  if (method === 'GET') return true;
  if (statusCode && (statusCode === 429 || statusCode >= 500)) return true;
  return false;
}

export const ontapExecuteHandler: ToolHandler = async (args) => {
  const { projectId, locationId, storagePoolId, method, ontapApiPath, confirmDelete } = args;
  const userIntent = typeof args.userIntent === 'string' ? args.userIntent : undefined;

  log.info({ method, ontapApiPath, storagePoolId, projectId, userIntent }, 'ontap_execute called');

  let parsedBody: Record<string, unknown> | undefined;
  let parsedQueryParams: Record<string, string> | undefined;
  try {
    parsedBody = parseJsonParam<Record<string, unknown>>(args.body, 'body');
    parsedQueryParams = parseJsonParam<Record<string, string>>(args.queryParams, 'queryParams');
  } catch (err: any) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: `Failed to parse body or queryParams: ${err?.message}. Pass valid JSON strings. retryable: false`,
        },
      ],
    };
  }

  // 1. Path validation
  if (!ontapApiPath || !ontapApiPath.startsWith('/api/')) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: `ontapApiPath must start with '/api/'. Got: '${ontapApiPath ?? ''}'. Use ontap_discover to find valid endpoints. retryable: false`,
        },
      ],
    };
  }

  // 2. Pre-flight validation against the API index
  try {
    const index = await loadIndex();
    const validation = preflightValidate(method, ontapApiPath, parsedBody, index);
    if (!validation.valid) {
      // Scope-boundary denials (Private CLI, statically denied endpoints) are
      // emitted as the canonical envelope so callers know the denial is terminal.
      if (validation.scopeDenied) {
        log.info(
          { method, ontapApiPath, source: validation.scopeDenied.source },
          'ontap_execute rejected at preflight (scope_denied)'
        );
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(validation.scopeDenied, null, 2),
            },
          ],
        };
      }

      const parts = [validation.error];
      if (validation.suggestion) parts.push(`Suggestion: ${validation.suggestion}`);
      if (validation.expectedBody) {
        parts.push(`Expected body template: ${JSON.stringify(validation.expectedBody)}`);
      }
      parts.push('retryable: false');
      return {
        isError: true,
        content: [{ type: 'text' as const, text: parts.join('\n') }],
      };
    }
  } catch (indexErr: any) {
    log.warn({ err: indexErr }, 'Preflight validation skipped -- could not load index');
  }

  // 3. Delete confirmation -- returns a preview (not an error) so the caller
  //    must surface it to the user and obtain explicit confirmation first.
  if (method === 'DELETE' && confirmDelete !== true) {
    log.info({ ontapApiPath }, 'DELETE preview requested -- awaiting user confirmation');
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(
            {
              action: 'confirm_delete',
              method: 'DELETE',
              path: ontapApiPath,
              storagePoolId,
              message:
                'This DELETE operation requires explicit user confirmation before execution.',
              instruction:
                'Show the user the resource that will be deleted (path and pool above) and ask ' +
                'for their explicit YES. Only call ontap_execute again with confirmDelete=true ' +
                'after the user confirms. Do NOT set confirmDelete=true on your own.',
            },
            null,
            2
          ),
        },
      ],
    };
  }

  try {
    const client = OntapHttpClient.create(projectId, locationId, storagePoolId);

    // 4. Pagination defaults for GET
    let effectiveQueryParams = parsedQueryParams ? { ...parsedQueryParams } : undefined;
    if (method === 'GET') {
      effectiveQueryParams = effectiveQueryParams || {};
      if (!effectiveQueryParams['max_records']) {
        effectiveQueryParams['max_records'] = '20';
      }
    }

    let result: unknown;
    switch (method) {
      case 'GET':
        result = await client.get(ontapApiPath, effectiveQueryParams);
        break;
      case 'POST':
        result = await client.post(ontapApiPath, parsedBody, effectiveQueryParams);
        break;
      case 'PATCH':
        result = await client.patch(ontapApiPath, parsedBody, effectiveQueryParams);
        break;
      case 'DELETE':
        result = await client.delete(ontapApiPath, effectiveQueryParams);
        break;
      default:
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: `Unsupported method: ${method}. Use GET, POST, PATCH, or DELETE. retryable: false`,
            },
          ],
        };
    }

    // 5. Async job detection for mutating operations
    if (method !== 'GET') {
      const wrapped = wrapAsyncJobResponse(result);
      if (wrapped.asyncJobDetected) {
        const structured = sanitizeStructuredContent({ result: wrapped }, EXECUTE_OUTPUT_KEYS);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(wrapped, null, 2) }],
          structuredContent: structured,
        };
      }
    }

    // 6. Success response with optional pagination note
    const note =
      method === 'GET' && (!parsedQueryParams || !parsedQueryParams['max_records'])
        ? 'Results limited to 20 records. Pass max_records in queryParams to adjust, or use _links.next to paginate.'
        : undefined;
    const raw = note ? { result, note } : { result };
    const structured = sanitizeStructuredContent(raw, EXECUTE_OUTPUT_KEYS);

    return {
      content: [{ type: 'text' as const, text: JSON.stringify(raw, null, 2) }],
      structuredContent: structured,
    };
  } catch (err: any) {
    log.error({ err, method, ontapApiPath }, 'Error in ontap_execute');

    // 7. ONTAP error formatting with retry hints
    const statusMatch = err?.message?.match(/ONTAP proxy returned (\d+): (.+)/s);
    if (statusMatch) {
      const statusCode = parseInt(statusMatch[1], 10);
      const responseBody = statusMatch[2];

      // 7a. Scope-boundary denials get the canonical envelope so the caller
      //     treats them as terminal regardless of which layer enforced them.
      const denialSource = detectScopeDenialSource(statusCode, responseBody);
      if (denialSource) {
        const reason = extractDenialReason(responseBody, statusCode);
        const envelope = buildScopeDeniedEnvelope({ source: denialSource, reason });
        return {
          isError: true,
          content: [{ type: 'text' as const, text: JSON.stringify(envelope, null, 2) }],
        };
      }

      const formatted = formatOntapError(statusCode, responseBody, ontapApiPath);
      const retryable = isRetryable(method, statusCode);
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                isError: true,
                error: formatted,
                suggestion: formatted.suggestion,
                retryable,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    const retryable = isRetryable(method);
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: `Error in ontap_execute: ${err?.message ?? 'Unknown error'}. retryable: ${retryable}`,
        },
      ],
    };
  }
};

/**
 * Decide whether a proxy/ONTAP error is a scope-boundary denial:
 *   - 403 from ONTAP            → 'ontap'  (RBAC denied the call)
 *   - "blocked by proxy rule…"  → 'proxy'  (proxy rule engine denied)
 *   - 405 with no body          → 'proxy'  (method not allowed by proxy)
 * Returns undefined for non-denial errors (let normal formatting handle them).
 */
function detectScopeDenialSource(
  statusCode: number,
  responseBody: string
): 'proxy' | 'ontap' | undefined {
  const lower = (responseBody ?? '').toLowerCase();
  if (lower.includes('blocked by proxy rule engine') || lower.includes('proxy rule engine')) {
    return 'proxy';
  }
  if (statusCode === 403) return 'ontap';
  if (statusCode === 405) return 'proxy';
  return undefined;
}

function extractDenialReason(responseBody: string, statusCode: number): string {
  try {
    const parsed = JSON.parse(responseBody);
    const msg = parsed?.error?.message ?? parsed?.rawResponse?.error?.message;
    if (typeof msg === 'string' && msg.length > 0) return msg;
  } catch {
    // not JSON
  }
  const trimmed = (responseBody ?? '').trim();
  if (trimmed.length > 0) return trimmed.slice(0, 500);
  return `ONTAP returned ${statusCode} without a body.`;
}
