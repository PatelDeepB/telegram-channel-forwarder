/**
 * Domain-specific error hierarchy for explicit error handling and categorization.
 */

export interface AppErrorOptions {
  readonly code: string;
  readonly context?: Readonly<Record<string, unknown>> | undefined;
  readonly cause?: unknown;
}

/** Base error class carrying a machine-readable code and structured context. */
export class AppError extends Error {
  readonly code: string;
  readonly context: Readonly<Record<string, unknown>>;
  override readonly cause: unknown;

  constructor(message: string, options: AppErrorOptions) {
    super(message);
    this.name = new.target.name;
    this.code = options.code;
    this.context = options.context ?? {};
    this.cause = options.cause;
  }
}

/** Raised when environment variables or configuration fail boundary validation. */
export class ConfigValidationError extends AppError {
  constructor(message: string, context?: Readonly<Record<string, unknown>>) {
    super(message, { code: "CONFIG_VALIDATION_ERROR", context });
  }
}

/** Raised when the Telegram session cannot be read, saved, or authenticated. */
export class SessionError extends AppError {
  constructor(message: string, cause?: unknown) {
    super(message, { code: "SESSION_ERROR", cause });
  }
}

/** Raised when reading or writing the forwarding checkpoint fails. */
export class CheckpointError extends AppError {
  constructor(
    message: string,
    context?: Readonly<Record<string, unknown>>,
    cause?: unknown,
  ) {
    super(message, { code: "CHECKPOINT_ERROR", context, cause });
  }
}

/** Raised when Telegram blocks forwarding due to content protection (noforwards). */
export class ContentProtectedError extends AppError {
  constructor(
    message: string,
    context?: Readonly<Record<string, unknown>>,
    cause?: unknown,
  ) {
    super(message, { code: "CONTENT_PROTECTED", context, cause });
  }
}

/** Raised when forwarding a batch of messages fails for an operational reason. */
export class ForwardingError extends AppError {
  readonly isRecoverable: boolean;

  constructor(
    message: string,
    options: {
      readonly isRecoverable: boolean;
      readonly context?: Readonly<Record<string, unknown>> | undefined;
      readonly cause?: unknown;
    },
  ) {
    super(message, {
      code: "FORWARDING_ERROR",
      context: options.context,
      cause: options.cause,
    });
    this.isRecoverable = options.isRecoverable;
  }
}

/** Raised when Telegram rate-limit retries are exhausted or exceed the safety cap. */
export class RateLimitExhaustedError extends AppError {
  constructor(
    message: string,
    context?: Readonly<Record<string, unknown>>,
    cause?: unknown,
  ) {
    super(message, { code: "RATE_LIMIT_EXHAUSTED", context, cause });
  }
}
