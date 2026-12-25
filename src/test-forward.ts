/**
 * One-shot smoke-test CLI that forwards the latest N messages (default 2)
 * without modifying the persistent backfill checkpoint.
 */

import { pathToFileURL } from "node:url";

import { groupMessagesIntoBatches } from "./album-grouper.js";
import { loadDotEnvIfPresent, parseAppConfig } from "./config.js";
import { ConfigValidationError, ContentProtectedError } from "./errors.js";
import { runWithFloodWaitRetry } from "./flood-wait.js";
import { createLogger } from "./logger.js";
import { shouldForwardMessage } from "./message-filter.js";
import { TeleprotoForwardGateway } from "./telegram-gateway.js";

const DEFAULT_TEST_COUNT = 2;
const MAX_TEST_COUNT = 20;
const EXTRA_SCAN_MULTIPLIER = 5;
const MAX_SCAN_LIMIT = 100;

/** Parsed CLI flags for the `test-forward` command. */
export interface TestForwardArgs {
  readonly count: number;
  readonly isDryRunFlag: boolean;
}

/** Parses optional message count and `--dry-run` flag for smoke testing. */
export function parseTestForwardArgs(
  rawArgs: readonly string[],
): TestForwardArgs {
  let isDryRunFlag = false;
  let parsedCount: number | null = null;

  for (const arg of rawArgs) {
    if (arg === "--dry-run") {
      isDryRunFlag = true;
      continue;
    }
    if (!/^\d+$/.test(arg)) {
      throw new ConfigValidationError(
        `Invalid argument "${arg}". Usage: npm run test-forward -- [count] [--dry-run]`,
      );
    }
    const countValue = Number.parseInt(arg, 10);
    if (countValue < 1 || countValue > MAX_TEST_COUNT) {
      throw new ConfigValidationError(
        `Test count must be between 1 and ${MAX_TEST_COUNT}, received ${countValue}`,
      );
    }
    parsedCount = countValue;
  }

  return {
    count: parsedCount ?? DEFAULT_TEST_COUNT,
    isDryRunFlag,
  };
}

async function runTestForward(): Promise<void> {
  const args = parseTestForwardArgs(process.argv.slice(2));
  loadDotEnvIfPresent();
  const baseConfig = parseAppConfig(process.env);
  const config = args.isDryRunFlag ? { ...baseConfig, isDryRun: true } : baseConfig;
  const logger = createLogger(config.logLevel);
  const gateway = new TeleprotoForwardGateway(config, logger);

  await gateway.connect();
  try {
    const scanLimit = Math.min(args.count * EXTRA_SCAN_MULTIPLIER, MAX_SCAN_LIMIT);
    const recentMessages = await gateway.fetchLatestMessages(scanLimit);
    const eligibleMessages = recentMessages.filter(
      (message) => shouldForwardMessage(message, config.messageFilter).shouldForward,
    );
    const selectedMessages = eligibleMessages.slice(-args.count);

    if (selectedMessages.length === 0) {
      logger.warn("No forwardable recent messages matched current filter", {
        scannedCount: recentMessages.length,
        messageFilter: config.messageFilter,
      });
      return;
    }

    const batches = groupMessagesIntoBatches(selectedMessages);
    for (const batch of batches) {
      const messageIds = batch.map((message) => message.id);
      if (config.isDryRun) {
        logger.info("DRY_RUN: would forward recent test batch", {
          messageIds,
          mode: config.forwardMode,
        });
        continue;
      }

      try {
        await runWithFloodWaitRetry(
          () => gateway.forwardBatch({ messageIds, mode: config.forwardMode }),
          { operationName: "testForwardBatch", logger },
        );
        logger.info("Forwarded recent test batch", {
          messageIds,
          count: messageIds.length,
          mode: config.forwardMode,
        });
      } catch (error) {
        if (error instanceof ContentProtectedError) {
          logger.warn("Telegram blocked forwarding for test batch", { messageIds });
          continue;
        }
        throw error;
      }
    }

    logger.info("Test forward finished (checkpoint unchanged)", {
      requestedCount: args.count,
      selectedMessageIds: selectedMessages.map((message) => message.id),
      isDryRun: config.isDryRun,
    });
  } finally {
    await gateway.disconnect();
  }
}

const isExecutedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isExecutedDirectly) {
  runTestForward().catch((error: unknown) => {
    process.stderr.write(
      `Test forward failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
