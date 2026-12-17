import { createLogger, parseLogLevel, type Logger } from '@nexora/observability';

const g = globalThis as unknown as { __nexoraApiLog?: Logger };

/** Structured JSON logger (redacts secrets via sanitizePayload). Quiet under vitest unless LOG_LEVEL is set. */
export function apiLogger(): Logger {
  return (g.__nexoraApiLog ??= createLogger({
    name: 'web-api',
    level: parseLogLevel(process.env.LOG_LEVEL, process.env.VITEST ? 'error' : 'info'),
  }));
}
