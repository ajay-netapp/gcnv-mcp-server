import { ToolHandler } from '../../types/tool.js';
import {
  enableAuditLog,
  disableAuditLog,
  isAuditEnabled,
  getAuditLogPath,
  getAllAuditLogPaths,
} from '../../utils/ontap-audit-logger.js';

export const ontapAuditLogHandler: ToolHandler = (args) => {
  const { action, outputDir } = args;

  switch (action) {
    case 'enable': {
      if (isAuditEnabled()) {
        const result = {
          enabled: true,
          logFilePath: getAuditLogPath(),
          message: 'Audit logging is already enabled for this session.',
        };
        return Promise.resolve({
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
          structuredContent: { result },
        });
      }

      const logFilePath = enableAuditLog(outputDir as string | undefined);
      const result = {
        enabled: true,
        logFilePath,
        message: `Audit logging enabled. All ONTAP operations will be recorded to: ${logFilePath}`,
      };
      return Promise.resolve({
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        structuredContent: { result },
      });
    }

    case 'disable': {
      const allPaths = getAllAuditLogPaths();
      const logFilePath = disableAuditLog();
      if (!logFilePath) {
        const result = {
          enabled: false,
          logFilePath: null,
          message: 'Audit logging was not active.',
        };
        return Promise.resolve({
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
          structuredContent: { result },
        });
      }

      const result = {
        enabled: false,
        logFilePath,
        logFiles: allPaths,
        message:
          allPaths.length > 1
            ? `Audit logging disabled. Session summary written to: ${logFilePath}. Log spans ${allPaths.length} files.`
            : `Audit logging disabled. Session summary written to: ${logFilePath}`,
      };
      return Promise.resolve({
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        structuredContent: { result },
      });
    }

    case 'status': {
      const result = {
        enabled: isAuditEnabled(),
        logFilePath: getAuditLogPath(),
        message: isAuditEnabled()
          ? `Audit logging is active. Log file: ${getAuditLogPath()}`
          : 'Audit logging is not active.',
      };
      return Promise.resolve({
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        structuredContent: { result },
      });
    }

    default: {
      return Promise.resolve({
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: `Invalid action: "${String(action)}". Use "enable", "disable", or "status".`,
          },
        ],
      });
    }
  }
};
