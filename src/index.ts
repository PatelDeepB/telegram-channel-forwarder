/**
 * Main headless entrypoint running multi-route rules from `data/routes.json`,
 * or falling back to a single route loaded from `.env`.
 */

import { loadDotEnvIfPresent, parseAppConfig, parseAuthConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { MessageForwarder } from "./message-forwarder.js";
import { createRouteFromAppConfig, loadRoutes } from "./routes-store.js";
import { createAuthorizedClient, createSharedRouteGateway } from "./telegram-gateway.js";
import type { RouteConfig } from "./types.js";

function registerShutdownHandlers(onShutdown: () => Promise<void>): void {
  let isShuttingDown = false;
  const triggerShutdown = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    void onShutdown()
      .catch((error: unknown) => {
        process.stderr.write(
          `Shutdown error on ${signal}: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      })
      .finally(() => {
        process.exit(process.exitCode ?? 0);
      });
  };
  process.once("SIGINT", () => triggerShutdown("SIGINT"));
  process.once("SIGTERM", () => triggerShutdown("SIGTERM"));
}

async function resolveActiveRoutes(): Promise<readonly RouteConfig[]> {
  const routesFile = process.env["ROUTES_FILE"]?.trim() || "data/routes.json";
  const configuredRoutes = await loadRoutes(routesFile);
  if (configuredRoutes.length > 0) {
    return configuredRoutes.filter((route) => route.enabled);
  }
  const appConfig = parseAppConfig(process.env);
  return [createRouteFromAppConfig(appConfig)];
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const authConfig = parseAuthConfig(process.env);
  const logger = createLogger(authConfig.logLevel);
  const routes = await resolveActiveRoutes();

  if (routes.length === 0) {
    logger.warn("No enabled routes found. Add or enable a route via the dashboard or data/routes.json.");
    return;
  }

  const client = await createAuthorizedClient(authConfig);
  const forwarders: MessageForwarder[] = [];
  const unsubscribeFns: (() => void)[] = [];

  registerShutdownHandlers(async () => {
    logger.info("Shutting down gracefully");
    for (const unsubscribe of unsubscribeFns) {
      unsubscribe();
    }
    await Promise.all(forwarders.map((forwarder) => forwarder.flush()));
    await client.disconnect();
  });

  for (const route of routes) {
    const gateway = createSharedRouteGateway({
      client,
      sourceChat: route.sourceChat,
      targetChat: route.targetChat,
      logger,
    });
    await gateway.connect();

    const forwarder = new MessageForwarder({ route, gateway, logger });
    await forwarder.initialize();
    unsubscribeFns.push(gateway.subscribeToNewMessages((message) => forwarder.handleIncomingMessage(message)));
    forwarders.push(forwarder);

    if (route.shouldBackfillExisting) {
      logger.info("Starting route backfill", { routeId: route.id });
      await forwarder.runBackfill();
    }
  }

  logger.info("All enabled routes are listening. Press Ctrl+C to stop.", {
    routeCount: routes.length,
  });
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Fatal startup error: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
