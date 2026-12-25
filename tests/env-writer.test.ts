import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mergeEnvContent } from "../src/env-writer.js";

describe("env-writer", () => {
  it("should update existing keys and append new ones while keeping comments", () => {
    // Arrange
    const existing = [
      "# Telegram credentials",
      "TELEGRAM_API_ID=111",
      "SOURCE_CHAT=@old_public",
    ].join("\n");

    // Act
    const updated = mergeEnvContent(existing, {
      TELEGRAM_API_ID: "222",
      TELEGRAM_API_HASH: "abcdef0123456789abcdef",
    });

    // Assert
    assert.ok(updated.includes("# Telegram credentials"));
    assert.ok(updated.includes("TELEGRAM_API_ID=222"));
    assert.ok(updated.includes("SOURCE_CHAT=@old_public"));
    assert.ok(updated.includes("TELEGRAM_API_HASH=abcdef0123456789abcdef"));
  });
});
