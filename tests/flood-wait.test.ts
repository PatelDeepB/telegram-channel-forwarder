import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RateLimitExhaustedError } from "../src/errors.js";
import {
  extractFloodWaitSeconds,
  runWithFloodWaitRetry,
} from "../src/flood-wait.js";
import type { Logger } from "../src/logger.js";

function createSilentLogger(): Logger {
  return {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
}

describe("flood-wait helper", () => {
  it("should extract wait seconds from error message text", () => {
    // Arrange
    const error = { errorMessage: "FLOOD_WAIT_17" };

    // Act
    const seconds = extractFloodWaitSeconds(error);

    // Assert
    assert.equal(seconds, 17);
  });

  it("should retry and succeed after waiting for FloodWait", async () => {
    // Arrange
    let callCount = 0;
    const sleeps: number[] = [];

    // Act
    const result = await runWithFloodWaitRetry(
      async () => {
        callCount += 1;
        if (callCount === 1) {
          throw { seconds: 3, errorMessage: "FLOOD_WAIT_3" };
        }
        return "ok";
      },
      {
        operationName: "testOp",
        logger: createSilentLogger(),
        sleepMs: async (ms) => {
          sleeps.push(ms);
        },
      },
    );

    // Assert
    assert.equal(result, "ok");
    assert.deepEqual(sleeps, [4000]);
  });

  it("should fail fast when FloodWait exceeds safety cap", async () => {
    // Arrange & Act & Assert
    await assert.rejects(
      () =>
        runWithFloodWaitRetry(
          async () => {
            throw { seconds: 900 };
          },
          {
            operationName: "testOp",
            logger: createSilentLogger(),
            maxWaitSeconds: 600,
            sleepMs: async () => undefined,
          },
        ),
      RateLimitExhaustedError,
    );
  });
});
