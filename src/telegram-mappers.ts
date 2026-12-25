/**
 * Pure mapping and error-classification helpers for teleproto API entities.
 */

import { Api, utils } from "teleproto";

import { toMessageId, type ChatKind, type MediaKind, type MessageRecord } from "./types.js";

const PREVIEW_MAX_LENGTH = 512;
const CONTENT_PROTECTED_PATTERN = /(CHAT_FORWARDS_RESTRICTED|NOFORWARDS)/i;

/**
 * Converts a resolved Telegram entity into the string peer ID expected by
 * `teleproto`'s `NewMessage({ chats })` filter (passing raw objects turns
 * into `"[object Object]"` inside EventBuilder and drops live messages).
 */
export function resolveEventChatId(entity: Api.TypeEntityLike): string {
  return String(utils.getPeerId(entity));
}

/** Checks whether a Telegram RPC error indicates restricted forwarding. */
export function isContentProtectedError(error: unknown): boolean {
  if (error === null || typeof error !== "object") {
    return false;
  }
  const candidate = error as { errorMessage?: unknown; message?: unknown };
  const combinedText = [candidate.errorMessage, candidate.message]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  return CONTENT_PROTECTED_PATTERN.test(combinedText);
}

/** Classifies a teleproto dialog entity into a display kind for `list-chats`. */
export function classifyDialogKind(entity: unknown): ChatKind {
  if (entity instanceof Api.Channel) {
    return entity.broadcast ? "channel" : "group";
  }
  if (entity instanceof Api.Chat) {
    return "group";
  }
  if (entity instanceof Api.User) {
    return entity.bot ? "bot" : "user";
  }
  return "user";
}

/** Checks whether a chat entity has content protection (`noforwards`) enabled. */
export function isChannelProtected(entity: unknown): boolean {
  if (entity instanceof Api.Channel || entity instanceof Api.Chat) {
    return Boolean(entity.noforwards);
  }
  return false;
}

/** Detects the high-level media kind of a teleproto message media payload. */
export function detectMediaKind(media: unknown): MediaKind {
  if (media === undefined || media === null) {
    return "none";
  }
  if (media instanceof Api.MessageMediaPhoto) {
    return "photo";
  }
  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
    const attributes = media.document.attributes ?? [];
    if (attributes.some((attr) => attr instanceof Api.DocumentAttributeSticker)) {
      return "sticker";
    }
    if (attributes.some((attr) => attr instanceof Api.DocumentAttributeAnimated)) {
      return "animation";
    }
    if (attributes.some((attr) => attr instanceof Api.DocumentAttributeVideo)) {
      return "video";
    }
    const audioAttr = attributes.find(
      (attr): attr is Api.DocumentAttributeAudio =>
        attr instanceof Api.DocumentAttributeAudio,
    );
    if (audioAttr) {
      return audioAttr.voice ? "voice" : "audio";
    }
    return "document";
  }
  return "document";
}

/** Converts a teleproto Api.Message into an immutable domain MessageRecord. */
export function mapApiMessageToRecord(
  message: Api.Message,
  isChatProtected: boolean,
): MessageRecord {
  const rawText = typeof message.message === "string" ? message.message : "";
  const previewText = rawText.slice(0, PREVIEW_MAX_LENGTH);
  const groupedId =
    message.groupedId !== undefined && message.groupedId !== null
      ? message.groupedId.toString()
      : null;

  return {
    id: toMessageId(message.id),
    groupedId,
    hasMedia: message.media !== undefined && message.media !== null,
    mediaKind: detectMediaKind(message.media),
    isServiceMessage: message.action !== undefined && message.action !== null,
    isNoForwards: Boolean(message.noforwards) || isChatProtected,
    isForwarded: message.fwdFrom !== undefined && message.fwdFrom !== null,
    dateEpochSeconds: message.date ?? 0,
    previewText,
  };
}
