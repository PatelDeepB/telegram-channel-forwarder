/**
 * Main entrypoint starting the Telegram channel forwarder service.
 */

import { loadDotEnvIfPresent, parseAppConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { MessageForwarder } from "./message-forwarder.js";
import { TeleprotoForwardGateway } from "./telegram-gateway.js";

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

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = parseAppConfig(process.env);
  const logger = createLogger(config.logLevel);
  const gateway = new TeleprotoForwardGateway(config, logger);
  const forwarder = new MessageForwarder({ config, gateway, logger });

  registerShutdownHandlers(async () => {
    logger.info("Shutting down gracefully");
    await forwarder.flush();
    await gateway.disconnect();
  });

  await gateway.connect();
  await forwarder.initialize();

  // Subscribe before backfill finishes so live arrivals are caught cleanly
  // while checkpoint deduplication prevents duplicating overlapping messages.
  gateway.subscribeToNewMessages((message) =>
    forwarder.handleIncomingMessage(message),
  );

  if (config.shouldBackfillExisting) {
    logger.info("Starting history backfill before live steady-state");
    await forwarder.runBackfill();
  }

  logger.info("Listening for new messages. Press Ctrl+C to stop.");
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Fatal startup error: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
