import { z } from 'zod';
import { ToolConfig } from '../types/tool.js';
import { ONTAP_AUDIT_HINT } from './ontap-tools.js';

export const ontapDiscoverTool: ToolConfig = {
  name: 'ontap_discover',
  title: 'Discover ONTAP REST API Endpoints',
  description:
    'Discovers ONTAP REST API endpoints available on an ONTAP expert mode pool. ' +
    'Call with no arguments to list all resource categories. ' +
    'Call with resource= for exact category match or search= for keyword search. ' +
    'After discovering endpoints, use ontap_execute to call them.\n\n' +
    'Available resources: svm, volume, lun, qtree, snapshot, qos_policy, ' +
    'snapshot_policy, flexcache, quota_rule, snaplock, ebr_policy, ebr_operation, ' +
    'litigation (legal hold), job, schedule, snapmirror, snapmirror_policy, ' +
    'export_policy (NFS exports), cifs_share, cifs_service, igroup, ' +
    'ip_interface, cluster_peer, svm_peer, svm_peer_permission, private_cli.' +
    ONTAP_AUDIT_HINT,
  inputSchema: {
    resource: z
      .string()
      .optional()
      .describe(
        'Exact resource category (e.g. "volume", "qos_policy", "litigation"). Takes precedence over search.'
      ),
    search: z
      .string()
      .optional()
      .describe(
        'Keyword search across resource names, descriptions, paths, and aliases (e.g. "legal hold", "nfs exports", "throughput")'
      ),
    maxResults: z
      .number()
      .int()
      .optional()
      .describe('Max search results to return (default 10). Only applies to keyword search mode.'),
    userIntent: z
      .string()
      .optional()
      .describe(
        'Brief description of what the user asked for that led to this tool call. ' +
          'Populate this when audit logging is enabled to provide triage context.'
      ),
  },
  outputSchema: {
    result: z.any().describe('Matching endpoints or category listing'),
  },
};
