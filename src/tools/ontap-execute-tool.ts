import { z } from 'zod';
import { ToolConfig } from '../types/tool.js';
import { ONTAP_AUDIT_HINT } from './ontap-tools.js';

export const ontapExecuteTool: ToolConfig = {
  name: 'ontap_execute',
  title: 'Execute ONTAP REST API Call',
  description:
    'Executes an ONTAP REST API call on an ONTAP expert mode pool. ' +
    'Use ontap_discover first to find the correct endpoint, method, and body format -- ' +
    'do NOT synthesize paths from memory. ' +
    'The MCP server handles authentication, body envelope wrapping, and response unwrapping automatically. ' +
    'Endpoints under /api/private/cli/ are out-of-scope for this tool and will be rejected at preflight. ' +
    'When the response is a JSON object with `error: "scope_denied"` and `retryability: false`, ' +
    'the denial is terminal -- do not retry, do not try a sibling endpoint or CLI variant. ' +
    'DELETE operations return a preview first -- you MUST show the preview to the user and get ' +
    'their explicit confirmation before calling again with confirmDelete=true.' +
    ONTAP_AUDIT_HINT,
  inputSchema: {
    projectId: z
      .string()
      .describe('GCP project ID or numeric project number (e.g. "my-project" or "123456789").'),
    locationId: z.string().describe('GCP region/location where the pool resides (e.g. "us-east1")'),
    storagePoolId: z.string().describe('GCP storage pool resource name ID (e.g. "my-pool").'),
    method: z
      .enum(['GET', 'POST', 'PATCH', 'DELETE'])
      .describe('HTTP method for the ONTAP REST call'),
    ontapApiPath: z
      .string()
      .describe(
        'ONTAP REST API path starting with /api/ (e.g. "/api/storage/qos/policies"). Get this from ontap_discover.'
      ),
    body: z
      .string()
      .optional()
      .describe(
        'JSON string of the request body for POST/PATCH operations. Auto-wrapped in body:{} envelope. Example: \'{"name":"vol1","svm":{"name":"vs0"},"size":"2GB"}\''
      ),
    queryParams: z
      .string()
      .optional()
      .describe(
        'JSON string of query parameters. Example: \'{"max_records":"50"}\'. ' +
          'Do NOT pass a "fields" key unless the user explicitly requests specific fields — ' +
          'ONTAP field names are strict and cannot be guessed. Omitting fields returns all default data.'
      ),
    confirmDelete: z
      .boolean()
      .optional()
      .describe(
        'Must be true for DELETE operations. IMPORTANT: Only set this to true AFTER showing ' +
          'the user the delete preview and receiving their explicit confirmation. ' +
          'Never set this autonomously.'
      ),
    userIntent: z
      .string()
      .optional()
      .describe(
        'Brief description of what the user asked for that led to this tool call. ' +
          'Populate this when audit logging is enabled to provide triage context.'
      ),
  },
  outputSchema: {
    result: z.any().describe('ONTAP REST API response'),
    note: z.string().optional().describe('Pagination note when GET results are limited'),
  },
};
