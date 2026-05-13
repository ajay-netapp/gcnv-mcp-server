import { readFile } from 'fs/promises';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../logger.js';

const log = logger.child({ module: 'ontap-index-loader' });

/**
 * Decision a regenerated index can attach to an endpoint:
 *  - 'allowed':           RBAC-and-overlay-cleared. Safe to call.
 *  - 'denied':            Either RBAC denies or the proxy overlay denies.
 *                         Preflight must reject with a scope_denied envelope.
 *  - 'rbac_unverified':   We couldn't decide statically (e.g. swagger had no
 *                         CLI annotation). Treat as allowed at preflight, but
 *                         the runtime layer keeps the safety net.
 *
 * Older indexes that pre-date this field are read as 'rbac_unverified' so the
 * runtime never gets stricter just by upgrading the loader.
 */
export type EndpointDecision = 'allowed' | 'denied' | 'rbac_unverified';

export type DecisionSource = 'rbac' | 'proxy_overlay' | 'manual_override';

export interface IndexEndpoint {
  resource: string;
  keywords: string[];
  method: string;
  path: string;
  pathParams: string[];
  description: string;
  hint: string | null;
  body: unknown;
  /** Static allow/deny decision attached by the index generator. */
  decision: EndpointDecision;
  /** Where the decision came from (for provenance/debugging). */
  decisionSource?: DecisionSource;
  /** Human-readable reason; surfaced verbatim in scope_denied envelopes. */
  decisionReason?: string;
  /** Optional purpose-built tool to recommend instead of the denied call. */
  suggestedTool?: string;
}

export interface IndexCategory {
  resource: string;
  keywords: string[];
  count: number;
}

export interface IndexProvenance {
  swaggerSha?: string;
  rbacSha?: string;
  proxyOverlaySha?: string;
  generatedAt?: string;
  generator?: string;
}

export interface ApiIndex {
  /** Schema version. New decision fields landed in 1.2. */
  version: string;
  /** Optional schema version field used by the regenerated index. */
  schemaVersion?: string;
  synonyms: Record<string, string[]>;
  categories: IndexCategory[];
  endpoints: IndexEndpoint[];
  provenance?: IndexProvenance;
}

/**
 * Raw shape on disk before defensive defaults are applied. New optional
 * fields live here so the loader can normalize everything in one place.
 */
type RawIndexEndpoint = Omit<
  IndexEndpoint,
  'decision' | 'decisionSource' | 'decisionReason' | 'suggestedTool'
> & {
  decision?: EndpointDecision;
  decisionSource?: DecisionSource;
  decisionReason?: string;
  suggestedTool?: string;
};

interface RawApiIndex {
  version: string;
  schemaVersion?: string;
  synonyms?: Record<string, string[]>;
  categories: IndexCategory[];
  endpoints: RawIndexEndpoint[];
  provenance?: IndexProvenance;
}

let cachedIndex: ApiIndex | null = null;

/**
 * Apply defensive defaults: any endpoint missing a `decision` is treated as
 * 'rbac_unverified' so older indexes keep working. Returns a fully normalized
 * index that downstream code can rely on.
 */
function normalizeIndex(raw: RawApiIndex): ApiIndex {
  const endpoints: IndexEndpoint[] = raw.endpoints.map((ep) => ({
    ...ep,
    decision: ep.decision ?? 'rbac_unverified',
  }));
  return {
    version: raw.version,
    schemaVersion: raw.schemaVersion,
    synonyms: raw.synonyms ?? {},
    categories: raw.categories,
    endpoints,
    provenance: raw.provenance,
  };
}

export async function loadIndex(): Promise<ApiIndex> {
  if (cachedIndex) return cachedIndex;

  const __dirname = dirname(fileURLToPath(import.meta.url));
  const indexPath = resolve(__dirname, '../../src/resources/ontap-api-index.json');
  log.info({ indexPath }, 'Loading ONTAP API index');

  const rawText = await readFile(indexPath, 'utf-8');
  const raw = JSON.parse(rawText) as RawApiIndex;
  cachedIndex = normalizeIndex(raw);

  const deniedCount = cachedIndex.endpoints.filter((e) => e.decision === 'denied').length;
  const allowedCount = cachedIndex.endpoints.filter((e) => e.decision === 'allowed').length;
  const unverifiedCount = cachedIndex.endpoints.filter(
    (e) => e.decision === 'rbac_unverified'
  ).length;

  log.info(
    {
      categories: cachedIndex.categories.length,
      endpoints: cachedIndex.endpoints.length,
      schemaVersion: cachedIndex.schemaVersion ?? cachedIndex.version,
      decisions: { allowed: allowedCount, denied: deniedCount, rbacUnverified: unverifiedCount },
    },
    'ONTAP API index loaded'
  );
  return cachedIndex;
}

/** Resets the cached index -- exported for testing only. */
export function _resetIndexCache(): void {
  cachedIndex = null;
}
