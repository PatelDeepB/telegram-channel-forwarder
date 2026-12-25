/**
 * Executes non-destructive last-N smoke tests (preview or real send)
 * and target-chat ping checks without modifying route checkpoints.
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
import type { MediaKind, MessageRecord, RouteConfig } from "./types.js";

/** Per-message diagnostic row shown inside the Dashboard Test Studio modal. */
export interface SmokeTestItem {
  readonly id: number;
  readonly mediaKind: MediaKind;
  readonly willForward: boolean;
  readonly skipReason: string | null;
  readonly dateEpochSeconds: number;
  readonly previewText: string;
}

/** Result returned by a smoke test invocation. */
export interface SmokeTestResult {
  readonly selectedMessageIds: readonly number[];
  readonly forwardedCount: number;
  readonly skippedCount: number;
  readonly isDryRun: boolean;
  readonly isSourceProtected: boolean;
  readonly items: readonly SmokeTestItem[];
}

async function fetchRecentMessages(options: {
  readonly route: RouteConfig;
  readonly count: number;
  readonly isDemoMode: boolean;
  readonly client: TelegramClient | null;
}): Promise<{ readonly messages: readonly MessageRecord[]; readonly isSourceProtected: boolean }> {
  if (options.isDemoMode) {
    return {
      messages: await createDemoGateway().fetchLatestMessages(options.count),
      isSourceProtected: false,
    };
  }
  if (!options.client) {
    throw new SessionError("Please log into Telegram first.");
  }
  const source = await resolveChatEntity(options.client, options.route.sourceChat);
  const isSourceProtected = isChannelProtected(source);
  const rawMessages = await options.client.getMessages(source, {
    limit: Math.min(options.count * 5, 100),
  });
  const messages = rawMessages
    .filter((message): message is Api.Message => message instanceof Api.Message)
    .map((message) => mapApiMessageToRecord(message, isSourceProtected))
    .sort((left, right) => left.id - right.id);
  return { messages, isSourceProtected };
}

function buildDiagnosticItems(
  recentMessages: readonly MessageRecord[],
  route: RouteConfig,
): {
  readonly selected: readonly MessageRecord[];
  readonly items: readonly SmokeTestItem[];
  readonly skippedCount: number;
} {
  const evaluated = recentMessages.map((message) => ({
    message,
    decision: evaluateRouteFilter(message, route.filter),
  }));
  const eligible = evaluated.filter((entry) => entry.decision.shouldForward);
  const skippedCount = evaluated.length - eligible.length;
  const items: SmokeTestItem[] = evaluated.slice(-10).reverse().map(({ message, decision }) => ({
    id: message.id,
    mediaKind: message.mediaKind,
    willForward: decision.shouldForward,
    skipReason: decision.skipReason,
    dateEpochSeconds: message.dateEpochSeconds,
    previewText: message.previewText.slice(0, 140),
  }));

  return {
    selected: eligible.map((entry) => entry.message),
    items,
    skippedCount,
  };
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
  const { messages, isSourceProtected } = await fetchRecentMessages(options);
  const { selected, items, skippedCount } = buildDiagnosticItems(messages, options.route);
  const chosen = selected.slice(-options.count);
  const selectedIds = chosen.map((msg) => msg.id);

  if (options.isDryRun || options.isDemoMode) {
    options.logger.info(
      options.isDryRun ? "DRY_RUN test completed" : "Demo test forwarded last messages",
      { routeId: options.route.id, messageIds: selectedIds, isSourceProtected },
    );
    return {
      selectedMessageIds: selectedIds,
      forwardedCount: options.isDryRun ? 0 : selectedIds.length,
      skippedCount,
      isDryRun: options.isDryRun,
      isSourceProtected,
      items,
    };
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

  let forwardedCount = 0;
  for (const batch of groupMessagesIntoBatches(chosen)) {
    const ids = batch.map((msg) => msg.id);
    try {
      await runWithFloodWaitRetry(
        () => gateway.forwardBatch({ messageIds: ids, mode: options.route.forwardMode }),
        { operationName: `dashboardTest:${options.route.id}`, logger: options.logger },
      );
      forwardedCount += ids.length;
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
    forwardedCount,
  });
  return {
    selectedMessageIds: selectedIds,
    forwardedCount,
    skippedCount,
    isDryRun: false,
    isSourceProtected,
    items,
  };
}

/** Sends a harmless 1-line verification message to verify target chat posting permissions. */
export async function sendTargetPing(options: {
  readonly route: RouteConfig;
  readonly isDemoMode: boolean;
  readonly client: TelegramClient | null;
  readonly logger: Logger;
}): Promise<{ readonly sent: boolean; readonly targetChat: string }> {
  const targetChat = String(options.route.targetChat);
  if (options.isDemoMode) {
    options.logger.info("Demo target ping simulated", { routeId: options.route.id, targetChat });
    return { sent: true, targetChat };
  }
  if (!options.client) {
    throw new SessionError("Please log into Telegram first.");
  }
  const target = await resolveChatEntity(options.client, options.route.targetChat);
  await options.client.sendMessage(target, {
    message: `Telegram Forwarder Studio test ping for route "${options.route.name}" (${new Date().toISOString()}).`,
  });
  options.logger.info("Sent test ping to target chat", { routeId: options.route.id, targetChat });
  return { sent: true, targetChat };
}
