/**
 * Telegram FloodWait detection and bounded retry helper.
 */

import { RateLimitExhaustedError } from "./errors.js";
import type { Logger } from "./logger.js";

const FLOOD_WAIT_MESSAGE_PATTERN = /FLOOD_WAIT_(\d+)/i;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_MAX_WAIT_SECONDS = 600;
const EXTRA_WAIT_BUFFER_SECONDS = 1;

/** Options controlling how a Telegram call retries on FloodWait responses. */
export interface FloodWaitRetryOptions {
  readonly operationName: string;
  readonly logger: Logger;
  readonly maxAttempts?: number | undefined;
  readonly maxWaitSeconds?: number | undefined;
  readonly sleepMs?: ((milliseconds: number) => Promise<void>) | undefined;
}

function defaultSleepMs(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/** Extracts required wait seconds from a GramJS FloodWait error, or null if unrelated. */
export function extractFloodWaitSeconds(error: unknown): number | null {
  if (error === null || typeof error !== "object") {
    return null;
  }

  const candidate = error as {
    seconds?: unknown;
    errorMessage?: unknown;
    message?: unknown;
  };

  if (typeof candidate.seconds === "number" && candidate.seconds >= 0) {
    return Math.ceil(candidate.seconds);
  }

  const text = [candidate.errorMessage, candidate.message]
    .filter((part): part is string => typeof part === "string")
    .join(" ");

  const match = FLOOD_WAIT_MESSAGE_PATTERN.exec(text);
  if (!match || !match[1]) {
    return null;
  }

  return Number.parseInt(match[1], 10);
}

/** Runs an async Telegram operation, sleeping and retrying if Telegram returns FloodWait. */
export async function runWithFloodWaitRetry<Result>(
  operation: () => Promise<Result>,
  options: FloodWaitRetryOptions,
): Promise<Result> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const maxWaitSeconds = options.maxWaitSeconds ?? DEFAULT_MAX_WAIT_SECONDS;
  const sleepMs = options.sleepMs ?? defaultSleepMs;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const waitSeconds = extractFloodWaitSeconds(error);
      if (waitSeconds === null) {
        throw error;
      }

      if (waitSeconds > maxWaitSeconds) {
        throw new RateLimitExhaustedError(
          `FloodWait of ${waitSeconds}s exceeds safety cap of ${maxWaitSeconds}s`,
          { operationName: options.operationName, waitSeconds, maxWaitSeconds },
          error,
        );
      }

      if (attempt === maxAttempts) {
        throw new RateLimitExhaustedError(
          `FloodWait retry limit reached after ${maxAttempts} attempts`,
          { operationName: options.operationName, attempt, waitSeconds },
          error,
        );
      }

      const sleepDurationMs = (waitSeconds + EXTRA_WAIT_BUFFER_SECONDS) * 1000;
      options.logger.warn("Hit Telegram FloodWait; pausing before retry", {
        operationName: options.operationName,
        attempt,
        waitSeconds,
      });
      await sleepMs(sleepDurationMs);
    }
  }

  throw new RateLimitExhaustedError(
    `FloodWait retry loop exited unexpectedly for ${options.operationName}`,
  );
}
