/**
 * Executes a non-destructive last-N smoke test for a route without touching checkpoints.
 */

import { Api, type TelegramClient } from "teleproto";

import { groupMessagesIntoBatches } from "./album-grouper.js";
import { createDemoGateway } from "./demo-provider.js";
import { ContentProtectedError, SessionError } from "./errors.js";
import { runWithFloodWaitRetry } from "./flood-wait.js";
import type { Logger } from "./logger.js";
import { evaluateRouteFilter } from "./message-filter.js";
import { createSharedRouteGateway, resolveChatEntity } from "./telegram-gateway.js";
import { isChannelProtected, mapApiMessageToRecord } from "./telegram-mappers.js";
import type { MessageRecord, RouteConfig } from "./types.js";

/** Result returned by a smoke test invocation. */
export interface SmokeTestResult {
  readonly selectedMessageIds: readonly number[];
  readonly isDryRun: boolean;
}

async function fetchRecentMessages(options: {
  readonly route: RouteConfig;
  readonly count: number;
  readonly isDemoMode: boolean;
  readonly client: TelegramClient | null;
}): Promise<readonly MessageRecord[]> {
  if (options.isDemoMode) {
    return createDemoGateway().fetchLatestMessages(options.count);
  }
  if (!options.client) {
    throw new SessionError("Please log into Telegram first.");
  }
  const source = await resolveChatEntity(options.client, options.route.sourceChat);
  const isProtected = isChannelProtected(source);
  const messages = await options.client.getMessages(source, {
    limit: Math.min(options.count * 5, 100),
  });
  return messages
    .filter((message): message is Api.Message => message instanceof Api.Message)
    .map((message) => mapApiMessageToRecord(message, isProtected))
    .sort((left, right) => left.id - right.id);
}

/** Runs a last-N smoke test against live Telegram or the public demo gateway. */
export async function runRouteSmokeTest(options: {
  readonly route: RouteConfig;
  readonly count: number;
  readonly isDryRun: boolean;
  readonly isDemoMode: boolean;
  readonly client: TelegramClient | null;
  readonly logger: Logger;
}): Promise<SmokeTestResult> {
  const recentMessages = await fetchRecentMessages(options);
  const selected = recentMessages
    .filter((msg) => evaluateRouteFilter(msg, options.route.filter).shouldForward)
    .slice(-options.count);
  const selectedIds = selected.map((msg) => msg.id);

  if (options.isDryRun || options.isDemoMode) {
    options.logger.info(
      options.isDryRun ? "DRY_RUN test completed" : "Demo test forwarded last messages",
      { routeId: options.route.id, messageIds: selectedIds },
    );
    return { selectedMessageIds: selectedIds, isDryRun: options.isDryRun };
  }

  if (!options.client) {
    throw new SessionError("Please log into Telegram first.");
  }
  const gateway = createSharedRouteGateway({
    client: options.client,
    sourceChat: options.route.sourceChat,
    targetChat: options.route.targetChat,
    logger: options.logger,
  });
  await gateway.connect();

  for (const batch of groupMessagesIntoBatches(selected)) {
    const ids = batch.map((msg) => msg.id);
    try {
      await runWithFloodWaitRetry(
        () => gateway.forwardBatch({ messageIds: ids, mode: options.route.forwardMode }),
        { operationName: `dashboardTest:${options.route.id}`, logger: options.logger },
      );
    } catch (error) {
      if (error instanceof ContentProtectedError) {
        options.logger.warn("Skipped content-protected test batch", {
          routeId: options.route.id,
          messageIds: ids,
        });
        continue;
      }
      throw error;
    }
  }

  options.logger.info("Smoke test forwarded recent messages", {
    routeId: options.route.id,
    messageIds: selectedIds,
  });
  return { selectedMessageIds: selectedIds, isDryRun: false };
}
