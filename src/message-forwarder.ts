/**
 * Core orchestration service for history backfill and real-time message forwarding.
 * Serializes batch sends and persists checkpoints atomically to avoid duplicates.
 */

import {
  AlbumDebounceBuffer,
  groupMessagesIntoBatches,
  splitTrailingAlbum,
} from "./album-grouper.js";
import { loadCheckpoint, saveCheckpoint } from "./checkpoint-store.js";
import { ContentProtectedError } from "./errors.js";
import { runWithFloodWaitRetry } from "./flood-wait.js";
import type { Logger } from "./logger.js";
import { partitionEligibleMessages } from "./message-filter.js";
import type {
  AppConfig,
  ForwardGateway,
  MessageId,
  MessageRecord,
} from "./types.js";

/** Dependencies injected into MessageForwarder for testability. */
export interface MessageForwarderOptions {
  readonly config: AppConfig;
  readonly gateway: ForwardGateway;
  readonly logger: Logger;
  readonly sleepMs?: ((milliseconds: number) => Promise<void>) | undefined;
}

/** Counters reported after a history backfill run completes. */
export interface BackfillSummary {
  readonly forwardedCount: number;
  readonly skippedCount: number;
  readonly lastMessageId: number;
}

interface BatchOutcome {
  readonly forwardedCount: number;
  readonly skippedCount: number;
}

function defaultSleepMs(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/** Orchestrates backfill, album buffering, deduplication, and live forwarding. */
export class MessageForwarder {
  private readonly config: AppConfig;
  private readonly gateway: ForwardGateway;
  private readonly logger: Logger;
  private readonly sleepMs: (milliseconds: number) => Promise<void>;
  private readonly albumBuffer: AlbumDebounceBuffer;

  private lastProcessedMessageId = 0;
  private isBackfilling = false;
  private deferredLiveMessages: MessageRecord[] = [];
  private queueChain: Promise<void> = Promise.resolve();

  constructor(options: MessageForwarderOptions) {
    this.config = options.config;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.sleepMs = options.sleepMs ?? defaultSleepMs;
    this.albumBuffer = new AlbumDebounceBuffer(
      options.config.albumWaitMs,
      (batch) => this.enqueueBatch(batch),
    );
  }

  /** Loads persisted progress and returns the effective starting cursor. */
  async initialize(): Promise<number> {
    const checkpoint = await loadCheckpoint(this.config.checkpointFile);
    const savedId = checkpoint?.lastForwardedMessageId ?? 0;
    const effectiveId = Math.max(savedId, this.config.backfillStartMessageId);
    this.lastProcessedMessageId = effectiveId;
    this.logger.info("Initialized forwarder checkpoint", {
      savedCheckpointId: savedId,
      configuredStartId: this.config.backfillStartMessageId,
      effectiveCursorId: effectiveId,
      isDryRun: this.config.isDryRun,
      forwardMode: this.config.forwardMode,
      messageFilter: this.config.messageFilter,
    });
    return effectiveId;
  }

  /** Forwards existing history from oldest to newest starting after the checkpoint. */
  async runBackfill(): Promise<BackfillSummary> {
    this.isBackfilling = true;
    let forwardedCount = 0;
    let skippedCount = 0;
    let cursorMessageId = this.lastProcessedMessageId;

    try {
      while (!this.hasReachedBackfillLimit(forwardedCount)) {
        const rawBatch = await this.gateway.fetchHistoryBatch(
          cursorMessageId,
          this.config.backfillBatchSize,
        );
        if (rawBatch.length === 0) {
          break;
        }

        const pageResult = await this.processBackfillPage(rawBatch, forwardedCount);
        forwardedCount += pageResult.forwardedCount;
        skippedCount += pageResult.skippedCount;
        cursorMessageId = pageResult.nextCursorId ?? cursorMessageId;

        if (rawBatch.length < this.config.backfillBatchSize) {
          break;
        }
      }
    } finally {
      this.isBackfilling = false;
      await this.drainDeferredLiveMessages();
    }

    this.logger.info("Backfill pass finished", {
      forwardedCount,
      skippedCount,
      lastMessageId: this.lastProcessedMessageId,
    });
    return { forwardedCount, skippedCount, lastMessageId: this.lastProcessedMessageId };
  }

  /** Handles one live message event, deferring during backfill and grouping albums. */
  async handleIncomingMessage(message: MessageRecord): Promise<void> {
    if (this.isBackfilling) {
      this.deferredLiveMessages.push(message);
      return;
    }

    if (message.id <= this.lastProcessedMessageId) {
      this.logger.debug("Skipping already-processed live message", {
        messageId: message.id,
        lastProcessedMessageId: this.lastProcessedMessageId,
      });
      return;
    }

    if (message.groupedId !== null) {
      this.albumBuffer.add(message.groupedId, message);
      return;
    }

    await this.enqueueBatch([message]);
  }

  /** Flushes buffered live album messages and waits for queued sends to complete. */
  async flush(): Promise<void> {
    await this.albumBuffer.flushAll();
    await this.queueChain;
  }

  private async processBackfillPage(
    rawBatch: readonly MessageRecord[],
    forwardedSoFar: number,
  ): Promise<BatchOutcome & { readonly nextCursorId: number | null }> {
    const { processable, nextCursorOverride } = splitTrailingAlbum(
      rawBatch,
      this.config.backfillBatchSize,
    );
    let forwardedCount = 0;
    let skippedCount = 0;
    let nextCursorId: number | null = null;

    for (const batch of groupMessagesIntoBatches(processable)) {
      if (this.hasReachedBackfillLimit(forwardedSoFar + forwardedCount)) {
        break;
      }
      const outcome = await this.processBatch(batch);
      forwardedCount += outcome.forwardedCount;
      skippedCount += outcome.skippedCount;
      nextCursorId = batch[batch.length - 1]?.id ?? nextCursorId;
    }

    const canApplyOverride =
      nextCursorOverride !== null &&
      !this.hasReachedBackfillLimit(forwardedSoFar + forwardedCount);

    return {
      forwardedCount,
      skippedCount,
      nextCursorId: canApplyOverride ? nextCursorOverride : nextCursorId,
    };
  }

  private async drainDeferredLiveMessages(): Promise<void> {
    if (this.deferredLiveMessages.length === 0) {
      return;
    }
    const pending = [...this.deferredLiveMessages].sort(
      (left, right) => left.id - right.id,
    );
    this.deferredLiveMessages = [];

    for (const message of pending) {
      await this.handleIncomingMessage(message);
    }
  }

  private hasReachedBackfillLimit(forwardedCount: number): boolean {
    return this.config.backfillLimit > 0 && forwardedCount >= this.config.backfillLimit;
  }

  private enqueueBatch(batch: readonly MessageRecord[]): Promise<void> {
    this.queueChain = this.queueChain.then(async () => {
      await this.processBatch(batch);
    });
    return this.queueChain;
  }

  private async processBatch(
    batch: readonly MessageRecord[],
  ): Promise<BatchOutcome> {
    const { eligible, skipped } = partitionEligibleMessages(
      batch,
      this.lastProcessedMessageId,
      this.config.messageFilter,
    );
    for (const entry of skipped) {
      this.logSkippedMessage(entry.message, entry.reason);
    }

    const lastMessage = batch[batch.length - 1];
    const forwardedCount =
      eligible.length > 0
        ? await this.sendEligibleBatch(eligible.map((msg) => msg.id))
        : 0;

    if (lastMessage && lastMessage.id > this.lastProcessedMessageId) {
      await this.recordProgress(lastMessage.id);
    }
    if (!this.config.isDryRun && this.config.forwardDelayMs > 0 && forwardedCount > 0) {
      await this.sleepMs(this.config.forwardDelayMs);
    }
    return { forwardedCount, skippedCount: skipped.length };
  }

  private async sendEligibleBatch(
    messageIds: readonly MessageId[],
  ): Promise<number> {
    if (this.config.isDryRun) {
      this.logger.info("DRY_RUN enabled: would forward message batch", {
        messageIds,
        mode: this.config.forwardMode,
      });
      return messageIds.length;
    }

    try {
      await runWithFloodWaitRetry(
        () => this.gateway.forwardBatch({ messageIds, mode: this.config.forwardMode }),
        { operationName: "forwardBatch", logger: this.logger, sleepMs: this.sleepMs },
      );
      this.logger.info("Forwarded message batch", {
        messageIds,
        count: messageIds.length,
        mode: this.config.forwardMode,
      });
      return messageIds.length;
    } catch (error) {
      if (error instanceof ContentProtectedError) {
        this.logger.warn(
          "Skipped batch because Telegram restricts forwarding for this chat or message",
          { messageIds },
        );
        return 0;
      }
      throw error;
    }
  }

  private async recordProgress(messageId: MessageId): Promise<void> {
    this.lastProcessedMessageId = messageId;
    if (this.config.isDryRun) {
      return;
    }
    await saveCheckpoint(this.config.checkpointFile, messageId);
  }

  private logSkippedMessage(message: MessageRecord, skipReason: string): void {
    const context = { messageId: message.id, skipReason, hasMedia: message.hasMedia };
    if (skipReason === "content_protected") {
      this.logger.warn("Skipped content-protected message", context);
      return;
    }
    this.logger.debug("Skipped message due to filter", context);
  }
}
