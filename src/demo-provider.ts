/**
 * Isolated public-channel demo provider used by `npm run dashboard:demo`.
 * Never reads `.env`, `.telegram-session`, or any personal Telegram account.
 */

import type { AuthStatusView } from "./auth-session-service.js";
import type { LogBuffer } from "./log-buffer.js";
import { toMessageId, type ChatSummary, type ForwardGateway, type MessageRecord, type RouteConfig } from "./types.js";

/** Public Telegram channels used exclusively for safe open-source demos. */
export const DEMO_CHATS: readonly ChatSummary[] = [
  { id: "me", title: "Saved Messages (Your Cloud)", username: "me", kind: "user" },
  { id: "-1001005640892", title: "Telegram News", username: "@telegram", kind: "channel" },
  { id: "-1001006503122", title: "Pavel Durov", username: "@durov", kind: "channel" },
  { id: "-1001000000001", title: "Open Source Digest (Demo)", username: "@opensource_demo", kind: "group" },
  { id: "93372553", title: "BotFather", username: "@BotFather", kind: "bot" },
];

/** Default demo routes referencing only public example channels. */
export const DEMO_INITIAL_ROUTES: readonly RouteConfig[] = [
  {
    id: "telegram-news-to-saved",
    name: "Telegram News to Saved",
    enabled: true,
    sourceChat: "@telegram",
    targetChat: "me",
    forwardMode: "forward",
    filter: {
      includeText: true,
      includeMediaTypes: ["photo", "video"],
      includeKeywords: [],
      excludeKeywords: ["sponsored"],
      skipForwarded: false,
    },
    shouldBackfillExisting: false,
    backfillStartMessageId: 0,
    backfillLimit: 50,
    forwardDelayMs: 1500,
    backfillBatchSize: 50,
    maxBatchSize: 10,
    albumWaitMs: 1200,
    checkpointFile: "state/checkpoints/telegram-news-to-saved.json",
    isDryRun: false,
  },
  {
    id: "durov-clean-copy",
    name: "Durov Posts (Clean Copy)",
    enabled: true,
    sourceChat: "@durov",
    targetChat: "@opensource_demo",
    forwardMode: "copy",
    filter: {
      includeText: true,
      includeMediaTypes: [],
      includeKeywords: [],
      excludeKeywords: [],
      skipForwarded: true,
    },
    shouldBackfillExisting: false,
    backfillStartMessageId: 0,
    backfillLimit: 0,
    forwardDelayMs: 2000,
    backfillBatchSize: 50,
    maxBatchSize: 10,
    albumWaitMs: 1200,
    checkpointFile: "state/checkpoints/durov-clean-copy.json",
    isDryRun: true,
  },
];

/** Demo auth status showing a connected public-channel sandbox. */
export function getDemoAuthStatus(): AuthStatusView {
  return {
    isDemoMode: true,
    apiConfigured: true,
    apiIdPreview: "demo***",
    isLoggedIn: true,
    accountLabel: "@demo_user (Sandbox)",
    hasPendingCode: false,
    requiresPassword: false,
  };
}

/** Seeds realistic sample activity logs so demo screenshots look alive. */
export function seedDemoLogs(logBuffer: LogBuffer): void {
  const now = Date.now();
  logBuffer.push({
    level: "INFO",
    timestamp: new Date(now - 90_000).toISOString(),
    message: "Connected demo sandbox with public channels (@telegram, @durov)",
    context: { mode: "demo" },
  });
  logBuffer.push({
    level: "INFO",
    timestamp: new Date(now - 60_000).toISOString(),
    message: "Initialized route checkpoint",
    context: { routeId: "telegram-news-to-saved", savedCheckpointId: 410, isDryRun: false },
  });
  logBuffer.push({
    level: "INFO",
    timestamp: new Date(now - 35_000).toISOString(),
    message: "Forwarded batch",
    context: { routeId: "telegram-news-to-saved", messageIds: [411, 412], count: 2 },
  });
  logBuffer.push({
    level: "INFO",
    timestamp: new Date(now - 12_000).toISOString(),
    message: "DRY_RUN: would forward batch",
    context: { routeId: "durov-clean-copy", messageIds: [298] },
  });
}

/** Creates an in-memory demo gateway simulating public channel history and forwards. */
export function createDemoGateway(): ForwardGateway & {
  fetchLatestMessages(limit: number): Promise<readonly MessageRecord[]>;
} {
  const sampleMessages: readonly MessageRecord[] = [
    {
      id: toMessageId(411),
      groupedId: null,
      hasMedia: true,
      mediaKind: "photo",
      isServiceMessage: false,
      isNoForwards: false,
      isForwarded: false,
      dateEpochSeconds: Math.floor(Date.now() / 1000) - 3600,
      previewText: "Telegram feature release announcement",
    },
    {
      id: toMessageId(412),
      groupedId: null,
      hasMedia: true,
      mediaKind: "video",
      isServiceMessage: false,
      isNoForwards: false,
      isForwarded: false,
      dateEpochSeconds: Math.floor(Date.now() / 1000) - 1800,
      previewText: "Public channel demo walkthrough clip",
    },
  ];

  return {
    connect: async () => undefined,
    disconnect: async () => undefined,
    fetchHistoryBatch: async () => [],
    fetchLatestMessages: async (limit) => sampleMessages.slice(-limit),
    forwardBatch: async () => undefined,
    subscribeToNewMessages: () => () => undefined,
  };
}
