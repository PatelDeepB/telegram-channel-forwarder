/**
 * Entrypoint launching the local web Dashboard (`npm run dashboard` or `--demo`).
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { AuthSessionService } from "./auth-session-service.js";
import { loadDotEnvIfPresent, parseDashboardConfig } from "./config.js";
import { createDashboardServer } from "./dashboard-http.js";
import { seedDemoLogs } from "./demo-provider.js";
import { LogBuffer } from "./log-buffer.js";
import { createLogger } from "./logger.js";
import { RouteManager } from "./route-manager.js";

function resolvePublicDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(currentFile), "..", "public");
}

async function startDashboard(): Promise<void> {
  const isDemoMode = process.argv.includes("--demo") || process.env["DASHBOARD_DEMO"] === "true";
  if (!isDemoMode) {
    loadDotEnvIfPresent();
  }
  const config = parseDashboardConfig(process.env);
  const logBuffer = new LogBuffer(250);
  const logger = createLogger(config.logLevel, (entry) => logBuffer.push(entry));

  const authService = isDemoMode
    ? null
    : new AuthSessionService({
        envFile: config.envFile,
        sessionFile: config.sessionFile,
        apiId: config.apiId,
        apiHash: config.apiHash,
        logger,
      });

  if (isDemoMode) {
    seedDemoLogs(logBuffer);
  } else if (authService) {
    await authService.restoreExistingSession();
  }

  const routeManager = new RouteManager({
    routesFile: config.routesFile,
    authService,
    logger,
    isDemoMode,
  });
  await routeManager.initialize();

  const server = createDashboardServer({
    publicDir: resolvePublicDir(),
    routeManager,
    authService,
    logBuffer,
    isDemoMode,
  });

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.host, resolve);
  });

  logger.info("Telegram Forwarder Dashboard is running", {
    url: `http://${config.host}:${config.port}`,
    isDemoMode,
  });

  const shutdown = async (): Promise<void> => {
    logger.info("Stopping Dashboard server");
    await routeManager.stopAll();
    if (authService) {
      await authService.disconnect();
    }
    server.close(() => process.exit(0));
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

startDashboard().catch((error: unknown) => {
  process.stderr.write(
    `Dashboard startup failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
