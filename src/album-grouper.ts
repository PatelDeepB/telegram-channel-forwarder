/**
 * Pure grouping helpers, bulk batch packing, and live album debounce buffer.
 */

import type { MessageRecord } from "./types.js";

const MAX_TELEGRAM_ALBUM_SIZE = 10;

interface PendingAlbumBuffer {
  readonly messages: MessageRecord[];
  timer: NodeJS.Timeout;
}

/**
 * Groups contiguous messages that share the same non-null `groupedId`.
 * Messages are sorted by ascending ID without mutating the input array.
 */
export function groupMessagesIntoBatches(
  messages: readonly MessageRecord[],
): readonly (readonly MessageRecord[])[] {
  if (messages.length === 0) {
    return [];
  }

  const sortedMessages = [...messages].sort((left, right) => left.id - right.id);
  const batches: MessageRecord[][] = [];

  for (const message of sortedMessages) {
    const previousBatch = batches[batches.length - 1];
    const previousMessage = previousBatch?.[previousBatch.length - 1];

    const canJoinPreviousBatch =
      previousBatch !== undefined &&
      previousMessage !== undefined &&
      message.groupedId !== null &&
      message.groupedId === previousMessage.groupedId &&
      previousBatch.length < MAX_TELEGRAM_ALBUM_SIZE;

    if (canJoinPreviousBatch) {
      previousBatch.push(message);
      continue;
    }

    batches.push([message]);
  }

  return batches;
}

/**
 * Packs consecutive single-message batches up to `maxBatchSize` IDs to reduce
 * API calls during backfill, while keeping multi-message albums separate and intact.
 */
export function packForwardChunks(
  batches: readonly (readonly MessageRecord[])[],
  maxBatchSize: number,
): readonly (readonly MessageRecord[])[] {
  const safeLimit = Math.max(1, maxBatchSize);
  const packed: MessageRecord[][] = [];
  let pendingSingles: MessageRecord[] = [];

  const flushSingles = (): void => {
    if (pendingSingles.length === 0) {
      return;
    }
    packed.push(pendingSingles);
    pendingSingles = [];
  };

  for (const batch of batches) {
    const isAlbum = batch.length > 1 || batch[0]?.groupedId !== null;
    if (isAlbum) {
      flushSingles();
      packed.push([...batch]);
      continue;
    }
    const single = batch[0];
    if (!single) {
      continue;
    }
    pendingSingles.push(single);
    if (pendingSingles.length >= safeLimit) {
      flushSingles();
    }
  }

  flushSingles();
  return packed;
}

/**
 * Defers the trailing album group on a full history page so an album is not
 * split across consecutive pagination requests.
 */
export function splitTrailingAlbum(
  rawBatch: readonly MessageRecord[],
  requestedBatchSize: number,
): {
  readonly processable: readonly MessageRecord[];
  readonly nextCursorOverride: number | null;
} {
  if (rawBatch.length < requestedBatchSize) {
    return { processable: rawBatch, nextCursorOverride: null };
  }

  const sortedBatch = [...rawBatch].sort((left, right) => left.id - right.id);
  const tailMessage = sortedBatch[sortedBatch.length - 1];
  if (!tailMessage || tailMessage.groupedId === null) {
    return { processable: sortedBatch, nextCursorOverride: null };
  }

  const trailingGroupId = tailMessage.groupedId;
  let firstTailIndex = sortedBatch.length - 1;
  while (
    firstTailIndex > 0 &&
    sortedBatch[firstTailIndex - 1]?.groupedId === trailingGroupId
  ) {
    firstTailIndex -= 1;
  }

  if (firstTailIndex === 0) {
    return { processable: sortedBatch, nextCursorOverride: null };
  }

  const firstTailMessage = sortedBatch[firstTailIndex];
  return {
    processable: sortedBatch.slice(0, firstTailIndex),
    nextCursorOverride: firstTailMessage ? firstTailMessage.id - 1 : null,
  };
}

/**
 * Debounces live album items sharing a `groupedId` before invoking `onFlush`.
 */
export class AlbumDebounceBuffer {
  private readonly waitMs: number;
  private readonly onFlush: (batch: readonly MessageRecord[]) => Promise<void>;
  private readonly onError: (error: unknown, groupedId: string) => void;
  private readonly buffers = new Map<string, PendingAlbumBuffer>();

  constructor(options: {
    readonly waitMs: number;
    readonly onFlush: (batch: readonly MessageRecord[]) => Promise<void>;
    readonly onError?: ((error: unknown, groupedId: string) => void) | undefined;
  }) {
    this.waitMs = options.waitMs;
    this.onFlush = options.onFlush;
    this.onError = options.onError ?? (() => undefined);
  }

  /** Adds a message to its album buffer and resets the debounce timer. */
  add(groupedId: string, message: MessageRecord): void {
    const existing = this.buffers.get(groupedId);
    if (existing) {
      clearTimeout(existing.timer);
      existing.messages.push(message);
      existing.timer = this.createTimer(groupedId);
      return;
    }

    this.buffers.set(groupedId, {
      messages: [message],
      timer: this.createTimer(groupedId),
    });
  }

  /** Immediately flushes all pending album buffers. */
  async flushAll(): Promise<void> {
    const albumKeys = [...this.buffers.keys()];
    for (const albumKey of albumKeys) {
      await this.flushOne(albumKey);
    }
  }

  private createTimer(groupedId: string): NodeJS.Timeout {
    const timer = setTimeout(() => {
      void this.flushOne(groupedId).catch((error: unknown) => {
        this.onError(error, groupedId);
      });
    }, this.waitMs);
    timer.unref?.();
    return timer;
  }

  private async flushOne(groupedId: string): Promise<void> {
    const buffer = this.buffers.get(groupedId);
    if (!buffer) {
      return;
    }
    clearTimeout(buffer.timer);
    this.buffers.delete(groupedId);

    for (const batch of groupMessagesIntoBatches(buffer.messages)) {
      await this.onFlush(batch);
    }
  }
}
