/**
 * Thin teleproto (MTProto) adapter implementing the ForwardGateway boundary.
 * Supports both standalone CLI connections and shared multi-route clients.
 */

import { Api, TelegramClient } from "teleproto";
import { NewMessage, type NewMessageEvent } from "teleproto/events";
import { StringSession } from "teleproto/sessions";

import { ContentProtectedError, ForwardingError, SessionError } from "./errors.js";
import type { Logger } from "./logger.js";
import { loadSessionString } from "./session-store.js";
import {
  classifyDialogKind,
  isChannelProtected,
  isContentProtectedError,
  mapApiMessageToRecord,
  resolveEventChatId,
} from "./telegram-mappers.js";
import type {
  AppConfig,
  ChatIdentifier,
  ChatSummary,
  ForwardBatchOptions,
  ForwardGateway,
  MessageRecord,
} from "./types.js";

const DEFAULT_CONNECTION_RETRIES = 5;

/** Resolves a chat identifier, refreshing dialogs once if numeric ID is uncached. */
export async function resolveChatEntity(
  client: TelegramClient,
  identifier: ChatIdentifier,
): Promise<Api.TypeEntityLike> {
  try {
    return await client.getEntity(identifier);
  } catch (firstError) {
    await client.getDialogs({});
    try {
      return await client.getEntity(identifier);
    } catch (secondError) {
      throw new ForwardingError(
        `Could not resolve Telegram chat identifier: ${String(identifier)}`,
        {
          isRecoverable: false,
          context: { identifier: String(identifier) },
          cause: secondError ?? firstError,
        },
      );
    }
  }
}

/** Connects an authorized TelegramClient from a saved local session file. */
export async function createAuthorizedClient(options: {
  readonly apiId: number;
  readonly apiHash: string;
  readonly sessionFile: string;
}): Promise<TelegramClient> {
  const sessionString = await loadSessionString(options.sessionFile);
  if (sessionString.length === 0) {
    throw new SessionError(
      `No saved Telegram session found at ${options.sessionFile}. Complete login first.`,
    );
  }

  const client = new TelegramClient(
    new StringSession(sessionString),
    options.apiId,
    options.apiHash,
    { connectionRetries: DEFAULT_CONNECTION_RETRIES },
  );

  await client.connect();
  const isAuthorized = await client.checkAuthorization();
  if (!isAuthorized) {
    await client.disconnect();
    throw new SessionError(
      "Saved Telegram session is no longer authorized. Please log in again.",
    );
  }
  // Calling getMe informs Telegram MTProto that this client wants live updates.
  await client.getMe();
  return client;
}

/** Lists joined channels, groups, bots, and users with exact IDs. */
export async function fetchChatSummaries(
  client: TelegramClient,
): Promise<readonly ChatSummary[]> {
  const dialogs = await client.getDialogs({});
  const summaries: ChatSummary[] = [];

  for (const dialog of dialogs) {
    const entity = dialog.entity;
    const rawUsername =
      entity !== undefined && "username" in entity ? entity.username : undefined;
    const username =
      typeof rawUsername === "string" && rawUsername.length > 0
        ? `@${rawUsername}`
        : null;

    summaries.push({
      id: dialog.id !== undefined ? dialog.id.toString() : "unknown",
      title: dialog.title ?? "Untitled",
      username,
      kind: classifyDialogKind(entity),
    });
  }

  return summaries;
}

/** Creates a route-scoped ForwardGateway backed by an already-connected shared client. */
export function createSharedRouteGateway(options: {
  readonly client: TelegramClient;
  readonly sourceChat: ChatIdentifier;
  readonly targetChat: ChatIdentifier;
  readonly logger: Logger;
}): ForwardGateway {
  let sourceEntity: Api.TypeEntityLike | null = null;
  let targetEntity: Api.TypeEntityLike | null = null;
  let isSourceProtected = false;

  const requirePeers = (): {
    readonly source: Api.TypeEntityLike;
    readonly target: Api.TypeEntityLike;
  } => {
    if (sourceEntity === null || targetEntity === null) {
      throw new ForwardingError("Route gateway is not connected", { isRecoverable: false });
    }
    return { source: sourceEntity, target: targetEntity };
  };

  return {
    async connect(): Promise<void> {
      sourceEntity = await resolveChatEntity(options.client, options.sourceChat);
      targetEntity = await resolveChatEntity(options.client, options.targetChat);
      isSourceProtected = isChannelProtected(sourceEntity);
      const sourcePeerId = resolveEventChatId(sourceEntity);
      const targetPeerId = resolveEventChatId(targetEntity);
      options.logger.info("Resolved route peers", {
        sourceChat: String(options.sourceChat),
        sourcePeerId,
        targetChat: String(options.targetChat),
        targetPeerId,
        isSourceProtected,
      });
      if (isSourceProtected) {
        options.logger.warn("Source chat has content protection enabled", {
          sourceChat: String(options.sourceChat),
        });
      }
    },

    async disconnect(): Promise<void> {
      return undefined;
    },

    async fetchHistoryBatch(afterMessageId, batchSize): Promise<readonly MessageRecord[]> {
      const { source } = requirePeers();
      const messages = await options.client.getMessages(source, {
        limit: batchSize,
        reverse: true,
        minId: afterMessageId,
      });
      return messages
        .filter((message): message is Api.Message => message instanceof Api.Message)
        .map((message) => mapApiMessageToRecord(message, isSourceProtected));
    },

    async forwardBatch(forwardOptions: ForwardBatchOptions): Promise<void> {
      const { source, target } = requirePeers();
      try {
        await options.client.forwardMessages(target, {
          messages: [...forwardOptions.messageIds],
          fromPeer: source,
          dropAuthor: forwardOptions.mode === "copy",
        });
      } catch (error) {
        if (isContentProtectedError(error)) {
          throw new ContentProtectedError(
            "Telegram rejected forwarding due to content protection",
            { messageIds: forwardOptions.messageIds },
            error,
          );
        }
        throw error;
      }
    },

    subscribeToNewMessages(handler: (message: MessageRecord) => Promise<void>): () => void {
      const { source } = requirePeers();
      const sourcePeerId = resolveEventChatId(source);
      const eventBuilder = new NewMessage({ chats: [sourcePeerId] });
      const callback = (event: NewMessageEvent): void => {
        if (!(event.message instanceof Api.Message)) {
          return;
        }
        const record = mapApiMessageToRecord(event.message, isSourceProtected);
        void handler(record).catch((error: unknown) => {
          options.logger.error("Failed to process incoming live message", {
            messageId: record.id,
            sourcePeerId,
            error,
          });
        });
      };
      options.client.addEventHandler(callback, eventBuilder);
      return () => {
        options.client.removeEventHandler(callback, eventBuilder);
      };
    },
  };
}

/** Standalone ForwardGateway owning its own TelegramClient connection (used by CLI tools). */
export class TeleprotoForwardGateway implements ForwardGateway {
  private readonly config: AppConfig;
  private readonly logger: Logger;
  private client: TelegramClient | null = null;
  private inner: ForwardGateway | null = null;
  private sourceEntity: Api.TypeEntityLike | null = null;
  private isSourceProtected = false;

  constructor(config: AppConfig, logger: Logger) {
    this.config = config;
    this.logger = logger;
  }

  /** Connects to Telegram, verifies auth, and resolves source and target peers. */
  async connect(): Promise<void> {
    this.client = await createAuthorizedClient({
      apiId: this.config.apiId,
      apiHash: this.config.apiHash,
      sessionFile: this.config.sessionFile,
    });
    this.sourceEntity = await resolveChatEntity(this.client, this.config.sourceChat);
    this.isSourceProtected = isChannelProtected(this.sourceEntity);
    this.inner = createSharedRouteGateway({
      client: this.client,
      sourceChat: this.config.sourceChat,
      targetChat: this.config.targetChat,
      logger: this.logger,
    });
    await this.inner.connect();
  }

  /** Disconnects the underlying MTProto client cleanly. */
  async disconnect(): Promise<void> {
    if (this.client === null) {
      return;
    }
    await this.client.disconnect();
    this.client = null;
    this.inner = null;
  }

  /** Fetches the next ascending page of messages strictly newer than afterMessageId. */
  fetchHistoryBatch(
    afterMessageId: number,
    batchSize: number,
  ): Promise<readonly MessageRecord[]> {
    return this.requireInner().fetchHistoryBatch(afterMessageId, batchSize);
  }

  /** Fetches the latest `limit` messages sorted oldest-to-newest for smoke testing. */
  async fetchLatestMessages(limit: number): Promise<readonly MessageRecord[]> {
    if (this.client === null || this.sourceEntity === null) {
      throw new ForwardingError("Telegram gateway is not connected", { isRecoverable: false });
    }
    const messages = await this.client.getMessages(this.sourceEntity, { limit });
    return messages
      .filter((message): message is Api.Message => message instanceof Api.Message)
      .map((message) => mapApiMessageToRecord(message, this.isSourceProtected))
      .sort((left, right) => left.id - right.id);
  }

  /** Forwards or copies a batch of message IDs server-side to the target chat. */
  forwardBatch(options: ForwardBatchOptions): Promise<void> {
    return this.requireInner().forwardBatch(options);
  }

  /** Subscribes to live new messages arriving in the configured source chat. */
  subscribeToNewMessages(handler: (message: MessageRecord) => Promise<void>): () => void {
    return this.requireInner().subscribeToNewMessages(handler);
  }

  private requireInner(): ForwardGateway {
    if (this.inner === null) {
      throw new ForwardingError("Telegram gateway is not connected", { isRecoverable: false });
    }
    return this.inner;
  }
}
