/**
 * Canonical denial envelope used at every layer that can reject an
 * ontap_execute call: preflight (the index says no), proxy (the
 * vsa-control-plane proxy rule engine says no), or ONTAP (RBAC says no).
 *
 * Shape is identical regardless of source so Gemini can apply one rule:
 * `retryability: false` is terminal for that sub-task. No retry, no
 * sibling endpoint, no CLI variant. See GEMINI.md "scope_denied" clause.
 */

export type ScopeDeniedSource = 'preflight' | 'proxy' | 'ontap';

export interface ScopeDeniedEnvelope {
  /** Discriminator. Always "scope_denied" for envelopes built here. */
  error: 'scope_denied';
  /** Always false. Tells callers this denial is terminal. */
  retryability: false;
  /** Where the denial originated. */
  source: ScopeDeniedSource;
  /** Human-readable explanation, surfaced verbatim to the user. */
  reason: string;
  /** Optional purpose-built tool that should be used instead. */
  suggested_tool?: string;
}

export interface ScopeDeniedInput {
  source: ScopeDeniedSource;
  reason: string;
  suggested_tool?: string;
}

/** Build a canonical scope_denied envelope. */
export function buildScopeDeniedEnvelope(input: ScopeDeniedInput): ScopeDeniedEnvelope {
  const envelope: ScopeDeniedEnvelope = {
    error: 'scope_denied',
    retryability: false,
    source: input.source,
    reason: input.reason,
  };
  if (input.suggested_tool) envelope.suggested_tool = input.suggested_tool;
  return envelope;
}

/**
 * Calls to /api/private/cli/* endpoints are out of scope for this tool and
 * are rejected at preflight with the canonical scope_denied envelope.
 */
export const PRIVATE_CLI_PATH_PREFIX = '/api/private/cli/';

export function isPrivateCliPath(path: string): boolean {
  return path.startsWith(PRIVATE_CLI_PATH_PREFIX);
}

/** Standard reason text for Private-CLI rejections. */
export const PRIVATE_CLI_REJECTION_REASON =
  'Paths under /api/private/cli/ are out of scope for this tool. ' +
  'Use a purpose-built gcnv_* tool, or call a public /api/ endpoint.';

/** Standard reason text for endpoints not present in the MCP index. */
export const UNKNOWN_ENDPOINT_REJECTION_REASON =
  'This endpoint is not present in the MCP API index. ' +
  'Use ontap_discover to find supported endpoints.';
