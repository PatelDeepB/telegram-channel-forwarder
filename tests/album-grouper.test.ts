import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AlbumDebounceBuffer,
  groupMessagesIntoBatches,
  packForwardChunks,
} from "../src/album-grouper.js";
import { toMessageId, type MessageRecord } from "../src/types.js";

function buildMessage(id: number, groupedId: string | null): MessageRecord {
  return {
    id: toMessageId(id),
    groupedId,
    hasMedia: true,
    mediaKind: "photo",
    isServiceMessage: false,
    isNoForwards: false,
    isForwarded: false,
    dateEpochSeconds: 1_700_000_000 + id,
    previewText: `message-${id}`,
  };
}

describe("album-grouper", () => {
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

  it("should pack consecutive single messages without merging albums", () => {
    // Arrange
    const batches = groupMessagesIntoBatches([
      buildMessage(1, null),
      buildMessage(2, null),
      buildMessage(3, "album-x"),
      buildMessage(4, "album-x"),
      buildMessage(5, null),
    ]);

    // Act
    const packed = packForwardChunks(batches, 10);

    // Assert
    assert.deepEqual(
      packed.map((chunk) => chunk.map((message) => message.id)),
      [[1, 2], [3, 4], [5]],
    );
  });

  it("should route debounced timer errors to onError", async () => {
    // Arrange
    let capturedError: unknown = null;
    const buffer = new AlbumDebounceBuffer({
      waitMs: 10,
      onFlush: async () => {
        throw new Error("flush failed");
      },
      onError: (error) => {
        capturedError = error;
      },
    });

    // Act
    buffer.add("album-err", buildMessage(1, "album-err"));
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Assert
    assert.ok(capturedError instanceof Error);
    assert.equal(capturedError.message, "flush failed");
  });
});
