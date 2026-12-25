import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseAppConfig, parseAuthConfig } from "../src/config.js";
import { ConfigValidationError } from "../src/errors.js";

const VALID_BASE_ENV: Record<string, string> = {
  TELEGRAM_API_ID: "123456",
  TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef",
  SOURCE_CHAT: "@source_channel",
  TARGET_CHAT: "-1009876543210",
};

describe("config parsing", () => {
  it("should parse valid app config with numeric and username chats", () => {
    // Arrange
    const env = { ...VALID_BASE_ENV, FORWARD_MODE: "copy", DRY_RUN: "true" };

    // Act
    const config = parseAppConfig(env);

    // Assert
    assert.equal(config.apiId, 123456);
    assert.equal(config.sourceChat, "@source_channel");
    assert.equal(config.targetChat, -1009876543210);
    assert.equal(config.forwardMode, "copy");
    assert.equal(config.isDryRun, true);
    assert.equal(config.messageFilter, "all");
  });

  it("should reject identical source and target chats to prevent loops", () => {
    // Arrange
    const env = {
      ...VALID_BASE_ENV,
      SOURCE_CHAT: "@SameChannel",
      TARGET_CHAT: "@samechannel",
    };

    // Act & Assert
    assert.throws(() => parseAppConfig(env), ConfigValidationError);
  });

  it("should reject invalid auth credentials cleanly", () => {
    // Arrange
    const env = {
      TELEGRAM_API_ID: "not-a-number",
      TELEGRAM_API_HASH: "short",
    };

    // Act & Assert
    assert.throws(() => parseAuthConfig(env), ConfigValidationError);
  });
});
