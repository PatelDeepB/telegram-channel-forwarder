/**
 * Bounded in-memory ring buffer storing recent redacted logs for the Dashboard UI.
 */

import type { LogEntry } from "./logger.js";

const DEFAULT_MAX_ENTRIES = 250;

/** Thread-safe single-process ring buffer of recent structured log entries. */
export class LogBuffer {
  private readonly maxEntries: number;
  private entries: LogEntry[] = [];

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  /** Appends a redacted log entry, evicting the oldest if full. */
  push(entry: LogEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries);
    }
  }

  /** Returns recent entries newest-first (capped by `limit`). */
  list(limit = 100): readonly LogEntry[] {
    const safeLimit = Math.max(1, Math.min(limit, this.maxEntries));
    return this.entries.slice(-safeLimit).reverse();
  }

  /** Clears all buffered log entries. */
  clear(): void {
    this.entries = [];
  }
}
