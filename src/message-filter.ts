/**
 * Pure filtering logic determining whether a Telegram message should be forwarded.
 */

import type { FilterDecision, MessageFilterMode, MessageRecord } from "./types.js";

/** Result of partitioning a batch into forwardable and skipped messages. */
export interface FilteredBatch {
  readonly eligible: readonly MessageRecord[];
  readonly skipped: readonly {
    readonly message: MessageRecord;
    readonly reason: string;
  }[];
}

/** Evaluates whether a message passes service, protection, and media filters. */
export function shouldForwardMessage(
  message: MessageRecord,
  filterMode: MessageFilterMode,
): FilterDecision {
  if (message.isServiceMessage) {
    return { shouldForward: false, skipReason: "service_message" };
  }

  if (message.isNoForwards) {
    return { shouldForward: false, skipReason: "content_protected" };
  }

  if (filterMode === "media_only" && !message.hasMedia) {
    return { shouldForward: false, skipReason: "no_media" };
  }

  return { shouldForward: true, skipReason: null };
}

/** Partitions unseen messages in a batch into eligible and skipped lists. */
export function partitionEligibleMessages(
  batch: readonly MessageRecord[],
  lastProcessedMessageId: number,
  filterMode: MessageFilterMode,
): FilteredBatch {
  const eligible: MessageRecord[] = [];
  const skipped: { readonly message: MessageRecord; readonly reason: string }[] = [];

  for (const message of batch) {
    if (message.id <= lastProcessedMessageId) {
      continue;
    }
    const decision = shouldForwardMessage(message, filterMode);
    if (!decision.shouldForward) {
      skipped.push({ message, reason: decision.skipReason ?? "filtered" });
      continue;
    }
    eligible.push(message);
  }

  return { eligible, skipped };
}
