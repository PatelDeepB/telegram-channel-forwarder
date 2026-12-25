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
  type AppConfig,
  type ForwardBatchOptions,
  type ForwardGateway,
  type MessageRecord,
} from "../src/types.js";

function createSilentLogger(): Logger {
  return {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
}

function createMessage(
  id: number,
  overrides: Partial<MessageRecord> = {},
): MessageRecord {
  return {
    id: toMessageId(id),
    groupedId: null,
    hasMedia: true,
    isServiceMessage: false,
    isNoForwards: false,
    dateEpochSeconds: 1_700_000_000 + id,
    previewText: `msg-${id}`,
    ...overrides,
  };
}

function createTestConfig(
  checkpointFile: string,
  overrides: Partial<AppConfig> = {},
): AppConfig {
  return {
    apiId: 123456,
    apiHash: "0123456789abcdef0123456789abcdef",
    sessionFile: ".telegram-session",
    logLevel: "info",
    sourceChat: "@source",
    targetChat: "@target",
    forwardMode: "forward",
    messageFilter: "all",
    shouldBackfillExisting: true,
    backfillStartMessageId: 0,
    backfillLimit: 0,
    forwardDelayMs: 0,
    backfillBatchSize: 2,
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

  constructor(
    history: readonly MessageRecord[],
    protectedIds: ReadonlySet<number> = new Set(),
  ) {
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
    return this.history
      .filter((message) => message.id > afterMessageId)
      .slice(0, batchSize);
  }

  async forwardBatch(options: ForwardBatchOptions): Promise<void> {
    if (options.messageIds.some((id) => this.protectedIds.has(id))) {
      throw new ContentProtectedError("Forwarding restricted");
    }
    this.forwardedCalls.push(options);
  }

  subscribeToNewMessages(): void {
    return undefined;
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
      config: createTestConfig(checkpointFile, { backfillBatchSize: 2 }),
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

  it("should skip protected batches without stopping backfill", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    const history = [createMessage(1), createMessage(2), createMessage(3)];
    const gateway = new FakeGateway(history, new Set([2]));
    const forwarder = new MessageForwarder({
      config: createTestConfig(checkpointFile, { forwardMode: "copy" }),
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

  it("should not send messages when DRY_RUN is enabled", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    const gateway = new FakeGateway([createMessage(1), createMessage(2)]);
    const forwarder = new MessageForwarder({
      config: createTestConfig(checkpointFile, { isDryRun: true }),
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
      assert.equal(gateway.forwardedCalls.length, 0);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should deduplicate live messages already processed", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    const gateway = new FakeGateway([]);
    const forwarder = new MessageForwarder({
      config: createTestConfig(checkpointFile, { backfillStartMessageId: 10 }),
      gateway,
      logger: createSilentLogger(),
      sleepMs: async () => undefined,
    });

    try {
      // Act
      await forwarder.initialize();
      await forwarder.handleIncomingMessage(createMessage(10));
      await forwarder.handleIncomingMessage(createMessage(11));
      await forwarder.flush();

      // Assert
      assert.deepEqual(
        gateway.forwardedCalls.map((call) => call.messageIds),
        [[11]],
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should defer live messages arriving during backfill so history is not skipped", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-fwd-"));
    const checkpointFile = path.join(tempDir, "checkpoint.json");
    let hasSentLiveDuringBackfill = false;
    const history = [createMessage(1), createMessage(2)];
    const gateway = new FakeGateway(history);
    const forwarder = new MessageForwarder({
      config: createTestConfig(checkpointFile, { backfillBatchSize: 1 }),
      gateway: {
        connect: () => gateway.connect(),
        disconnect: () => gateway.disconnect(),
        subscribeToNewMessages: () => gateway.subscribeToNewMessages(),
        fetchHistoryBatch: (afterId, batchSize) =>
          gateway.fetchHistoryBatch(afterId, batchSize),
        forwardBatch: async (options) => {
          if (!hasSentLiveDuringBackfill) {
            hasSentLiveDuringBackfill = true;
            await forwarder.handleIncomingMessage(createMessage(3));
          }
          await gateway.forwardBatch(options);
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
        gateway.forwardedCalls.map((call) => call.messageIds),
        [[1], [2], [3]],
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
