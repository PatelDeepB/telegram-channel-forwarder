/**
 * Local file storage for the MTProto StringSession token.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { SessionError } from "./errors.js";

/** Loads the saved session string from disk, or returns an empty string if absent. */
export async function loadSessionString(sessionFilePath: string): Promise<string> {
  try {
    const content = await readFile(sessionFilePath, "utf8");
    return content.trim();
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError.code === "ENOENT") {
      return "";
    }
    throw new SessionError(
      `Could not read session file at ${sessionFilePath}`,
      error,
    );
  }
}

/** Writes the session string to disk with owner-only permissions where supported. */
export async function saveSessionString(
  sessionFilePath: string,
  sessionString: string,
): Promise<void> {
  const trimmedSession = sessionString.trim();
  if (trimmedSession.length === 0) {
    throw new SessionError("Refusing to save an empty Telegram session string");
  }

  try {
    const directoryPath = path.dirname(sessionFilePath);
    await mkdir(directoryPath, { recursive: true });
    await writeFile(sessionFilePath, `${trimmedSession}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch (error) {
    throw new SessionError(
      `Could not save session file at ${sessionFilePath}`,
      error,
    );
  }
}
