/**
 * Pure filtering logic evaluating service, protection, media, keyword, and forward rules.
 */

import type {
  FilterDecision,
  MessageFilterMode,
  MessageRecord,
  RouteFilterConfig,
} from "./types.js";

/** Converts legacy `.env` MESSAGE_FILTER value into a RouteFilterConfig. */
export function toRouteFilterFromLegacy(
  filterMode: MessageFilterMode,
): RouteFilterConfig {
  return {
    includeText: filterMode === "all",
    includeMediaTypes: [],
    includeKeywords: [],
    excludeKeywords: [],
    skipForwarded: false,
  };
}

/** Evaluates a message against a full granular RouteFilterConfig. */
export function evaluateRouteFilter(
  message: MessageRecord,
  filter: RouteFilterConfig,
): FilterDecision {
  if (message.isServiceMessage) {
    return { shouldForward: false, skipReason: "service_message" };
  }

  if (message.isNoForwards) {
    return { shouldForward: false, skipReason: "content_protected" };
  }

  if (filter.skipForwarded && message.isForwarded) {
    return { shouldForward: false, skipReason: "already_forwarded" };
  }

  if (!message.hasMedia && !filter.includeText) {
    return { shouldForward: false, skipReason: "no_media" };
  }

  if (
    message.hasMedia &&
    filter.includeMediaTypes.length > 0 &&
    !filter.includeMediaTypes.includes(message.mediaKind)
  ) {
    return { shouldForward: false, skipReason: "media_type_excluded" };
  }

  const normalizedText = message.previewText.toLowerCase();
  if (filter.excludeKeywords.length > 0) {
    const matchedExclude = filter.excludeKeywords.some((keyword) =>
      normalizedText.includes(keyword.toLowerCase()),
    );
    if (matchedExclude) {
      return { shouldForward: false, skipReason: "excluded_keyword" };
    }
  }

  if (filter.includeKeywords.length > 0) {
    const matchedInclude = filter.includeKeywords.some((keyword) =>
      normalizedText.includes(keyword.toLowerCase()),
    );
    if (!matchedInclude) {
      return { shouldForward: false, skipReason: "missing_required_keyword" };
    }
  }

  return { shouldForward: true, skipReason: null };
}

/** Backwards-compatible wrapper for legacy MessageFilterMode checks. */
export function shouldForwardMessage(
  message: MessageRecord,
  filterMode: MessageFilterMode,
): FilterDecision {
  return evaluateRouteFilter(message, toRouteFilterFromLegacy(filterMode));
}

/** Result of partitioning a batch into forwardable and skipped messages. */
export interface FilteredBatch {
  readonly eligible: readonly MessageRecord[];
  readonly skipped: readonly {
    readonly message: MessageRecord;
    readonly reason: string;
  }[];
}

/** Partitions unseen messages in a batch into eligible and skipped lists. */
export function partitionEligibleMessages(
  batch: readonly MessageRecord[],
  lastProcessedMessageId: number,
  filter: RouteFilterConfig,
): FilteredBatch {
  const eligible: MessageRecord[] = [];
  const skipped: { readonly message: MessageRecord; readonly reason: string }[] = [];

  for (const message of batch) {
    if (message.id <= lastProcessedMessageId) {
      continue;
    }
    const decision = evaluateRouteFilter(message, filter);
    if (!decision.shouldForward) {
      skipped.push({ message, reason: decision.skipReason ?? "filtered" });
      continue;
    }
    eligible.push(message);
  }

  return { eligible, skipped };
}
