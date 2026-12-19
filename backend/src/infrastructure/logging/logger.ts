type LogLevel = 'info' | 'warn' | 'error';

const SENSITIVE_KEY_PATTERN =
  /pass(word|hash)?|token|secret|authorization|cookie|api[-_]?key/i;

function sanitizeErrorMessage(message: string): string {
  const paramsIndex = message.indexOf('\nparams:');
  if (paramsIndex !== -1) {
    return `${message.slice(0, paramsIndex)}\nparams: [REDACTED]`;
  }
  return message;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[Truncated]';
  if (value === null || value === undefined) return value;
  if (value instanceof Error) {
    const cause =
      'cause' in value && value.cause instanceof Error
        ? {
            name: value.cause.name,
            message: sanitizeErrorMessage(value.cause.message),
            ...('code' in value.cause && typeof (value.cause as { code?: unknown }).code === 'string'
              ? { code: (value.cause as { code: string }).code }
              : {}),
          }
        : undefined;
    return {
      name: value.name,
      message: sanitizeErrorMessage(value.message),
      ...(cause ? { cause } : {}),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY_PATTERN.test(key)
        ? '[REDACTED]'
        : sanitizeValue(val, depth + 1);
    }
    return out;
  }
  return value;
}

function writeLog(level: LogLevel, message: string, context?: Record<string, unknown>): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...(context ? (sanitizeValue(context) as Record<string, unknown>) : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (message: string, context?: Record<string, unknown>) =>
    writeLog('info', message, context),
  warn: (message: string, context?: Record<string, unknown>) =>
    writeLog('warn', message, context),
  error: (message: string, context?: Record<string, unknown>) =>
    writeLog('error', message, context),
};
