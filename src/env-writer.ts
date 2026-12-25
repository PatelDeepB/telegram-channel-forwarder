/**
 * Safe `.env` file updater preserving existing comments and unrelated settings.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/** Merges key/value updates into existing `.env` content without mutating other lines. */
export function mergeEnvContent(
  existingContent: string,
  updates: Readonly<Record<string, string>>,
): string {
  const lines = existingContent.length > 0 ? existingContent.split(/\r?\n/) : [];
  const remainingKeys = new Set(Object.keys(updates));
  const updatedLines = lines.map((line) => {
    const match = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
    const key = match?.[1];
    if (key !== undefined && remainingKeys.has(key)) {
      remainingKeys.delete(key);
      return `${key}=${updates[key] ?? ""}`;
    }
    return line;
  });

  if (updatedLines.length > 0 && updatedLines[updatedLines.length - 1] !== "") {
    updatedLines.push("");
  }
  for (const key of remainingKeys) {
    updatedLines.push(`${key}=${updates[key] ?? ""}`);
  }
  return `${updatedLines.join("\n").replace(/\n+$/, "")}\n`;
}

/** Atomically writes key/value updates into a local `.env` file. */
export async function updateEnvFile(
  envFilePath: string,
  updates: Readonly<Record<string, string>>,
): Promise<void> {
  let existingContent = "";
  try {
    existingContent = await readFile(envFilePath, "utf8");
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError.code !== "ENOENT") {
      throw error;
    }
  }

  const nextContent = mergeEnvContent(existingContent, updates);
  const directoryPath = path.dirname(envFilePath);
  const tempPath = `${envFilePath}.tmp`;

  await mkdir(directoryPath, { recursive: true });
  await writeFile(tempPath, nextContent, { encoding: "utf8", mode: 0o600 });
  await rename(tempPath, envFilePath);
}
