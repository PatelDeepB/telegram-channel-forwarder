/**
 * Interactive CLI login command that creates and stores a Telegram StringSession.
 * Sensitive inputs (phone, OTP code, 2FA password) are never logged.
 */

import readline from "node:readline/promises";

import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";

import { loadDotEnvIfPresent, parseAuthConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { saveSessionString } from "./session-store.js";

async function promptText(
  terminal: readline.Interface,
  promptLabel: string,
): Promise<string> {
  const answer = await terminal.question(promptLabel);
  return answer.trim();
}

async function runLogin(): Promise<void> {
  loadDotEnvIfPresent();
  const config = parseAuthConfig(process.env);
  const logger = createLogger(config.logLevel);
  const terminal = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const session = new StringSession("");
  const client = new TelegramClient(session, config.apiId, config.apiHash, {
    connectionRetries: 5,
  });

  try {
    process.stdout.write(
      "Starting Telegram user login. Your session will be saved locally only.\n",
    );

    await client.start({
      phoneNumber: () =>
        promptText(terminal, "Phone number (with country code, e.g. +15551234567): "),
      phoneCode: () =>
        promptText(terminal, "Login code sent by Telegram: "),
      password: (hint) =>
        promptText(
          terminal,
          hint
            ? `2FA password (hint: ${hint}): `
            : "2FA password (leave blank if not enabled): ",
        ),
      onError: async (error) => {
        logger.error("Telegram login step failed", { error });
        return false;
      },
    });

    const sessionString = client.session.save();
    await saveSessionString(config.sessionFile, sessionString);
    process.stdout.write(
      `Login complete. Session saved to ${config.sessionFile} (do not share or commit it).\n`,
    );
  } finally {
    terminal.close();
    await client.disconnect();
  }
}

runLogin().catch((error: unknown) => {
  process.stderr.write(
    `Login failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
