/**
 * Native HTTP server handling `/health`, `/api/v1/*`, and static Dashboard assets.
 */

import http, { type IncomingMessage, type ServerResponse } from "node:http";

import { z } from "zod";

import type { AuthSessionService } from "./auth-session-service.js";
import { ConfigValidationError, SessionError } from "./errors.js";
import {
  isSameOriginAllowed,
  parseValidated,
  readJsonBody,
  sendJson,
  serveStaticFile,
} from "./http-helpers.js";
import type { LogBuffer } from "./log-buffer.js";
import type { RouteManager } from "./route-manager.js";

const credentialsBodySchema = z.object({
  apiId: z.number().int().positive(),
  apiHash: z.string().trim().min(16).max(128),
});
const sendCodeBodySchema = z.object({
  phoneNumber: z.string().trim().min(7).max(24),
});
const verifyCodeBodySchema = z.object({
  code: z.string().trim().min(3).max(16).optional(),
  password: z.string().min(1).max(256).optional(),
});
const testRouteBodySchema = z.object({
  count: z.number().int().min(1).max(20).default(2),
  dryRun: z.boolean().optional(),
});

/** Options injected into the Dashboard HTTP server factory. */
export interface DashboardHttpOptions {
  readonly publicDir: string;
  readonly routeManager: RouteManager;
  readonly authService: AuthSessionService | null;
  readonly logBuffer: LogBuffer;
  readonly isDemoMode: boolean;
}

async function handleAuthApi(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  options: DashboardHttpOptions,
): Promise<boolean> {
  if (!pathname.startsWith("/api/v1/auth/")) {
    return false;
  }
  if (options.isDemoMode || !options.authService) {
    sendJson(response, 400, { error: "Disabled in demo mode." });
    return true;
  }
  if (request.method !== "POST") {
    sendJson(response, 405, { error: "Method not allowed" });
    return true;
  }

  if (pathname === "/api/v1/auth/credentials") {
    const body = parseValidated(credentialsBodySchema, await readJsonBody(request));
    sendJson(response, 200, { auth: await options.authService.saveApiCredentials(body.apiId, body.apiHash) });
    return true;
  }
  if (pathname === "/api/v1/auth/send-code") {
    const body = parseValidated(sendCodeBodySchema, await readJsonBody(request));
    sendJson(response, 200, await options.authService.sendLoginCode(body.phoneNumber));
    return true;
  }
  if (pathname === "/api/v1/auth/verify-code") {
    const body = parseValidated(verifyCodeBodySchema, await readJsonBody(request));
    sendJson(response, 200, { auth: await options.authService.verifyLoginCode(body) });
    return true;
  }
  if (pathname === "/api/v1/auth/logout") {
    await options.routeManager.stopAll();
    sendJson(response, 200, { auth: await options.authService.logoutLocal() });
    return true;
  }
  sendJson(response, 404, { error: "Unknown auth endpoint" });
  return true;
}

async function handleRouteAction(
  request: IncomingMessage,
  response: ServerResponse,
  routeManager: RouteManager,
  routeId: string,
  action: string | undefined,
): Promise<void> {
  const method = request.method ?? "GET";
  if (!action && method === "PUT") {
    sendJson(response, 200, { route: await routeManager.updateRoute(routeId, await readJsonBody(request)) });
    return;
  }
  if (!action && method === "DELETE") {
    await routeManager.deleteRoute(routeId);
    sendJson(response, 200, { deleted: true });
    return;
  }
  if (method !== "POST") {
    sendJson(response, 405, { error: "Method not allowed" });
    return;
  }
  if (action === "start") return sendJson(response, 200, { status: await routeManager.startRoute(routeId) });
  if (action === "stop") return sendJson(response, 200, { status: await routeManager.stopRoute(routeId) });
  if (action === "pause") return sendJson(response, 200, { status: routeManager.pauseRoute(routeId) });
  if (action === "resume") return sendJson(response, 200, { status: await routeManager.resumeRoute(routeId) });
  if (action === "reset-checkpoint") {
    await routeManager.resetCheckpoint(routeId);
    return sendJson(response, 200, { reset: true });
  }
  if (action === "test") {
    const body = parseValidated(testRouteBodySchema, await readJsonBody(request));
    return sendJson(response, 200, await routeManager.testRoute(routeId, body.count, body.dryRun));
  }
  if (action === "ping") {
    return sendJson(response, 200, await routeManager.pingRouteTarget(routeId));
  }
  sendJson(response, 404, { error: "Unknown route action" });
}

async function handleApiRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  options: DashboardHttpOptions,
): Promise<void> {
  const method = request.method ?? "GET";
  const pathname = url.pathname;
  const { routeManager, logBuffer } = options;

  if (method === "GET" && pathname === "/api/v1/status") {
    return sendJson(response, 200, {
      auth: routeManager.getAuthStatus(),
      routes: routeManager.getOverview(),
      activeRouteCount: routeManager.countActiveRoutes(),
    });
  }
  if (method === "GET" && pathname === "/api/v1/chats") {
    return sendJson(response, 200, { chats: await routeManager.listChats() });
  }
  if (method === "GET" && pathname === "/api/v1/logs") {
    const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "100", 10);
    return sendJson(response, 200, { logs: logBuffer.list(Number.isFinite(limitParam) ? limitParam : 100) });
  }
  if (method === "POST" && pathname === "/api/v1/logs/clear") {
    logBuffer.clear();
    return sendJson(response, 200, { cleared: true });
  }
  if (await handleAuthApi(request, response, pathname, options)) {
    return;
  }
  if (method === "POST" && pathname === "/api/v1/routes") {
    return sendJson(response, 201, { route: await routeManager.createRoute(await readJsonBody(request)) });
  }
  const routeMatch = /^\/api\/v1\/routes\/([a-z0-9-]+)(?:\/([a-z-]+))?$/.exec(pathname);
  if (routeMatch && routeMatch[1]) {
    return handleRouteAction(request, response, routeManager, routeMatch[1], routeMatch[2]);
  }
  sendJson(response, 404, { error: "API route not found" });
}

/** Creates the Dashboard HTTP server instance ready to listen on localhost. */
export function createDashboardServer(options: DashboardHttpOptions): http.Server {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
    if (url.pathname === "/health") {
      const auth = options.routeManager.getAuthStatus();
      return sendJson(response, 200, {
        status: "ok",
        demoMode: options.isDemoMode,
        apiConfigured: auth.apiConfigured,
        telegramConnected: auth.isLoggedIn,
        activeRoutes: options.routeManager.countActiveRoutes(),
      });
    }
    if (!isSameOriginAllowed(request)) {
      return sendJson(response, 403, { error: "Cross-origin state-changing request rejected" });
    }
    try {
      if (url.pathname.startsWith("/api/v1/")) {
        await handleApiRoute(request, response, url, options);
        return;
      }
      if (!(await serveStaticFile(options.publicDir, url.pathname, response))) {
        sendJson(response, 404, { error: "Not found" });
      }
    } catch (error) {
      if (error instanceof ConfigValidationError) return sendJson(response, 400, { error: error.message });
      if (error instanceof SessionError) return sendJson(response, 401, { error: error.message });
      sendJson(response, 500, { error: error instanceof Error ? error.message : "Internal server error" });
    }
  });
}
