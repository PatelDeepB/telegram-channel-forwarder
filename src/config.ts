/**
 * Boundary validation and loading for environment-based configuration.
 */

import { z } from "zod";

import { ConfigValidationError } from "./errors.js";
import type { AppConfig, AuthConfig, ChatIdentifier } from "./types.js";

const NUMERIC_CHAT_ID_PATTERN = /^-?\d+$/;

const booleanStringSchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const integerStringSchema = (minValue: number, maxValue: number) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/, "Must be a non-negative integer")
    .transform((value) => Number.parseInt(value, 10))
    .refine(
      (value) => value >= minValue && value <= maxValue,
      `Must be between ${minValue} and ${maxValue}`,
    );

/** Parses and normalizes a Telegram chat identifier (@username, numeric ID, or "me"). */
export const chatIdentifierSchema = z
  .string()
  .trim()
  .min(1, "Chat identifier cannot be empty")
  .transform((value): ChatIdentifier => {
    if (NUMERIC_CHAT_ID_PATTERN.test(value)) {
      return Number.parseInt(value, 10);
    }
    return value;
  });

const authEnvSchema = z.object({
  TELEGRAM_API_ID: integerStringSchema(1, Number.MAX_SAFE_INTEGER),
  TELEGRAM_API_HASH: z.string().trim().min(16, "Must be at least 16 characters"),
  TELEGRAM_SESSION_FILE: z.string().trim().min(1).default(".telegram-session"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

const appEnvSchema = authEnvSchema.extend({
  SOURCE_CHAT: chatIdentifierSchema,
  TARGET_CHAT: chatIdentifierSchema,
  FORWARD_MODE: z.enum(["forward", "copy"]).default("forward"),
  MESSAGE_FILTER: z.enum(["all", "media_only"]).default("all"),
  BACKFILL_EXISTING: booleanStringSchema.default(false),
  BACKFILL_START_MESSAGE_ID: integerStringSchema(0, Number.MAX_SAFE_INTEGER).default(0),
  BACKFILL_LIMIT: integerStringSchema(0, 1_000_000).default(0),
  FORWARD_DELAY_MS: integerStringSchema(0, 60_000).default(1500),
  BACKFILL_BATCH_SIZE: integerStringSchema(1, 100).default(50),
  MAX_BATCH_SIZE: integerStringSchema(1, 20).default(10),
  ALBUM_WAIT_MS: integerStringSchema(100, 10_000).default(1200),
  CHECKPOINT_FILE: z.string().trim().min(1).default("state/checkpoint.json"),
  DRY_RUN: booleanStringSchema.default(false),
});

const dashboardEnvSchema = z.object({
  TELEGRAM_SESSION_FILE: z.string().trim().min(1).default(".telegram-session"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  DASHBOARD_HOST: z.string().trim().min(1).default("127.0.0.1"),
  DASHBOARD_PORT: integerStringSchema(1, 65535).default(4040),
  ROUTES_FILE: z.string().trim().min(1).default("data/routes.json"),
  ENV_FILE: z.string().trim().min(1).default(".env"),
  TELEGRAM_API_ID: z.string().optional(),
  TELEGRAM_API_HASH: z.string().optional(),
});

/** Parsed configuration for running the local web dashboard (works before credentials are set). */
export interface DashboardServerConfig {
  readonly host: string;
  readonly port: number;
  readonly routesFile: string;
  readonly envFile: string;
  readonly sessionFile: string;
  readonly logLevel: AuthConfig["logLevel"];
  readonly apiId: number | null;
  readonly apiHash: string | null;
}

function formatZodIssues(issues: readonly z.ZodIssue[]): string {
  return issues
    .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("; ");
}

/** Loads a `.env` file via Node's native loader when the file exists. */
export function loadDotEnvIfPresent(envFilePath = ".env"): void {
  try {
    process.loadEnvFile(envFilePath);
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError.code === "ENOENT") {
      return;
    }
    throw new ConfigValidationError(`Failed to load env file at ${envFilePath}`, {
      envFilePath,
      reason: nodeError.message,
    });
  }
}

/** Parses authentication configuration from an environment dictionary. */
export function parseAuthConfig(
  env: Readonly<Record<string, string | undefined>>,
): AuthConfig {
  const result = authEnvSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigValidationError(
      `Invalid authentication configuration: ${formatZodIssues(result.error.issues)}`,
      { issueCount: result.error.issues.length },
    );
  }
  return {
    apiId: result.data.TELEGRAM_API_ID,
    apiHash: result.data.TELEGRAM_API_HASH,
    sessionFile: result.data.TELEGRAM_SESSION_FILE,
    logLevel: result.data.LOG_LEVEL,
  };
}

/** Parses dashboard server configuration, allowing first-run setup without API keys yet. */
export function parseDashboardConfig(
  env: Readonly<Record<string, string | undefined>>,
): DashboardServerConfig {
  const result = dashboardEnvSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigValidationError(
      `Invalid dashboard configuration: ${formatZodIssues(result.error.issues)}`,
      { issueCount: result.error.issues.length },
    );
  }

  const rawApiId = result.data.TELEGRAM_API_ID?.trim() ?? "";
  const rawApiHash = result.data.TELEGRAM_API_HASH?.trim() ?? "";
  const parsedApiId = /^\d+$/.test(rawApiId) ? Number.parseInt(rawApiId, 10) : null;
  const validApiId = parsedApiId !== null && parsedApiId > 0 ? parsedApiId : null;
  const validApiHash = rawApiHash.length >= 16 ? rawApiHash : null;

  return {
    host: result.data.DASHBOARD_HOST,
    port: result.data.DASHBOARD_PORT,
    routesFile: result.data.ROUTES_FILE,
    envFile: result.data.ENV_FILE,
    sessionFile: result.data.TELEGRAM_SESSION_FILE,
    logLevel: result.data.LOG_LEVEL,
    apiId: validApiId,
    apiHash: validApiHash,
  };
}

/** Parses and validates full single-route forwarder configuration from `.env`. */
export function parseAppConfig(
  env: Readonly<Record<string, string | undefined>>,
): AppConfig {
  const result = appEnvSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigValidationError(
      `Invalid application configuration: ${formatZodIssues(result.error.issues)}`,
      { issueCount: result.error.issues.length },
    );
  }

  const normalizedSource = String(result.data.SOURCE_CHAT).toLowerCase();
  const normalizedTarget = String(result.data.TARGET_CHAT).toLowerCase();
  if (normalizedSource === normalizedTarget) {
    throw new ConfigValidationError(
      "SOURCE_CHAT and TARGET_CHAT must be different to prevent forwarding loops",
    );
  }

  return {
    apiId: result.data.TELEGRAM_API_ID,
    apiHash: result.data.TELEGRAM_API_HASH,
    sessionFile: result.data.TELEGRAM_SESSION_FILE,
    logLevel: result.data.LOG_LEVEL,
    sourceChat: result.data.SOURCE_CHAT,
    targetChat: result.data.TARGET_CHAT,
    forwardMode: result.data.FORWARD_MODE,
    messageFilter: result.data.MESSAGE_FILTER,
    shouldBackfillExisting: result.data.BACKFILL_EXISTING,
    backfillStartMessageId: result.data.BACKFILL_START_MESSAGE_ID,
    backfillLimit: result.data.BACKFILL_LIMIT,
    forwardDelayMs: result.data.FORWARD_DELAY_MS,
    backfillBatchSize: result.data.BACKFILL_BATCH_SIZE,
    maxBatchSize: result.data.MAX_BATCH_SIZE,
    albumWaitMs: result.data.ALBUM_WAIT_MS,
    checkpointFile: result.data.CHECKPOINT_FILE,
    isDryRun: result.data.DRY_RUN,
  };
}
