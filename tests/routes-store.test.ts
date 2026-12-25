import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { ConfigValidationError } from "../src/errors.js";
import { loadRoutes, parseRouteInput, saveRoutes } from "../src/routes-store.js";

describe("routes store", () => {
  it("should validate and round-trip multi-route configurations", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-routes-"));
    const routesPath = path.join(tempDir, "routes.json");
    const route = parseRouteInput({
      id: "news-feed",
      name: "News Feed",
      sourceChat: "@telegram",
      targetChat: "me",
      forwardMode: "copy",
      filter: { includeMediaTypes: ["video", "photo"], includeKeywords: ["update"] },
    });

    try {
      // Act
      await saveRoutes(routesPath, [route]);
      const loaded = await loadRoutes(routesPath);

      // Assert
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0]?.checkpointFile, "state/checkpoints/news-feed.json");
      assert.deepEqual(loaded[0]?.filter.includeMediaTypes, ["video", "photo"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("should reject duplicate route IDs and identical source/target chats", async () => {
    // Arrange
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "tg-routes-"));
    const routesPath = path.join(tempDir, "routes.json");
    const route = parseRouteInput({
      id: "dup-id",
      name: "Dup",
      sourceChat: "@source",
      targetChat: "@target",
    });

    try {
      // Act & Assert
      await assert.rejects(() => saveRoutes(routesPath, [route, route]), ConfigValidationError);
      assert.throws(
        () => parseRouteInput({ id: "loop", name: "Loop", sourceChat: "@same", targetChat: "@SAME" }),
        ConfigValidationError,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
