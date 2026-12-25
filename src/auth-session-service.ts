/**
 * In-browser Telegram MTProto authentication manager for the local Dashboard.
 * Keeps pending code hashes only in memory and never logs sensitive auth data.
 */

import { rm } from "node:fs/promises";

import { Api, TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";

import { updateEnvFile } from "./env-writer.js";
import { SessionError } from "./errors.js";
import type { Logger } from "./logger.js";
import { saveSessionString } from "./session-store.js";
import { createAuthorizedClient, fetchChatSummaries } from "./telegram-gateway.js";
import type { ChatSummary } from "./types.js";

const PENDING_LOGIN_TTL_MS = 5 * 60 * 1000;

/** Non-secret authentication status returned to the Dashboard UI. */
export interface AuthStatusView {
  readonly isDemoMode: boolean;
  readonly apiConfigured: boolean;
  readonly apiIdPreview: string | null;
  readonly isLoggedIn: boolean;
  readonly accountLabel: string | null;
  readonly hasPendingCode: boolean;
  readonly requiresPassword: boolean;
}

interface PendingLoginState {
  readonly client: TelegramClient;
  readonly phoneNumber: string;
  readonly phoneCodeHash: string;
  readonly createdAtMs: number;
  requiresPassword: boolean;
}

/** Manages API credentials, MTProto connection, login OTP flow, and dialog listing. */
export class AuthSessionService {
  private readonly envFile: string;
  private readonly sessionFile: string;
  private readonly logger: Logger;
  private apiId: number | null;
  private apiHash: string | null;
  private client: TelegramClient | null = null;
  private accountLabel: string | null = null;
  private pendingLogin: PendingLoginState | null = null;

  constructor(options: {
    readonly envFile: string;
    readonly sessionFile: string;
    readonly apiId: number | null;
    readonly apiHash: string | null;
    readonly logger: Logger;
  }) {
    this.envFile = options.envFile;
    this.sessionFile = options.sessionFile;
    this.apiId = options.apiId;
    this.apiHash = options.apiHash;
    this.logger = options.logger;
  }

  /** Returns sanitized auth status (never exposing API hash or session token). */
  getStatus(): AuthStatusView {
    this.expirePendingLoginIfStale();
    return {
      isDemoMode: false,
      apiConfigured: this.apiId !== null && this.apiHash !== null,
      apiIdPreview: this.apiId !== null ? `${String(this.apiId).slice(0, 3)}***` : null,
      isLoggedIn: this.client !== null,
      accountLabel: this.accountLabel,
      hasPendingCode: this.pendingLogin !== null,
      requiresPassword: this.pendingLogin?.requiresPassword ?? false,
    };
  }

  /** Returns the active authorized TelegramClient or null if not connected. */
  getClient(): TelegramClient | null {
    return this.client;
  }

  /** Attempts to reconnect using an existing saved session on server startup. */
  async restoreExistingSession(): Promise<boolean> {
    if (this.apiId === null || this.apiHash === null) {
      return false;
    }
    try {
      const client = await createAuthorizedClient({
        apiId: this.apiId,
        apiHash: this.apiHash,
        sessionFile: this.sessionFile,
      });
      await this.attachAuthorizedClient(client);
      return true;
    } catch (error) {
      this.logger.warn("Could not restore Telegram session on startup", {
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** Saves API ID and API Hash into `.env` without exposing them in logs or responses. */
  async saveApiCredentials(apiId: number, apiHash: string): Promise<AuthStatusView> {
    await updateEnvFile(this.envFile, {
      TELEGRAM_API_ID: String(apiId),
      TELEGRAM_API_HASH: apiHash.trim(),
    });
    this.apiId = apiId;
    this.apiHash = apiHash.trim();
    this.logger.info("Saved Telegram API credentials to .env");
    return this.getStatus();
  }

  /** Step 1 of browser login: sends an OTP login code via Telegram. */
  async sendLoginCode(phoneNumber: string): Promise<{ readonly isCodeViaApp: boolean }> {
    const credentials = this.requireCredentials();
    await this.clearPendingLogin();

    const client = new TelegramClient(new StringSession(""), credentials.apiId, credentials.apiHash, {
      connectionRetries: 5,
    });
    await client.connect();

    const result = await client.sendCode(credentials, phoneNumber);
    this.pendingLogin = {
      client,
      phoneNumber,
      phoneCodeHash: result.phoneCodeHash,
      createdAtMs: Date.now(),
      requiresPassword: false,
    };
    this.logger.info("Sent Telegram login code", { isCodeViaApp: result.isCodeViaApp });
    return { isCodeViaApp: result.isCodeViaApp };
  }

  /** Step 2 of browser login: verifies OTP code and optional 2FA password. */
  async verifyLoginCode(options: {
    readonly code?: string | undefined;
    readonly password?: string | undefined;
  }): Promise<AuthStatusView> {
    this.expirePendingLoginIfStale();
    const pending = this.pendingLogin;
    if (!pending) {
      throw new SessionError("No active login request. Send a login code first.");
    }
    const credentials = this.requireCredentials();

    try {
      if (pending.requiresPassword) {
        if (!options.password) {
          throw new SessionError("Two-factor password is required to complete login.");
        }
        await pending.client.signInWithPassword(credentials, {
          password: async () => options.password ?? "",
          onError: async () => true,
        });
      } else {
        if (!options.code) {
          throw new SessionError("Login code is required.");
        }
        await pending.client.invoke(
          new Api.auth.SignIn({
            phoneNumber: pending.phoneNumber,
            phoneCodeHash: pending.phoneCodeHash,
            phoneCode: options.code,
          }),
        );
      }
    } catch (error) {
      const errorText = error instanceof Error ? error.message : String(error);
      if (/SESSION_PASSWORD_NEEDED/i.test(errorText)) {
        pending.requiresPassword = true;
        return this.getStatus();
      }
      throw new SessionError(`Telegram verification failed: ${errorText}`, error);
    }

    const savedSession = pending.client.session.save();
    if (typeof savedSession !== "string" || savedSession.trim().length === 0) {
      throw new SessionError("Telegram login did not return a valid session string.");
    }
    await saveSessionString(this.sessionFile, savedSession);
    await this.attachAuthorizedClient(pending.client);
    this.pendingLogin = null;
    this.logger.info("Telegram login completed via Dashboard");
    return this.getStatus();
  }

  /** Lists joined channels, groups, bots, and Saved Messages. */
  async listChats(): Promise<readonly ChatSummary[]> {
    if (!this.client) {
      throw new SessionError("Not logged into Telegram yet.");
    }
    const summaries = await fetchChatSummaries(this.client);
    const savedMessages: ChatSummary = {
      id: "me",
      title: "Saved Messages (Your Cloud)",
      username: "me",
      kind: "user",
    };
    return [savedMessages, ...summaries];
  }

  /** Disconnects and removes the local saved session file. */
  async logoutLocal(): Promise<AuthStatusView> {
    await this.clearPendingLogin();
    if (this.client) {
      await this.client.disconnect();
      this.client = null;
      this.accountLabel = null;
    }
    await rm(this.sessionFile, { force: true });
    this.logger.info("Cleared local Telegram session");
    return this.getStatus();
  }

  /** Disconnects cleanly on server shutdown. */
  async disconnect(): Promise<void> {
    await this.clearPendingLogin();
    if (this.client) {
      await this.client.disconnect();
      this.client = null;
    }
  }

  private requireCredentials(): { readonly apiId: number; readonly apiHash: string } {
    if (this.apiId === null || this.apiHash === null) {
      throw new SessionError("Save TELEGRAM_API_ID and TELEGRAM_API_HASH first.");
    }
    return { apiId: this.apiId, apiHash: this.apiHash };
  }

  private async attachAuthorizedClient(client: TelegramClient): Promise<void> {
    if (this.client && this.client !== client) {
      await this.client.disconnect();
    }
    this.client = client;
    const me = await client.getMe();
    this.accountLabel = me.username ? `@${me.username}` : me.firstName || "Connected Account";
  }

  private expirePendingLoginIfStale(): void {
    if (
      this.pendingLogin &&
      Date.now() - this.pendingLogin.createdAtMs > PENDING_LOGIN_TTL_MS
    ) {
      void this.clearPendingLogin();
    }
  }

  private async clearPendingLogin(): Promise<void> {
    if (!this.pendingLogin) {
      return;
    }
    const staleClient = this.pendingLogin.client;
    this.pendingLogin = null;
    await staleClient.disconnect().catch(() => undefined);
  }
}
