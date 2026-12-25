/**
 * Atomic JSON file persistence for tracking the last forwarded message ID.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { CheckpointError } from "./errors.js";
import { toMessageId, type CheckpointState, type MessageId } from "./types.js";

const checkpointSchema = z.object({
  lastForwardedMessageId: z.number().int().positive(),
  updatedAtIso: z.string().datetime(),
});

/** Loads the saved forwarding checkpoint, or returns null if none exists yet. */
export async function loadCheckpoint(
  filePath: string,
): Promise<CheckpointState | null> {
  let rawContent: string;
  try {
    rawContent = await readFile(filePath, "utf8");
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError.code === "ENOENT") {
      return null;
    }
    throw new CheckpointError(
      `Failed to read checkpoint file at ${filePath}`,
      { filePath },
      error,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawContent);
  } catch (error) {
    throw new CheckpointError(
      `Checkpoint file at ${filePath} contains invalid JSON`,
      { filePath },
      error,
    );
  }

  const validation = checkpointSchema.safeParse(parsedJson);
  if (!validation.success) {
    throw new CheckpointError(
      `Checkpoint file at ${filePath} failed schema validation`,
      { filePath },
      validation.error,
    );
  }

  return {
    lastForwardedMessageId: toMessageId(validation.data.lastForwardedMessageId),
    updatedAtIso: validation.data.updatedAtIso,
  };
}

/** Atomically saves the latest forwarded message ID using temp-file rename. */
export async function saveCheckpoint(
  filePath: string,
  lastForwardedMessageId: MessageId,
): Promise<CheckpointState> {
  const state: CheckpointState = {
    lastForwardedMessageId,
    updatedAtIso: new Date().toISOString(),
  };

  const directoryPath = path.dirname(filePath);
  const tempFilePath = `${filePath}.tmp`;

  try {
    await mkdir(directoryPath, { recursive: true });
    await writeFile(tempFilePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(tempFilePath, filePath);
  } catch (error) {
    throw new CheckpointError(
      `Failed to persist checkpoint file at ${filePath}`,
      { filePath, lastForwardedMessageId },
      error,
    );
  }

  return state;
}
