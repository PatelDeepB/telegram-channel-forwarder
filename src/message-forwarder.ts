/**
 * Core orchestration service for history backfill and real-time forwarding of a route.
 * Serializes sends, retries FloodWait on fetches and forwards, and persists checkpoints atomically.
 */

import {
  AlbumDebounceBuffer,
  groupMessagesIntoBatches,
  packForwardChunks,
  splitTrailingAlbum,
} from "./album-grouper.js";
import { loadCheckpoint, saveCheckpoint } from "./checkpoint-store.js";
import { ContentProtectedError } from "./errors.js";
import { runWithFloodWaitRetry } from "./flood-wait.js";
import type { Logger } from "./logger.js";
import { partitionEligibleMessages } from "./message-filter.js";
import type {
  ForwardGateway,
  MessageId,
  MessageRecord,
  RouteConfig,
  RouteRuntimeStatus,
} from "./types.js";

/** Dependencies injected into MessageForwarder for testability. */
export interface MessageForwarderOptions {
  readonly route: RouteConfig;
  readonly gateway: ForwardGateway;
  readonly logger: Logger;
  readonly sleepMs?: ((milliseconds: number) => Promise<void>) | undefined;
  readonly onStatusChange?: ((status: RouteRuntimeStatus) => void) | undefined;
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

const defaultSleepMs = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Orchestrates backfill, album buffering, batch packing, and live forwarding for one route. */
export class MessageForwarder {
  private readonly route: RouteConfig;
  private readonly gateway: ForwardGateway;
  private readonly logger: Logger;
  private readonly sleepMs: (milliseconds: number) => Promise<void>;
  private readonly onStatusChange: (status: RouteRuntimeStatus) => void;
  private readonly albumBuffer: AlbumDebounceBuffer;

  private lastProcessedMessageId = 0;
  private totalForwarded = 0;
  private totalSkipped = 0;
  private currentState: RouteRuntimeStatus["state"] = "stopped";
  private lastError: string | null = null;
  private isBackfilling = false;
  private isPaused = false;
  private deferredLiveMessages: MessageRecord[] = [];
  private queueChain: Promise<void> = Promise.resolve();

  constructor(options: MessageForwarderOptions) {
    this.route = options.route;
    this.gateway = options.gateway;
    this.logger = options.logger;
    this.sleepMs = options.sleepMs ?? defaultSleepMs;
    this.onStatusChange = options.onStatusChange ?? (() => undefined);
    this.albumBuffer = new AlbumDebounceBuffer({
      waitMs: options.route.albumWaitMs,
      onFlush: (batch) => this.enqueueBatch(batch),
      onError: (error, groupedId) => this.handleAlbumFlushError(error, groupedId),
    });
  }

  /** Returns the current live status snapshot for dashboard display. */
  getStatus(): RouteRuntimeStatus {
    return {
      routeId: this.route.id,
      state: this.currentState,
      forwardedCount: this.totalForwarded,
      skippedCount: this.totalSkipped,
      lastMessageId: this.lastProcessedMessageId,
      lastError: this.lastError,
      updatedAtIso: new Date().toISOString(),
    };
  }

  /** Loads persisted progress and verifies source/target chat bindings. */
  async initialize(): Promise<number> {
    this.setState("starting");
    const checkpoint = await loadCheckpoint(this.route.checkpointFile, {
      sourceChat: String(this.route.sourceChat),
      targetChat: String(this.route.targetChat),
    });
    const savedId = checkpoint?.lastForwardedMessageId ?? 0;
    const effectiveId = Math.max(savedId, this.route.backfillStartMessageId);
    this.lastProcessedMessageId = effectiveId;
    this.logger.info("Initialized route checkpoint", {
      routeId: this.route.id,
      savedCheckpointId: savedId,
      effectiveCursorId: effectiveId,
      isDryRun: this.route.isDryRun,
    });
    this.setState("listening");
    return effectiveId;
  }

  /** Pauses live forwarding; messages arriving while paused are buffered in order. */
  pause(): void {
    this.isPaused = true;
    this.setState("paused");
  }

  /** Resumes live forwarding and drains any messages buffered while paused. */
  async resume(): Promise<void> {
    this.isPaused = false;
    this.setState(this.isBackfilling ? "backfilling" : "listening");
    await this.drainDeferredLiveMessages();
  }

  /** Forwards existing history oldest-to-newest with FloodWait retries and batch packing. */
  async runBackfill(): Promise<BackfillSummary> {
    this.isBackfilling = true;
    this.setState("backfilling");
    let forwardedCount = 0;
    let skippedCount = 0;
    let cursorMessageId = this.lastProcessedMessageId;
    try {
      while (!this.hasReachedBackfillLimit(forwardedCount) && !this.isPaused) {
        const rawBatch = await runWithFloodWaitRetry(
          () => this.gateway.fetchHistoryBatch(cursorMessageId, this.route.backfillBatchSize),
          { operationName: `fetchHistoryBatch:${this.route.id}`, logger: this.logger, sleepMs: this.sleepMs },
        );
        if (rawBatch.length === 0) break;
        const pageResult = await this.processBackfillPage(rawBatch, forwardedCount);
        forwardedCount += pageResult.forwardedCount;
        skippedCount += pageResult.skippedCount;
        cursorMessageId = pageResult.nextCursorId ?? cursorMessageId;
        if (rawBatch.length < this.route.backfillBatchSize) break;
      }
    } finally {
      this.isBackfilling = false;
      if (!this.isPaused) {
        this.setState("listening");
        await this.drainDeferredLiveMessages();
      }
    }
    this.logger.info("Backfill pass finished", { routeId: this.route.id, forwardedCount, skippedCount, lastMessageId: this.lastProcessedMessageId });
    return { forwardedCount, skippedCount, lastMessageId: this.lastProcessedMessageId };
  }

  /** Handles one live message event, deferring during backfill/pause and grouping albums. */
  async handleIncomingMessage(message: MessageRecord): Promise<void> {
    if (this.isBackfilling || this.isPaused) {
      this.deferredLiveMessages.push(message);
      return;
    }
    if (message.id <= this.lastProcessedMessageId) return;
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
    const { processable, nextCursorOverride } = splitTrailingAlbum(rawBatch, this.route.backfillBatchSize);
    const packedBatches = packForwardChunks(groupMessagesIntoBatches(processable), this.route.maxBatchSize);
    let forwardedCount = 0;
    let skippedCount = 0;
    let nextCursorId: number | null = null;
    for (const batch of packedBatches) {
      if (this.hasReachedBackfillLimit(forwardedSoFar + forwardedCount) || this.isPaused) break;
      const outcome = await this.processBatch(batch);
      forwardedCount += outcome.forwardedCount;
      skippedCount += outcome.skippedCount;
      nextCursorId = batch[batch.length - 1]?.id ?? nextCursorId;
    }
    const canOverride = nextCursorOverride !== null && !this.hasReachedBackfillLimit(forwardedSoFar + forwardedCount);
    return { forwardedCount, skippedCount, nextCursorId: canOverride ? nextCursorOverride : nextCursorId };
  }

  private async drainDeferredLiveMessages(): Promise<void> {
    if (this.deferredLiveMessages.length === 0) return;
    const pending = [...this.deferredLiveMessages].sort((left, right) => left.id - right.id);
    this.deferredLiveMessages = [];
    for (const message of pending) {
      await this.handleIncomingMessage(message);
    }
  }

  private hasReachedBackfillLimit(forwardedCount: number): boolean {
    return this.route.backfillLimit > 0 && forwardedCount >= this.route.backfillLimit;
  }

  private enqueueBatch(batch: readonly MessageRecord[]): Promise<void> {
    this.queueChain = this.queueChain.then(async () => {
      await this.processBatch(batch);
    });
    return this.queueChain;
  }

  private async processBatch(batch: readonly MessageRecord[]): Promise<BatchOutcome> {
    const { eligible, skipped } = partitionEligibleMessages(
      batch,
      this.lastProcessedMessageId,
      this.route.filter,
    );
    this.totalSkipped += skipped.length;
    for (const entry of skipped) {
      this.logSkippedMessage(entry.message, entry.reason);
    }

    const lastMessage = batch[batch.length - 1];
    const forwardedCount =
      eligible.length > 0 ? await this.sendEligibleBatch(eligible.map((msg) => msg.id)) : 0;
    this.totalForwarded += forwardedCount;

    if (lastMessage && lastMessage.id > this.lastProcessedMessageId) {
      await this.recordProgress(lastMessage.id);
    }
    if (!this.route.isDryRun && this.route.forwardDelayMs > 0 && forwardedCount > 0) {
      await this.sleepMs(this.route.forwardDelayMs);
    }
    this.onStatusChange(this.getStatus());
    return { forwardedCount, skippedCount: skipped.length };
  }

  private async sendEligibleBatch(messageIds: readonly MessageId[]): Promise<number> {
    if (this.route.isDryRun) {
      this.logger.info("DRY_RUN: would forward batch", { routeId: this.route.id, messageIds });
      return messageIds.length;
    }
    try {
      await runWithFloodWaitRetry(
        () => this.gateway.forwardBatch({ messageIds, mode: this.route.forwardMode }),
        { operationName: `forwardBatch:${this.route.id}`, logger: this.logger, sleepMs: this.sleepMs },
      );
      this.logger.info("Forwarded batch", { routeId: this.route.id, messageIds, count: messageIds.length });
      return messageIds.length;
    } catch (error) {
      if (error instanceof ContentProtectedError) {
        this.logger.warn("Skipped content-protected batch", { routeId: this.route.id, messageIds });
        return 0;
      }
      this.lastError = error instanceof Error ? error.message : String(error);
      this.setState("error");
      throw error;
    }
  }

  private async recordProgress(messageId: MessageId): Promise<void> {
    this.lastProcessedMessageId = messageId;
    if (this.route.isDryRun) {
      return;
    }
    await saveCheckpoint(this.route.checkpointFile, messageId, {
      sourceChat: String(this.route.sourceChat),
      targetChat: String(this.route.targetChat),
    });
  }

  private logSkippedMessage(message: MessageRecord, skipReason: string): void {
    const context = { routeId: this.route.id, messageId: message.id, skipReason };
    if (skipReason === "content_protected") {
      this.logger.warn("Skipped content-protected message", context);
      return;
    }
    this.logger.debug("Skipped message due to filter", context);
  }

  private handleAlbumFlushError(error: unknown, groupedId: string): void {
    this.lastError = error instanceof Error ? error.message : String(error);
    this.setState("error");
    this.logger.error("Failed to flush buffered live album", { routeId: this.route.id, groupedId, error });
  }

  private setState(nextState: RouteRuntimeStatus["state"]): void {
    this.currentState = nextState;
    this.onStatusChange(this.getStatus());
  }
}
