/**
 * Shared HTTP utilities: security headers, CSRF origin check, JSON parsing, static serving.
 */

import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import type { z } from "zod";

import { ConfigValidationError } from "./errors.js";

const MAX_BODY_BYTES = 64 * 1024;
const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".gif": "image/gif",
};

/** Applies strict security headers suitable for a local dashboard UI. */
export function setSecurityHeaders(response: ServerResponse): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'",
  );
}

/** Sends a JSON response with security headers. */
export function sendJson(
  response: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  setSecurityHeaders(response);
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  response.end(`${JSON.stringify(payload)}\n`);
}

/** Blocks cross-origin state-changing requests to protect the local dashboard. */
export function isSameOriginAllowed(request: IncomingMessage): boolean {
  const method = request.method ?? "GET";
  if (method === "GET" || method === "HEAD") {
    return true;
  }
  const originHeader = request.headers.origin;
  if (!originHeader) {
    return true;
  }
  const hostHeader = request.headers.host;
  if (!hostHeader) {
    return false;
  }
  try {
    return new URL(originHeader).host === hostHeader;
  } catch {
    return false;
  }
}

/** Reads and parses a bounded JSON request body. */
export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new ConfigValidationError("Request payload exceeds maximum allowed size");
    }
    chunks.push(buffer);
  }

  const rawText = Buffer.concat(chunks).toString("utf8").trim();
  if (rawText.length === 0) {
    return {};
  }
  try {
    return JSON.parse(rawText);
  } catch {
    throw new ConfigValidationError("Request body must be valid JSON");
  }
}

/** Validates an unknown payload against a Zod schema or throws ConfigValidationError. */
export function parseValidated<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new ConfigValidationError(`Invalid request payload: ${message}`);
  }
  return result.data;
}

/** Serves static dashboard files with path-traversal protection. */
export async function serveStaticFile(
  publicDir: string,
  pathname: string,
  response: ServerResponse,
): Promise<boolean> {
  const relativeTarget = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolvedBase = path.resolve(publicDir);
  const resolvedFile = path.resolve(resolvedBase, relativeTarget);
  if (!resolvedFile.startsWith(resolvedBase + path.sep) && resolvedFile !== resolvedBase) {
    sendJson(response, 403, { error: "Forbidden path" });
    return true;
  }
  try {
    const content = await readFile(resolvedFile);
    const contentType = MIME_TYPES[path.extname(resolvedFile)] ?? "application/octet-stream";
    setSecurityHeaders(response);
    response.writeHead(200, { "Content-Type": contentType });
    response.end(content);
    return true;
  } catch {
    return false;
  }
}
