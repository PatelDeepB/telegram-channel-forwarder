/**
 * Zod-validated storage for multi-route forwarding configurations (`data/routes.json`).
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { chatIdentifierSchema } from "./config.js";
import { ConfigValidationError } from "./errors.js";
import { toRouteFilterFromLegacy } from "./message-filter.js";
import type { AppConfig, RouteConfig } from "./types.js";

const mediaKindSchema = z.enum([
  "photo",
  "video",
  "document",
  "audio",
  "voice",
  "animation",
  "sticker",
]);

const stringListSchema = z
  .array(z.string().trim().min(1).max(120))
  .max(50)
  .default([]);

export const routeFilterSchema = z.object({
  includeText: z.boolean().default(true),
  includeMediaTypes: z.array(mediaKindSchema).max(7).default([]),
  includeKeywords: stringListSchema,
  excludeKeywords: stringListSchema,
  skipForwarded: z.boolean().default(false),
});

export const routeConfigSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9-]+$/, "Route ID must use lowercase letters, numbers, and hyphens"),
    name: z.string().trim().min(1).max(100),
    enabled: z.boolean().default(true),
    sourceChat: z.union([chatIdentifierSchema, z.number().int().finite()]),
    targetChat: z.union([chatIdentifierSchema, z.number().int().finite()]),
    forwardMode: z.enum(["forward", "copy"]).default("forward"),
    filter: routeFilterSchema.default({
      includeText: true,
      includeMediaTypes: [],
      includeKeywords: [],
      excludeKeywords: [],
      skipForwarded: false,
    }),
    shouldBackfillExisting: z.boolean().default(false),
    backfillStartMessageId: z.number().int().min(0).default(0),
    backfillLimit: z.number().int().min(0).max(1_000_000).default(0),
    forwardDelayMs: z.number().int().min(0).max(60_000).default(1500),
    backfillBatchSize: z.number().int().min(1).max(100).default(50),
    maxBatchSize: z.number().int().min(1).max(20).default(10),
    albumWaitMs: z.number().int().min(100).max(10_000).default(1200),
    checkpointFile: z.string().trim().min(1).optional(),
    isDryRun: z.boolean().default(false),
  })
  .refine(
    (route) =>
      String(route.sourceChat).toLowerCase() !== String(route.targetChat).toLowerCase(),
    { message: "sourceChat and targetChat must differ to prevent forwarding loops" },
  );

const routesFileSchema = z
  .object({
    routes: z.array(routeConfigSchema).max(50),
  })
  .superRefine((data, ctx) => {
    const seenIds = new Set<string>();
    for (const route of data.routes) {
      if (seenIds.has(route.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate route ID: ${route.id}`,
          path: ["routes"],
        });
      }
      seenIds.add(route.id);
    }
  });

function normalizeRoute(parsed: z.infer<typeof routeConfigSchema>): RouteConfig {
  return {
    ...parsed,
    checkpointFile: parsed.checkpointFile ?? `state/checkpoints/${parsed.id}.json`,
  };
}

/** Validates an unknown object as a single RouteConfig. */
export function parseRouteInput(input: unknown): RouteConfig {
  const result = routeConfigSchema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "route"}: ${issue.message}`)
      .join("; ");
    throw new ConfigValidationError(`Invalid route configuration: ${details}`);
  }
  return normalizeRoute(result.data);
}

/** Loads all routes from disk; returns an empty array if the file does not exist yet. */
export async function loadRoutes(filePath: string): Promise<readonly RouteConfig[]> {
  let rawContent: string;
  try {
    rawContent = await readFile(filePath, "utf8");
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError.code === "ENOENT") {
      return [];
    }
    throw new ConfigValidationError(`Failed to read routes file at ${filePath}`, {
      filePath,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawContent);
  } catch {
    throw new ConfigValidationError(`Routes file at ${filePath} contains invalid JSON`, {
      filePath,
    });
  }

  const validation = routesFileSchema.safeParse(parsedJson);
  if (!validation.success) {
    const details = validation.error.issues
      .map((issue) => `${issue.path.join(".") || "routes"}: ${issue.message}`)
      .join("; ");
    throw new ConfigValidationError(`Invalid routes file: ${details}`, { filePath });
  }

  return validation.data.routes.map(normalizeRoute);
}

/** Validates and atomically persists routes to disk. */
export async function saveRoutes(
  filePath: string,
  routes: readonly RouteConfig[],
): Promise<readonly RouteConfig[]> {
  const validation = routesFileSchema.safeParse({ routes });
  if (!validation.success) {
    const details = validation.error.issues
      .map((issue) => `${issue.path.join(".") || "routes"}: ${issue.message}`)
      .join("; ");
    throw new ConfigValidationError(`Cannot save invalid routes: ${details}`);
  }

  const normalized = validation.data.routes.map(normalizeRoute);
  const directoryPath = path.dirname(filePath);
  const tempPath = `${filePath}.tmp`;

  await mkdir(directoryPath, { recursive: true });
  await writeFile(tempPath, `${JSON.stringify({ routes: normalized }, null, 2)}\n`, "utf8");
  await rename(tempPath, filePath);
  return normalized;
}

/** Adapts legacy single-route `.env` settings into a normalized RouteConfig. */
export function createRouteFromAppConfig(config: AppConfig): RouteConfig {
  return {
    id: "default",
    name: "Default Route",
    enabled: true,
    sourceChat: config.sourceChat,
    targetChat: config.targetChat,
    forwardMode: config.forwardMode,
    filter: toRouteFilterFromLegacy(config.messageFilter),
    shouldBackfillExisting: config.shouldBackfillExisting,
    backfillStartMessageId: config.backfillStartMessageId,
    backfillLimit: config.backfillLimit,
    forwardDelayMs: config.forwardDelayMs,
    backfillBatchSize: config.backfillBatchSize,
    maxBatchSize: config.maxBatchSize,
    albumWaitMs: config.albumWaitMs,
    checkpointFile: config.checkpointFile,
    isDryRun: config.isDryRun,
  };
}
