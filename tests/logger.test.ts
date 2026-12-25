import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { redactSensitiveFields } from "../src/logger.js";

describe("logger redaction", () => {
  it("should recursively redact secrets while preserving safe fields", () => {
    // Arrange
    const payload = {
      routeId: "news-to-saved",
      apiHash: "secret-hash-value",
      nested: {
        phoneNumber: "+15551234567",
        sessionString: "abc123",
        count: 5,
      },
    };

    // Act
    const sanitized = redactSensitiveFields(payload);

    // Assert
    assert.deepEqual(sanitized, {
      routeId: "news-to-saved",
      apiHash: "[REDACTED]",
      nested: {
        phoneNumber: "[REDACTED]",
        sessionString: "[REDACTED]",
        count: 5,
      },
    });
  });
});
