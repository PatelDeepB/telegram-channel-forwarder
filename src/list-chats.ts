/**
 * CLI helper listing joined Telegram channels, groups, bots, and their exact IDs.
 */

import { loadDotEnvIfPresent, parseAuthConfig } from "./config.js";
import {
  createAuthorizedClient,
  fetchChatSummaries,
} from "./telegram-gateway.js";

async function runListChats(): Promise<void> {
  loadDotEnvIfPresent();
  const config = parseAuthConfig(process.env);
  const client = await createAuthorizedClient({
    apiId: config.apiId,
    apiHash: config.apiHash,
    sessionFile: config.sessionFile,
  });

  try {
    const chats = await fetchChatSummaries(client);
    process.stdout.write("Joined chats (use ID or @username in .env):\n\n");
    for (const chat of chats) {
      const handle = chat.username ?? "(no username)";
      process.stdout.write(
        `[${chat.kind.padEnd(7)}] id=${chat.id} | ${handle} | ${chat.title}\n`,
      );
    }
    process.stdout.write(`\nTotal: ${chats.length} chats\n`);
  } finally {
    await client.disconnect();
  }
}

runListChats().catch((error: unknown) => {
  process.stderr.write(
    `Failed to list chats: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
