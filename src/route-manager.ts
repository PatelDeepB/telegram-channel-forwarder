/**
 * Coordinates multi-route persistence and live MessageForwarder instances.
 */

import { rm } from "node:fs/promises";

import type { AuthSessionService } from "./auth-session-service.js";
import { DEMO_CHATS, DEMO_INITIAL_ROUTES, getDemoAuthStatus } from "./demo-provider.js";
import { ConfigValidationError, SessionError } from "./errors.js";
import type { Logger } from "./logger.js";
import { MessageForwarder } from "./message-forwarder.js";
import { runRouteSmokeTest, sendTargetPing, type SmokeTestResult } from "./route-tester.js";
import { loadRoutes, parseRouteInput, saveRoutes } from "./routes-store.js";
import { createSharedRouteGateway } from "./telegram-gateway.js";
import type { ChatSummary, RouteConfig, RouteRuntimeStatus } from "./types.js";

/** Combined route configuration and live status returned to the Dashboard. */
export interface RouteOverviewItem {
  readonly config: RouteConfig;
  readonly status: RouteRuntimeStatus;
}

interface ActiveRouteHandle {
  readonly forwarder: MessageForwarder;
  readonly unsubscribe: () => void;
}

function createStoppedStatus(routeId: string): RouteRuntimeStatus {
  return {
    routeId,
    state: "stopped",
    forwardedCount: 0,
    skippedCount: 0,
    lastMessageId: 0,
    lastError: null,
    updatedAtIso: new Date().toISOString(),
  };
}

/** Manages all configured forwarding routes and their runtime lifecycles. */
export class RouteManager {
  private readonly routesFile: string;
  private readonly authService: AuthSessionService | null;
  private readonly logger: Logger;
  private readonly isDemoMode: boolean;

  private routes: RouteConfig[] = [];
  private readonly activeHandles = new Map<string, ActiveRouteHandle>();
  private readonly latestStatuses = new Map<string, RouteRuntimeStatus>();

  constructor(options: {
    readonly routesFile: string;
    readonly authService: AuthSessionService | null;
    readonly logger: Logger;
    readonly isDemoMode: boolean;
  }) {
    this.routesFile = options.routesFile;
    this.authService = options.authService;
    this.logger = options.logger;
    this.isDemoMode = options.isDemoMode;
  }

  /** Loads routes from disk (or seeds public demo routes in demo mode). */
  async initialize(): Promise<void> {
    if (this.isDemoMode) {
      this.routes = [...DEMO_INITIAL_ROUTES];
      for (const route of this.routes) {
        this.latestStatuses.set(route.id, {
          ...createStoppedStatus(route.id),
          state: route.enabled ? "listening" : "stopped",
          forwardedCount: route.id === "telegram-news-to-saved" ? 24 : 8,
          skippedCount: route.id === "telegram-news-to-saved" ? 3 : 1,
          lastMessageId: route.id === "telegram-news-to-saved" ? 412 : 298,
        });
      }
      return;
    }

    this.routes = [...(await loadRoutes(this.routesFile))];
    for (const route of this.routes) {
      this.latestStatuses.set(route.id, createStoppedStatus(route.id));
    }
  }

  /** Returns sanitized auth status (live or demo). */
  getAuthStatus() {
    return this.isDemoMode || !this.authService ? getDemoAuthStatus() : this.authService.getStatus();
  }

  /** Lists joined Telegram chats or safe demo public channels. */
  async listChats(): Promise<readonly ChatSummary[]> {
    return this.isDemoMode || !this.authService ? DEMO_CHATS : this.authService.listChats();
  }

  /** Returns every route paired with its live status snapshot. */
  getOverview(): readonly RouteOverviewItem[] {
    return this.routes.map((route) => ({
      config: route,
      status: this.latestStatuses.get(route.id) ?? createStoppedStatus(route.id),
    }));
  }

  /** Counts routes currently running (starting, backfilling, or listening). */
  countActiveRoutes(): number {
    let activeCount = 0;
    for (const status of this.latestStatuses.values()) {
      if (status.state === "listening" || status.state === "backfilling" || status.state === "starting") {
        activeCount += 1;
      }
    }
    return activeCount;
  }

  /** Creates a new route and persists it (unless running in demo mode). */
  async createRoute(rawInput: unknown): Promise<RouteOverviewItem> {
    const newRoute = parseRouteInput(rawInput);
    if (this.routes.some((route) => route.id === newRoute.id)) {
      throw new ConfigValidationError(`Route ID "${newRoute.id}" already exists`);
    }
    const nextRoutes = [...this.routes, newRoute];
    this.routes = this.isDemoMode ? nextRoutes : [...(await saveRoutes(this.routesFile, nextRoutes))];
    this.latestStatuses.set(newRoute.id, createStoppedStatus(newRoute.id));
    this.logger.info("Created route", { routeId: newRoute.id, name: newRoute.name });
    return { config: newRoute, status: this.latestStatuses.get(newRoute.id)! };
  }

  /** Updates an existing route; restarts it cleanly if currently running. */
  async updateRoute(routeId: string, rawInput: unknown): Promise<RouteOverviewItem> {
    const existingIndex = this.routes.findIndex((route) => route.id === routeId);
    if (existingIndex === -1) throw new ConfigValidationError(`Route "${routeId}" not found`);
    const parsed = parseRouteInput({ ...(rawInput as object), id: routeId });
    const nextRoutes = this.routes.map((route, index) => (index === existingIndex ? parsed : route));
    this.routes = this.isDemoMode ? nextRoutes : [...(await saveRoutes(this.routesFile, nextRoutes))];
    if (this.activeHandles.has(routeId)) {
      await this.stopRoute(routeId);
      if (parsed.enabled) await this.startRoute(routeId);
    }
    this.logger.info("Updated route", { routeId });
    return { config: parsed, status: this.latestStatuses.get(routeId) ?? createStoppedStatus(routeId) };
  }

  /** Stops and deletes a route by ID. */
  async deleteRoute(routeId: string): Promise<void> {
    await this.stopRoute(routeId);
    const nextRoutes = this.routes.filter((route) => route.id !== routeId);
    if (nextRoutes.length === this.routes.length) {
      throw new ConfigValidationError(`Route "${routeId}" not found`);
    }
    this.routes = this.isDemoMode ? nextRoutes : [...(await saveRoutes(this.routesFile, nextRoutes))];
    this.latestStatuses.delete(routeId);
    this.logger.info("Deleted route", { routeId });
  }

  /** Starts a route's live listener and optional history backfill. */
  async startRoute(routeId: string): Promise<RouteRuntimeStatus> {
    const route = this.requireRoute(routeId);
    if (this.activeHandles.has(routeId)) {
      return this.latestStatuses.get(routeId) ?? createStoppedStatus(routeId);
    }
    if (this.isDemoMode) {
      const demoStatus: RouteRuntimeStatus = {
        ...(this.latestStatuses.get(routeId) ?? createStoppedStatus(routeId)),
        state: "listening",
        updatedAtIso: new Date().toISOString(),
      };
      this.latestStatuses.set(routeId, demoStatus);
      this.logger.info("Started demo route", { routeId });
      return demoStatus;
    }

    const client = this.authService?.getClient();
    if (!client) throw new SessionError("Please log into Telegram before starting a route.");
    const gateway = createSharedRouteGateway({
      client,
      sourceChat: route.sourceChat,
      targetChat: route.targetChat,
      logger: this.logger,
    });
    await gateway.connect();

    const forwarder = new MessageForwarder({
      route,
      gateway,
      logger: this.logger,
      onStatusChange: (status) => this.latestStatuses.set(routeId, status),
    });
    await forwarder.initialize();
    const unsubscribe = gateway.subscribeToNewMessages((message) =>
      forwarder.handleIncomingMessage(message),
    );
    this.activeHandles.set(routeId, { forwarder, unsubscribe });
    if (route.shouldBackfillExisting) {
      void forwarder.runBackfill().catch((error: unknown) => {
        this.logger.error("Background backfill failed", { routeId, error });
      });
    }
    return forwarder.getStatus();
  }

  /** Stops a running route and flushes any pending album buffer. */
  async stopRoute(routeId: string): Promise<RouteRuntimeStatus> {
    const handle = this.activeHandles.get(routeId);
    if (handle) {
      handle.unsubscribe();
      await handle.forwarder.flush();
      this.activeHandles.delete(routeId);
    }
    const previous = this.latestStatuses.get(routeId) ?? createStoppedStatus(routeId);
    const stopped: RouteRuntimeStatus = { ...previous, state: "stopped", updatedAtIso: new Date().toISOString() };
    this.latestStatuses.set(routeId, stopped);
    return stopped;
  }

  /** Pauses a running route without dropping incoming updates. */
  pauseRoute(routeId: string): RouteRuntimeStatus {
    const handle = this.activeHandles.get(routeId);
    if (handle) {
      handle.forwarder.pause();
      return handle.forwarder.getStatus();
    }
    const next: RouteRuntimeStatus = {
      ...(this.latestStatuses.get(routeId) ?? createStoppedStatus(routeId)),
      state: "paused",
      updatedAtIso: new Date().toISOString(),
    };
    this.latestStatuses.set(routeId, next);
    return next;
  }

  /** Resumes a paused route and drains buffered messages. */
  async resumeRoute(routeId: string): Promise<RouteRuntimeStatus> {
    const handle = this.activeHandles.get(routeId);
    if (handle) {
      await handle.forwarder.resume();
      return handle.forwarder.getStatus();
    }
    return this.startRoute(routeId);
  }

  /** Deletes the saved checkpoint file for a route so backfill can restart cleanly. */
  async resetCheckpoint(routeId: string): Promise<void> {
    const route = this.requireRoute(routeId);
    await this.stopRoute(routeId);
    if (!this.isDemoMode) await rm(route.checkpointFile, { force: true });
    this.latestStatuses.set(routeId, createStoppedStatus(routeId));
    this.logger.info("Reset route checkpoint", { routeId });
  }

  /** Runs a last-N smoke test without altering checkpoints and refreshes card counters. */
  async testRoute(routeId: string, count: number, isDryRunOverride?: boolean): Promise<SmokeTestResult> {
    const route = this.requireRoute(routeId);
    const result = await runRouteSmokeTest({
      route,
      count,
      isDryRun: isDryRunOverride ?? route.isDryRun,
      isDemoMode: this.isDemoMode,
      client: this.authService?.getClient() ?? null,
      logger: this.logger,
    });
    if (!result.isDryRun) {
      const prev = this.latestStatuses.get(routeId) ?? createStoppedStatus(routeId);
      const latestId = result.selectedMessageIds[result.selectedMessageIds.length - 1] ?? prev.lastMessageId;
      this.latestStatuses.set(routeId, {
        ...prev,
        forwardedCount: prev.forwardedCount + result.forwardedCount,
        skippedCount: prev.skippedCount + result.skippedCount,
        lastMessageId: Math.max(prev.lastMessageId, latestId),
        updatedAtIso: new Date().toISOString(),
      });
    }
    return result;
  }

  /** Sends a harmless verification message directly to the route's target chat. */
  pingRouteTarget(routeId: string): Promise<{ readonly sent: boolean; readonly targetChat: string }> {
    const route = this.requireRoute(routeId);
    return sendTargetPing({
      route,
      isDemoMode: this.isDemoMode,
      client: this.authService?.getClient() ?? null,
      logger: this.logger,
    });
  }

  /** Stops all active routes cleanly during server shutdown. */
  async stopAll(): Promise<void> {
    for (const routeId of [...this.activeHandles.keys()]) {
      await this.stopRoute(routeId);
    }
  }

  private requireRoute(routeId: string): RouteConfig {
    const route = this.routes.find((entry) => entry.id === routeId);
    if (!route) throw new ConfigValidationError(`Route "${routeId}" not found`);
    return route;
  }
}
