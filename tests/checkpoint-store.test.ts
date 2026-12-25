import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { loadCheckpoint, saveCheckpoint } from "../src/checkpoint-store.js";
import { CheckpointError } from "../src/errors.js";
import { toMessageId } from "../src/types.js";

describe("checkpoint store", () => {
  it("should return null when checkpoint file does not exist", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-checkpoint-"));
    const checkpointPath = path.join(tempDir, "missing.json");

    try {
      // Act
      const state = await loadCheckpoint(checkpointPath);

      // Assert
      assert.equal(state, null);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should persist and reload the last forwarded message ID with binding", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-checkpoint-"));
    const checkpointPath = path.join(tempDir, "state", "checkpoint.json");

    try {
      // Act
      await saveCheckpoint(checkpointPath, toMessageId(42), {
        sourceChat: "@telegram",
        targetChat: "me",
      });
      const reloaded = await loadCheckpoint(checkpointPath, {
        sourceChat: "@telegram",
        targetChat: "me",
      });

      // Assert
      assert.equal(reloaded?.lastForwardedMessageId, 42);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should throw CheckpointError when chat binding does not match", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-checkpoint-"));
    const checkpointPath = path.join(tempDir, "checkpoint.json");

    try {
      await saveCheckpoint(checkpointPath, toMessageId(10), {
        sourceChat: "@channel_a",
        targetChat: "me",
      });

      // Act & Assert
      await assert.rejects(
        () =>
          loadCheckpoint(checkpointPath, {
            sourceChat: "@channel_b",
            targetChat: "me",
          }),
        CheckpointError,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should throw CheckpointError when file contains invalid JSON", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-checkpoint-"));
    const checkpointPath = path.join(tempDir, "corrupt.json");
    await writeFile(checkpointPath, "{not valid json", "utf8");

    try {
      // Act & Assert
      await assert.rejects(() => loadCheckpoint(checkpointPath), CheckpointError);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
