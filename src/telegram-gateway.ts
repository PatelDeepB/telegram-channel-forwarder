/**
 * Thin teleproto (MTProto) adapter implementing the ForwardGateway boundary.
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
async function resolveEntity(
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
      `No saved Telegram session found at ${options.sessionFile}. Run \`npm run login\` first.`,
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
      "Saved Telegram session is no longer authorized. Run `npm run login` again.",
    );
  }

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

/** Concrete ForwardGateway backed by teleproto's TelegramClient. */
export class TeleprotoForwardGateway implements ForwardGateway {
  private readonly config: AppConfig;
  private readonly logger: Logger;
  private client: TelegramClient | null = null;
  private sourceEntity: Api.TypeEntityLike | null = null;
  private targetEntity: Api.TypeEntityLike | null = null;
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

    this.sourceEntity = await resolveEntity(this.client, this.config.sourceChat);
    this.targetEntity = await resolveEntity(this.client, this.config.targetChat);
    this.isSourceProtected = isChannelProtected(this.sourceEntity);

    if (this.isSourceProtected) {
      this.logger.warn(
        "Source chat has content protection (noforwards) enabled; Telegram will block forwarding",
        { sourceChat: String(this.config.sourceChat) },
      );
    }

    this.logger.info("Connected to Telegram and resolved chats", {
      sourceChat: String(this.config.sourceChat),
      targetChat: String(this.config.targetChat),
      isSourceProtected: this.isSourceProtected,
    });
  }

  /** Disconnects the underlying MTProto client cleanly. */
  async disconnect(): Promise<void> {
    if (this.client === null) {
      return;
    }
    await this.client.disconnect();
    this.client = null;
  }

  /** Fetches the next ascending page of messages strictly newer than afterMessageId. */
  async fetchHistoryBatch(
    afterMessageId: number,
    batchSize: number,
  ): Promise<readonly MessageRecord[]> {
    const { client, sourceEntity } = this.requireConnectedPeers();
    const messages = await client.getMessages(sourceEntity, {
      limit: batchSize,
      reverse: true,
      minId: afterMessageId,
    });

    return messages
      .filter((message): message is Api.Message => message instanceof Api.Message)
      .map((message) => mapApiMessageToRecord(message, this.isSourceProtected));
  }

  /**
   * Fetches up to `limit` most recent messages from the source chat, returned in
   * ascending ID order so smoke-test forwards preserve chronological order.
   */
  async fetchLatestMessages(limit: number): Promise<readonly MessageRecord[]> {
    const { client, sourceEntity } = this.requireConnectedPeers();
    const messages = await client.getMessages(sourceEntity, { limit });

    return messages
      .filter((message): message is Api.Message => message instanceof Api.Message)
      .map((message) => mapApiMessageToRecord(message, this.isSourceProtected))
      .sort((left, right) => left.id - right.id);
  }

  /** Forwards or copies a batch of message IDs server-side to the target chat. */
  async forwardBatch(options: ForwardBatchOptions): Promise<void> {
    const { client, sourceEntity, targetEntity } = this.requireConnectedPeers();
    try {
      await client.forwardMessages(targetEntity, {
        messages: [...options.messageIds],
        fromPeer: sourceEntity,
        dropAuthor: options.mode === "copy",
      });
    } catch (error) {
      if (isContentProtectedError(error)) {
        throw new ContentProtectedError(
          "Telegram rejected forwarding due to content protection",
          { messageIds: options.messageIds },
          error,
        );
      }
      throw error;
    }
  }

  /** Subscribes to live new messages arriving in the configured source chat. */
  subscribeToNewMessages(
    handler: (message: MessageRecord) => Promise<void>,
  ): void {
    const { client, sourceEntity } = this.requireConnectedPeers();

    client.addEventHandler(
      (event: NewMessageEvent) => {
        if (!(event.message instanceof Api.Message)) {
          return;
        }
        const record = mapApiMessageToRecord(event.message, this.isSourceProtected);
        void handler(record).catch((error: unknown) => {
          this.logger.error("Failed to process incoming live message", {
            messageId: record.id,
            error,
          });
        });
      },
      new NewMessage({ chats: [sourceEntity] }),
    );
  }

  private requireConnectedPeers(): {
    readonly client: TelegramClient;
    readonly sourceEntity: Api.TypeEntityLike;
    readonly targetEntity: Api.TypeEntityLike;
  } {
    if (
      this.client === null ||
      this.sourceEntity === null ||
      this.targetEntity === null
    ) {
      throw new ForwardingError("Telegram gateway is not connected", {
        isRecoverable: false,
      });
    }
    return {
      client: this.client,
      sourceEntity: this.sourceEntity,
      targetEntity: this.targetEntity,
    };
  }
}
