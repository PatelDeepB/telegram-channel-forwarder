import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Api } from "teleproto";

import {
  classifyDialogKind,
  detectMediaKind,
  isContentProtectedError,
  resolveEventChatId,
} from "../src/telegram-mappers.js";

describe("telegram mappers", () => {
  it("should detect content-protected RPC errors accurately", () => {
    // Arrange & Act & Assert
    assert.equal(isContentProtectedError({ errorMessage: "CHAT_FORWARDS_RESTRICTED" }), true);
    assert.equal(isContentProtectedError({ errorMessage: "FLOOD_WAIT_10" }), false);
  });

  it("should classify media kinds including photo and none", () => {
    // Arrange & Act & Assert
    assert.equal(detectMediaKind(undefined), "none");
    assert.equal(detectMediaKind(new Api.MessageMediaPhoto({})), "photo");
  });

  it("should classify bots and regular users properly", () => {
    // Arrange
    const botUser = new Api.User({ id: BigInt(1) as never, bot: true });
    const regularUser = new Api.User({ id: BigInt(2) as never, bot: false });

    // Act & Assert
    assert.equal(classifyDialogKind(botUser), "bot");
    assert.equal(classifyDialogKind(regularUser), "user");
  });

  it("should convert Channel entities into string peer IDs for NewMessage filtering", () => {
    // Arrange
    const channel = new Api.Channel({
      id: BigInt(123456) as never,
      title: "Demo Channel",
      photo: new Api.ChatPhotoEmpty(),
      date: 0,
      accessHash: BigInt(1) as never,
    });

    // Act
    const peerId = resolveEventChatId(channel);

    // Assert
    assert.notEqual(peerId, "[object Object]");
    assert.match(peerId, /^-100\d+$/);
  });
});
