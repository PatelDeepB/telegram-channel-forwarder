import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConfigValidationError } from "../src/errors.js";
import { parseTestForwardArgs } from "../src/test-forward.js";

describe("parseTestForwardArgs", () => {
  it("should default to forwarding 2 messages when no args are given", () => {
    // Arrange & Act
    const result = parseTestForwardArgs([]);

    // Assert
    assert.deepEqual(result, { count: 2, isDryRunFlag: false });
  });

  it("should parse explicit count and dry-run flag", () => {
    // Arrange & Act
    const result = parseTestForwardArgs(["5", "--dry-run"]);

    // Assert
    assert.deepEqual(result, { count: 5, isDryRunFlag: true });
  });

  it("should reject counts above 20 or non-numeric arguments", () => {
    // Arrange & Act & Assert
    assert.throws(() => parseTestForwardArgs(["25"]), ConfigValidationError);
    assert.throws(() => parseTestForwardArgs(["abc"]), ConfigValidationError);
  });
});
