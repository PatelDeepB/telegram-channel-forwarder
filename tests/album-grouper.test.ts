import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { groupMessagesIntoBatches } from "../src/album-grouper.js";
import { toMessageId, type MessageRecord } from "../src/types.js";

function buildMessage(id: number, groupedId: string | null): MessageRecord {
  return {
    id: toMessageId(id),
    groupedId,
    hasMedia: true,
    isServiceMessage: false,
    isNoForwards: false,
    dateEpochSeconds: 1_700_000_000 + id,
    previewText: `message-${id}`,
  };
}

describe("groupMessagesIntoBatches", () => {
  it("should group contiguous album items together in ascending order", () => {
    // Arrange
    const messages = [
      buildMessage(4, null),
      buildMessage(2, "album-a"),
      buildMessage(1, "album-a"),
      buildMessage(3, "album-b"),
    ];

    // Act
    const batches = groupMessagesIntoBatches(messages);

    // Assert
    assert.deepEqual(
      batches.map((batch) => batch.map((message) => message.id)),
      [[1, 2], [3], [4]],
    );
  });

  it("should split albums larger than ten items", () => {
    // Arrange
    const messages = Array.from({ length: 12 }, (_, index) =>
      buildMessage(index + 1, "big-album"),
    );

    // Act
    const batches = groupMessagesIntoBatches(messages);

    // Assert
    assert.deepEqual(
      batches.map((batch) => batch.length),
      [10, 2],
    );
  });
});
