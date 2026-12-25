/**
 * Shared domain types and gateway contracts for the Telegram channel forwarder.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export type ForwardMode = "forward" | "copy";

export type MessageFilterMode = "all" | "media_only";

export type ChatKind = "channel" | "group" | "bot" | "user";

/** Branded positive integer representing a Telegram message ID within a chat. */
export type MessageId = number & { readonly __brand: "MessageId" };

/** Validated identifier for a Telegram chat (@username, numeric ID, or "me"). */
export type ChatIdentifier = string | number;

/** Converts a raw positive integer into a branded MessageId. */
export function toMessageId(value: number): MessageId {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`Expected a positive integer message ID, received: ${value}`);
  }
  return value as MessageId;
}

/** Credentials and logging settings required for Telegram authentication commands. */
export interface AuthConfig {
  readonly apiId: number;
  readonly apiHash: string;
  readonly sessionFile: string;
  readonly logLevel: LogLevel;
}

/** Full runtime configuration for the message forwarder service. */
export interface AppConfig extends AuthConfig {
  readonly sourceChat: ChatIdentifier;
  readonly targetChat: ChatIdentifier;
  readonly forwardMode: ForwardMode;
  readonly messageFilter: MessageFilterMode;
  readonly shouldBackfillExisting: boolean;
  readonly backfillStartMessageId: number;
  readonly backfillLimit: number;
  readonly forwardDelayMs: number;
  readonly backfillBatchSize: number;
  readonly albumWaitMs: number;
  readonly checkpointFile: string;
  readonly isDryRun: boolean;
}

/** Immutable summary of a Telegram message fetched from history or live updates. */
export interface MessageRecord {
  readonly id: MessageId;
  readonly groupedId: string | null;
  readonly hasMedia: boolean;
  readonly isServiceMessage: boolean;
  readonly isNoForwards: boolean;
  readonly dateEpochSeconds: number;
  readonly previewText: string;
}

/** Immutable descriptor of a dialog returned by the `list-chats` command. */
export interface ChatSummary {
  readonly id: string;
  readonly title: string;
  readonly username: string | null;
  readonly kind: ChatKind;
}

/** Persisted progress state allowing safe restart without duplicate forwards. */
export interface CheckpointState {
  readonly lastForwardedMessageId: MessageId;
  readonly updatedAtIso: string;
}

/** Options passed to the Telegram gateway when forwarding or copying a batch. */
export interface ForwardBatchOptions {
  readonly messageIds: readonly MessageId[];
  readonly mode: ForwardMode;
}

/** Result returned by the pure message filter predicate. */
export interface FilterDecision {
  readonly shouldForward: boolean;
  readonly skipReason: string | null;
}

/** Abstraction over the MTProto client boundary used by the forwarder service. */
export interface ForwardGateway {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  fetchHistoryBatch(
    afterMessageId: number,
    batchSize: number,
  ): Promise<readonly MessageRecord[]>;
  forwardBatch(options: ForwardBatchOptions): Promise<void>;
  subscribeToNewMessages(handler: (message: MessageRecord) => Promise<void>): void;
}
