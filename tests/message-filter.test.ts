import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evaluateRouteFilter, shouldForwardMessage } from "../src/message-filter.js";
import { toMessageId, type MessageRecord, type RouteFilterConfig } from "../src/types.js";

function makeMessage(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: toMessageId(1),
    groupedId: null,
    hasMedia: false,
    mediaKind: "none",
    isServiceMessage: false,
    isNoForwards: false,
    isForwarded: false,
    dateEpochSeconds: 1_700_000_000,
    previewText: "hello world",
    ...overrides,
  };
}

const DEFAULT_FILTER: RouteFilterConfig = {
  includeText: true,
  includeMediaTypes: [],
  includeKeywords: [],
  excludeKeywords: [],
  skipForwarded: false,
};

describe("message filtering", () => {
  it("should skip service messages even when filter is all", () => {
    // Arrange
    const message = makeMessage({ isServiceMessage: true });

    // Act
    const decision = shouldForwardMessage(message, "all");

    // Assert
    assert.deepEqual(decision, { shouldForward: false, skipReason: "service_message" });
  });

  it("should skip content-protected messages", () => {
    // Arrange
    const message = makeMessage({ isNoForwards: true, hasMedia: true, mediaKind: "video" });

    // Act
    const decision = shouldForwardMessage(message, "media_only");

    // Assert
    assert.deepEqual(decision, { shouldForward: false, skipReason: "content_protected" });
  });

  it("should allow only matching media kinds when includeMediaTypes is set", () => {
    // Arrange
    const filter: RouteFilterConfig = { ...DEFAULT_FILTER, includeMediaTypes: ["video"] };

    // Act & Assert
    assert.equal(
      evaluateRouteFilter(makeMessage({ hasMedia: true, mediaKind: "photo" }), filter).skipReason,
      "media_type_excluded",
    );
    assert.equal(
      evaluateRouteFilter(makeMessage({ hasMedia: true, mediaKind: "video" }), filter).shouldForward,
      true,
    );
  });

  it("should enforce include and exclude keyword rules case-insensitively", () => {
    // Arrange
    const filter: RouteFilterConfig = {
      ...DEFAULT_FILTER,
      includeKeywords: ["release"],
      excludeKeywords: ["sponsored"],
    };

    // Act & Assert
    assert.equal(
      evaluateRouteFilter(makeMessage({ previewText: "New RELEASE v2.0" }), filter).shouldForward,
      true,
    );
    assert.equal(
      evaluateRouteFilter(makeMessage({ previewText: "Release (Sponsored)" }), filter).skipReason,
      "excluded_keyword",
    );
    assert.equal(
      evaluateRouteFilter(makeMessage({ previewText: "Random update" }), filter).skipReason,
      "missing_required_keyword",
    );
  });

  it("should skip already-forwarded messages when skipForwarded is true", () => {
    // Arrange
    const filter: RouteFilterConfig = { ...DEFAULT_FILTER, skipForwarded: true };

    // Act
    const decision = evaluateRouteFilter(makeMessage({ isForwarded: true }), filter);

    // Assert
    assert.deepEqual(decision, { shouldForward: false, skipReason: "already_forwarded" });
  });
});
