import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { ContentProtectedError } from "../src/errors.js";
import type { Logger } from "../src/logger.js";
import { MessageForwarder } from "../src/message-forwarder.js";
import {
  toMessageId,
  type ForwardBatchOptions,
  type ForwardGateway,
  type MessageRecord,
  type RouteConfig,
} from "../src/types.js";

function createSilentLogger(): Logger {
  return {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
}

function createMessage(id: number, overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: toMessageId(id),
    groupedId: null,
    hasMedia: true,
    mediaKind: "photo",
    isServiceMessage: false,
    isNoForwards: false,
    isForwarded: false,
    dateEpochSeconds: 1_700_000_000 + id,
    previewText: `msg-${id}`,
    ...overrides,
  };
}

function createTestRoute(
  checkpointFile: string,
  overrides: Partial<RouteConfig> = {},
): RouteConfig {
  return {
    id: "test-route",
    name: "Test Route",
    enabled: true,
    sourceChat: "@source",
    targetChat: "@target",
    forwardMode: "forward",
    filter: {
      includeText: true,
      includeMediaTypes: [],
      includeKeywords: [],
      excludeKeywords: [],
      skipForwarded: false,
    },
    shouldBackfillExisting: true,
    backfillStartMessageId: 0,
    backfillLimit: 0,
    forwardDelayMs: 0,
    backfillBatchSize: 2,
    maxBatchSize: 1,
    albumWaitMs: 100,
    checkpointFile,
    isDryRun: false,
    ...overrides,
  };
}

class FakeGateway implements ForwardGateway {
  readonly forwardedCalls: ForwardBatchOptions[] = [];
  private readonly history: readonly MessageRecord[];
  private readonly protectedIds: ReadonlySet<number>;

  constructor(history: readonly MessageRecord[], protectedIds: ReadonlySet<number> = new Set()) {
    this.history = history;
    this.protectedIds = protectedIds;
  }

  async connect(): Promise<void> {
    return undefined;
  }

  async disconnect(): Promise<void> {
    return undefined;
  }

  async fetchHistoryBatch(
    afterMessageId: number,
    batchSize: number,
  ): Promise<readonly MessageRecord[]> {
    return this.history.filter((message) => message.id > afterMessageId).slice(0, batchSize);
  }

  async forwardBatch(options: ForwardBatchOptions): Promise<void> {
    if (options.messageIds.some((id) => this.protectedIds.has(id))) {
      throw new ContentProtectedError("Forwarding restricted");
    }
    this.forwardedCalls.push(options);
  }

  subscribeToNewMessages(): () => void {
    return () => undefined;
  }
}

describe("MessageForwarder", () => {
  it("should backfill albums intact across page boundaries", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    const history = [
      createMessage(1, { groupedId: null }),
      createMessage(2, { groupedId: "album-1" }),
      createMessage(3, { groupedId: "album-1" }),
    ];
    const gateway = new FakeGateway(history);
    const forwarder = new MessageForwarder({
      route: createTestRoute(checkpointFile, { backfillBatchSize: 2 }),
      gateway,
      logger: createSilentLogger(),
      sleepMs: async () => undefined,
    });

    try {
      // Act
      await forwarder.initialize();
      const summary = await forwarder.runBackfill();

      // Assert
      assert.equal(summary.forwardedCount, 3);
      assert.deepEqual(
        gateway.forwardedCalls.map((call) => call.messageIds),
        [[1], [2, 3]],
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should pack consecutive single messages during backfill", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    const history = [createMessage(1), createMessage(2), createMessage(3)];
    const gateway = new FakeGateway(history);
    const forwarder = new MessageForwarder({
      route: createTestRoute(checkpointFile, { backfillBatchSize: 10, maxBatchSize: 10 }),
      gateway,
      logger: createSilentLogger(),
      sleepMs: async () => undefined,
    });

    try {
      // Act
      await forwarder.initialize();
      await forwarder.runBackfill();

      // Assert
      assert.deepEqual(
        gateway.forwardedCalls.map((call) => call.messageIds),
        [[1, 2, 3]],
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should retry FloodWait errors on fetchHistoryBatch", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    let fetchAttempts = 0;
    const baseGateway = new FakeGateway([createMessage(1)]);
    const forwarder = new MessageForwarder({
      route: createTestRoute(checkpointFile),
      gateway: {
        connect: () => baseGateway.connect(),
        disconnect: () => baseGateway.disconnect(),
        subscribeToNewMessages: () => baseGateway.subscribeToNewMessages(),
        forwardBatch: (options) => baseGateway.forwardBatch(options),
        fetchHistoryBatch: async (afterId, batchSize) => {
          fetchAttempts += 1;
          if (fetchAttempts === 1) {
            throw { seconds: 1, errorMessage: "FLOOD_WAIT_1" };
          }
          return baseGateway.fetchHistoryBatch(afterId, batchSize);
        },
      },
      logger: createSilentLogger(),
      sleepMs: async () => undefined,
    });

    try {
      // Act
      await forwarder.initialize();
      const summary = await forwarder.runBackfill();

      // Assert
      assert.equal(fetchAttempts, 2);
      assert.equal(summary.forwardedCount, 1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should skip protected batches without stopping backfill", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    const gateway = new FakeGateway([createMessage(1), createMessage(2), createMessage(3)], new Set([2]));
    const forwarder = new MessageForwarder({
      route: createTestRoute(checkpointFile, { forwardMode: "copy" }),
      gateway,
      logger: createSilentLogger(),
      sleepMs: async () => undefined,
    });

    try {
      // Act
      await forwarder.initialize();
      const summary = await forwarder.runBackfill();

      // Assert
      assert.equal(summary.forwardedCount, 2);
      assert.deepEqual(gateway.forwardedCalls, [
        { messageIds: [1], mode: "copy" },
        { messageIds: [3], mode: "copy" },
      ]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should defer live messages arriving during backfill so history is not skipped", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    let hasSentLive = false;
    const baseGateway = new FakeGateway([createMessage(1), createMessage(2)]);
    const forwarder = new MessageForwarder({
      route: createTestRoute(checkpointFile, { backfillBatchSize: 1 }),
      gateway: {
        connect: () => baseGateway.connect(),
        disconnect: () => baseGateway.disconnect(),
        subscribeToNewMessages: () => baseGateway.subscribeToNewMessages(),
        fetchHistoryBatch: (afterId, batchSize) => baseGateway.fetchHistoryBatch(afterId, batchSize),
        forwardBatch: async (options) => {
          if (!hasSentLive) {
            hasSentLive = true;
            await forwarder.handleIncomingMessage(createMessage(3));
          }
          await baseGateway.forwardBatch(options);
        },
      },
      logger: createSilentLogger(),
      sleepMs: async () => undefined,
    });

    try {
      // Act
      await forwarder.initialize();
      await forwarder.runBackfill();
      await forwarder.flush();

      // Assert
      assert.deepEqual(
        baseGateway.forwardedCalls.map((call) => call.messageIds),
        [[1], [2], [3]],
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
