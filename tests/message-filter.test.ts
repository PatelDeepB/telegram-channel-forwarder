import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { shouldForwardMessage } from "../src/message-filter.js";
import { toMessageId, type MessageRecord } from "../src/types.js";

function makeMessage(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: toMessageId(1),
    groupedId: null,
    hasMedia: false,
    isServiceMessage: false,
    isNoForwards: false,
    dateEpochSeconds: 1_700_000_000,
    previewText: "hello",
    ...overrides,
  };
}

describe("shouldForwardMessage", () => {
  it("should skip service messages even when filter is all", () => {
    // Arrange
    const message = makeMessage({ isServiceMessage: true });

    // Act
    const decision = shouldForwardMessage(message, "all");

    // Assert
    assert.deepEqual(decision, {
      shouldForward: false,
      skipReason: "service_message",
    });
  });

  it("should skip content-protected messages", () => {
    // Arrange
    const message = makeMessage({ isNoForwards: true, hasMedia: true });

    // Act
    const decision = shouldForwardMessage(message, "media_only");

    // Assert
    assert.deepEqual(decision, {
      shouldForward: false,
      skipReason: "content_protected",
    });
  });

  it("should skip text-only messages when filter is media_only", () => {
    // Arrange
    const message = makeMessage({ hasMedia: false });

    // Act
    const decision = shouldForwardMessage(message, "media_only");

    // Assert
    assert.deepEqual(decision, {
      shouldForward: false,
      skipReason: "no_media",
    });
  });

  it("should allow media messages when filter is media_only", () => {
    // Arrange
    const message = makeMessage({ hasMedia: true });

    // Act
    const decision = shouldForwardMessage(message, "media_only");

    // Assert
    assert.deepEqual(decision, {
      shouldForward: true,
      skipReason: null,
    });
  });
});
