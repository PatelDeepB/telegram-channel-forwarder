/**
 * Structured JSON logger with level filtering, secret redaction, and optional sink hook.
 */

import type { LogLevel } from "./types.js";

const LOG_LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN = /(apiHash|hash|session|token|password|secret|phone|otp|code)/i;
const REDACTED_VALUE = "[REDACTED]";

/** Structured log entry emitted to stdout/stderr and optional listeners. */
export interface LogEntry {
  readonly level: string;
  readonly timestamp: string;
  readonly message: string;
  readonly context: Readonly<Record<string, unknown>>;
}

/** Structured logger interface injected across services. */
export interface Logger {
  debug(message: string, context?: Readonly<Record<string, unknown>>): void;
  info(message: string, context?: Readonly<Record<string, unknown>>): void;
  warn(message: string, context?: Readonly<Record<string, unknown>>): void;
  error(message: string, context?: Readonly<Record<string, unknown>>): void;
}

function sanitizeValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    return REDACTED_VALUE;
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(key, item));
  }
  if (value !== null && typeof value === "object") {
    return redactSensitiveFields(value as Record<string, unknown>);
  }
  return value;
}

/** Recursively redacts sensitive keys from a structured log context object. */
export function redactSensitiveFields(
  input: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    sanitized[key] = sanitizeValue(key, value);
  }
  return sanitized;
}

function writeLogEntry(entry: LogEntry, level: LogLevel): void {
  const line = `${JSON.stringify(entry)}\n`;
  if (level === "warn" || level === "error") {
    process.stderr.write(line);
    return;
  }
  process.stdout.write(line);
}

/** Creates a structured JSON logger respecting the configured minimum level. */
export function createLogger(
  minLevel: LogLevel,
  onEntry?: (entry: LogEntry) => void,
): Logger {
  const threshold = LOG_LEVEL_PRIORITY[minLevel];

  const emit = (
    level: LogLevel,
    message: string,
    context?: Readonly<Record<string, unknown>>,
  ): void => {
    if (LOG_LEVEL_PRIORITY[level] < threshold) {
      return;
    }
    const entry: LogEntry = {
      level: level.toUpperCase(),
      timestamp: new Date().toISOString(),
      message,
      context: context ? redactSensitiveFields(context) : {},
    };
    writeLogEntry(entry, level);
    onEntry?.(entry);
  };

  return {
    debug: (message, context) => emit("debug", message, context),
    info: (message, context) => emit("info", message, context),
    warn: (message, context) => emit("warn", message, context),
    error: (message, context) => emit("error", message, context),
  };
}
