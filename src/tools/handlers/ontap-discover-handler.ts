import { ToolHandler } from '../../types/tool.js';
import { loadIndex, _resetIndexCache, IndexEndpoint } from '../../utils/ontap-index-loader.js';
import { logger } from '../../logger.js';

const log = logger.child({ module: 'ontap-discover-handler' });

export { _resetIndexCache };

// ---------------------------------------------------------------------------
// Scoring weights — higher = more important field
// ---------------------------------------------------------------------------
const WEIGHT_RESOURCE = 10;
const WEIGHT_KEYWORD = 5;
const WEIGHT_DESCRIPTION = 2;
const WEIGHT_PATH = 1;
const SYNONYM_BOOST = 8;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Output shape for an endpoint in the discover response. Decision metadata
 * is only surfaced when it carries information beyond the default
 * 'rbac_unverified' state, and `resource` is kept in search-mode but stripped
 * in resource-mode (where it lives on the parent object).
 */
interface DiscoverEndpoint {
  resource?: string;
  keywords: string[];
  method: string;
  path: string;
  pathParams: string[];
  description: string;
  hint: string | null;
  body: unknown;
  decision?: IndexEndpoint['decision'];
  decisionReason?: string;
  suggestedTool?: string;
}

function projectEndpointForDiscover(
  ep: IndexEndpoint,
  opts: { includeResource: boolean } = { includeResource: false }
): DiscoverEndpoint {
  const out: DiscoverEndpoint = {
    keywords: ep.keywords,
    method: ep.method,
    path: ep.path,
    pathParams: ep.pathParams,
    description: ep.description,
    hint: ep.hint,
    body: ep.body,
  };
  if (opts.includeResource) out.resource = ep.resource;
  if (ep.decision === 'denied') {
    out.decision = 'denied';
    if (ep.decisionReason) out.decisionReason = ep.decisionReason;
    if (ep.suggestedTool) out.suggestedTool = ep.suggestedTool;
  }
  return out;
}

function buildScopeBoundaryNote(denied: DiscoverEndpoint[]): string {
  const suggestions = [...new Set(denied.map((e) => e.suggestedTool).filter(Boolean))] as string[];
  const parts = [
    `${denied.length} endpoint(s) in this result are out-of-scope (decision=denied) and will be rejected by ontap_execute.`,
  ];
  if (suggestions.length > 0) {
    parts.push(`Use ${suggestions.join(' or ')} instead.`);
  }
  parts.push('Do not retry denied endpoints with sibling paths or CLI variants.');
  return parts.join(' ');
}

/**
 * Score a single token against an endpoint.
 * Uses prefix matching (token "snap" matches "snapshot") and weighted fields.
 */
function scoreToken(token: string, ep: IndexEndpoint): number {
  const re = new RegExp(escapeRegex(token), 'i');
  let score = 0;

  if (re.test(ep.resource)) score += WEIGHT_RESOURCE;
  for (const kw of ep.keywords) {
    if (re.test(kw)) {
      score += WEIGHT_KEYWORD;
      break;
    }
  }
  if (re.test(ep.description)) score += WEIGHT_DESCRIPTION;
  if (re.test(ep.path)) score += WEIGHT_PATH;

  return score;
}

/**
 * Expand search tokens using the synonym map.
 * Returns a map of resource category → boost score.
 * Supports exact match, prefix match, and multi-word phrase match.
 * Multiple synonym hits on the same resource stack (diminishing returns).
 */
function expandSynonyms(tokens: string[], synonyms: Record<string, string[]>): Map<string, number> {
  const boosts = new Map<string, number>();
  const queryLower = tokens.join(' ');

  function addBoost(resource: string, points: number) {
    boosts.set(resource, (boosts.get(resource) ?? 0) + points);
  }

  for (const [phrase, resources] of Object.entries(synonyms)) {
    const phraseLower = phrase.toLowerCase();

    // Multi-word phrase match (e.g. "file share", "legal hold", "data protection")
    if (phraseLower.includes(' ') && queryLower.includes(phraseLower)) {
      for (const r of resources) addBoost(r, SYNONYM_BOOST);
      continue;
    }

    for (const token of tokens) {
      // Exact single-word match
      if (phraseLower === token) {
        for (const r of resources) addBoost(r, SYNONYM_BOOST);
      }
      // Prefix match on synonym key (e.g. "rep" matches "replicate", "replication")
      else if (phraseLower.startsWith(token) && token.length >= 3) {
        for (const r of resources) addBoost(r, Math.floor(SYNONYM_BOOST / 2));
      }
    }
  }

  return boosts;
}

export const ontapDiscoverHandler: ToolHandler = async (args) => {
  try {
    const index = await loadIndex();
    const { resource, search } = args;

    // Mode 1: No params → list all categories (slim: resource + count only)
    if (!resource && !search) {
      const result = {
        categories: index.categories.map(({ resource, count }) => ({ resource, count })),
      };
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
        structuredContent: { result },
      };
    }

    // Mode 2: Exact resource match (takes precedence over search)
    if (resource) {
      const lowerResource = resource.toLowerCase();
      const endpoints = index.endpoints.filter((e) => e.resource === lowerResource);
      if (endpoints.length === 0) {
        const allResources = index.categories.map((c) => c.resource).join(', ');
        const result = {
          resource: lowerResource,
          endpoints: [],
          suggestion: `No resource category '${lowerResource}' found. Available categories: ${allResources}.`,
        };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
          structuredContent: { result },
        };
      }

      const projected = endpoints.map((ep) =>
        projectEndpointForDiscover(ep, { includeResource: false })
      );
      const result: Record<string, unknown> = {
        resource: lowerResource,
        endpoints: projected,
      };
      const denied = projected.filter((e) => e.decision === 'denied');
      if (denied.length > 0) {
        result.scopeBoundaryNote = buildScopeBoundaryNote(denied);
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        structuredContent: { result },
      };
    }

    // Mode 3: Weighted keyword search with prefix matching and synonym expansion
    const tokens = search!.toLowerCase().split(/\s+/).filter(Boolean);
    const synonyms = index.synonyms ?? {};
    const synonymBoosts = expandSynonyms(tokens, synonyms);

    const scored: Array<{ endpoint: IndexEndpoint; score: number }> = [];

    for (const ep of index.endpoints) {
      let total = 0;

      for (const token of tokens) {
        total += scoreToken(token, ep);
      }

      total += synonymBoosts.get(ep.resource) ?? 0;

      if (total > 0) {
        scored.push({ endpoint: ep, score: total });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.endpoint.path.localeCompare(b.endpoint.path));

    if (scored.length === 0) {
      const result = {
        search,
        endpoints: [],
        suggestion: `No endpoints found for '${search}'. Try broader terms or run with no arguments to see all available resource categories.`,
        scopeBoundaryNote:
          "If the operation you want is not in any category, it is likely outside this MCP's scope. " +
          'Do not synthesize ontap_execute paths from memory.',
      };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        structuredContent: { result },
      };
    }

    const DEFAULT_MAX_RESULTS = 10;
    const limit = Number(args.maxResults) || DEFAULT_MAX_RESULTS;
    const totalMatches = scored.length;
    const capped = scored.slice(0, limit);

    const endpoints = capped.map(({ endpoint }) =>
      projectEndpointForDiscover(endpoint, { includeResource: true })
    );

    const result: Record<string, unknown> = { search, endpoints };
    if (totalMatches > limit) {
      const allMatchedCategories = [...new Set(scored.map((s) => s.endpoint.resource))];
      const shownCategories = new Set(capped.map((s) => s.endpoint.resource));
      const hiddenCategories = allMatchedCategories.filter((r) => !shownCategories.has(r));
      let note = `Showing top ${limit} of ${totalMatches} matches across categories: ${allMatchedCategories.join(', ')}.`;
      if (hiddenCategories.length > 0) {
        note += ` Categories with results beyond this limit: ${hiddenCategories.join(', ')}. Use resource= for complete results from a specific category.`;
      } else {
        note += ' Use resource= for complete results from a specific category.';
      }
      result.note = note;
    }

    const denied = endpoints.filter((e) => e.decision === 'denied');
    if (denied.length > 0) {
      result.scopeBoundaryNote = buildScopeBoundaryNote(denied);
    }

    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      structuredContent: { result },
    };
  } catch (err: any) {
    log.error({ err }, 'Error in ontap_discover');
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: `Error in ontap_discover: ${err?.message ?? 'Unknown error'}`,
        },
      ],
    };
  }
};
