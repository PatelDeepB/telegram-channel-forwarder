/**
 * Atomic JSON file persistence for tracking the last forwarded message ID.
 * Validates source/target chat bindings so changing chats never reuses a stale cursor.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { CheckpointError } from "./errors.js";
import { toMessageId, type CheckpointState, type MessageId } from "./types.js";

const checkpointSchema = z.object({
  lastForwardedMessageId: z.number().int().positive(),
  updatedAtIso: z.string().datetime(),
  sourceChat: z.string().optional(),
  targetChat: z.string().optional(),
});

/** Optional chat binding verified when loading a checkpoint. */
export interface CheckpointChatBinding {
  readonly sourceChat: string;
  readonly targetChat: string;
}

/** Loads the saved forwarding checkpoint, validating optional chat bindings. */
export async function loadCheckpoint(
  filePath: string,
  expectedBinding?: CheckpointChatBinding,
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

  if (expectedBinding) {
    const savedSource = validation.data.sourceChat?.toLowerCase();
    const savedTarget = validation.data.targetChat?.toLowerCase();
    const expectedSource = expectedBinding.sourceChat.toLowerCase();
    const expectedTarget = expectedBinding.targetChat.toLowerCase();

    const hasSourceMismatch = savedSource !== undefined && savedSource !== expectedSource;
    const hasTargetMismatch = savedTarget !== undefined && savedTarget !== expectedTarget;
    if (hasSourceMismatch || hasTargetMismatch) {
      throw new CheckpointError(
        `Checkpoint at ${filePath} belongs to a different chat pair (${savedSource ?? "?"} -> ${savedTarget ?? "?"}). Delete or reset the checkpoint before reusing this route.`,
        { filePath, expectedSource, expectedTarget },
      );
    }
  }

  return {
    lastForwardedMessageId: toMessageId(validation.data.lastForwardedMessageId),
    updatedAtIso: validation.data.updatedAtIso,
    sourceChat: validation.data.sourceChat,
    targetChat: validation.data.targetChat,
  };
}

/** Atomically saves the latest forwarded message ID using temp-file rename. */
export async function saveCheckpoint(
  filePath: string,
  lastForwardedMessageId: MessageId,
  binding?: CheckpointChatBinding,
): Promise<CheckpointState> {
  const state: CheckpointState = {
    lastForwardedMessageId,
    updatedAtIso: new Date().toISOString(),
    ...(binding
      ? { sourceChat: binding.sourceChat, targetChat: binding.targetChat }
      : {}),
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
