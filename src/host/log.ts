/**
 * Per-Session diagnostics, never model-visible, pulled on demand.
 *
 * The Host logger already carries stack traces where they belong; this module
 * exists so the browser half can show *why* an agent is unavailable without
 * exposing a Node stack to a plugin page. It is a bounded ring: a broken
 * daemon repeating itself cannot grow plugin memory without limit.
 *
 * Pull, never broadcast: `add()` only appends to the ring (and to the optional
 * mirrors below). Nothing here pushes to a client or fires an event per
 * operation. A consumer that wants fresh lines polls `since(revision)` and
 * receives exactly the entries newer than the revision it last saw, which is
 * how the settings page replaces its old whole-log re-reads.
 *
 * @module all-agents-in-dsh/host/log
 */

import { appendFileSync } from 'node:fs'

/** Severity of one diagnostic line; mirrors the Host logger's levels. */
export type DiagnosticLevel = 'debug' | 'info' | 'warn' | 'error'

/** One retained diagnostic line with its monotone revision. */
export interface DiagnosticEntry {
  /** Monotone 1-based revision assigned on append; unique and increasing. */
  readonly revision: number
  /** Severity passed to {@link DiagnosticLog.add}. */
  readonly level: DiagnosticLevel
  /** Message passed to {@link DiagnosticLog.add}, unchanged. */
  readonly message: string
  /** ISO timestamp captured on append. */
  readonly at: string
  /** Formatted line `` `${at} ${level} ${message}` ``, as returned by `list()`. */
  readonly line: string
}

/** Result of a {@link DiagnosticLog.since} pull. */
export interface DiagnosticSince {
  /** Current head revision; pass it back to `since()` on the next poll. */
  readonly revision: number
  /** Retained entries with `revision > requested`, oldest first. */
  readonly entries: readonly DiagnosticEntry[]
  /**
   * `true` when some requested entries were already evicted from the ring,
   * so `entries` starts later than requested and the consumer missed lines.
   */
  readonly truncated: boolean
}

/** Default number of retained lines when no capacity is given. */
const DEFAULT_CAPACITY = 200

/** Redact common credential/secret shapes before storing or exporting diagnostics. */
export function redactSensitive(input: string): string {
  return input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{12,}\b/g, 'gh_[REDACTED]')
    .replace(/\bxox[bpars]-[A-Za-z0-9-]{8,}\b/g, 'xox-[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]')
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret)=)[^&\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(\b(?:api[_-]?key|password|secret|access[_-]?token|auth[_-]?token|authorization|cookie)\b["']?\s*[:=]\s*["']?)([^\s"',;}\]]+)/gi, '$1[REDACTED]')
}

/**
 * Bounded diagnostic ring shared by the Host and the settings page.
 *
 * Compatibility note: `add`/`list`/`revision`/`attach`/`attachFile` keep the
 * exact semantics the current Host code uses (formatted string lines,
 * newest-last). `since`/`entries` are the new pull API; new code should
 * prefer them and must not broadcast on every `add`.
 */
export class DiagnosticLog {
  private readonly entries: DiagnosticEntry[] = [];
  private sequence = 0;
  private sink: ((level: DiagnosticLevel, message: string) => void) | undefined;
  /** Optional append-only file mirror; disabled silently on any failure. */
  private file: string | undefined;

  /**
   * @param capacity - maximum retained lines; the newest are kept.
   */
  constructor(private readonly capacity: number = DEFAULT_CAPACITY) {}

  /**
   * Mirror every later line to the Host logger.
   *
   * Attached after construction because the sink needs a live plugin context,
   * while the log itself has to exist from the first field initialiser on.
   * A throwing sink is swallowed: diagnostics must never break a conversation.
   *
   * @param sink - receiver of the level and message.
   */
  attach(sink: (level: DiagnosticLevel, message: string) => void): void {
    this.sink = sink;
  }

  /**
   * Mirror every later line to an append-only file.
   *
   * Why a file: the Cordis logger in a `dsh web` profile is buffered and never
   * printed, so a CI run has no Host-side record at all unless the plugin writes
   * one. Any failure (e.g. a missing directory) disables the mirror instead of
   * throwing: the ring keeps recording regardless.
   *
   * @param file - absolute path to append to.
   */
  attachFile(file: string): void {
    this.file = file;
    try {
      appendFileSync(file, `# all-agents-in-dsh diagnostics ${new Date().toISOString()}\n`);
    } catch {
      this.file = undefined;
    }
  }

  /**
   * Append one line, evicting the oldest lines beyond capacity, then mirror it
   * to the file (if attached) and the sink (if attached). Never broadcasts.
   *
   * @param level - severity of the line.
   * @param message - diagnostic text.
   */
  add(level: DiagnosticLevel, message: string): void {
    this.sequence += 1;
    const at = new Date().toISOString();
    const safeMessage = redactSensitive(message);
    const entry: DiagnosticEntry = { revision: this.sequence, level, message: safeMessage, at, line: `${at} ${level} ${safeMessage}` };
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - Math.max(0, this.capacity));
    }
    if (this.file !== undefined) {
      try {
        appendFileSync(this.file, `${entry.line}\n`);
      } catch {
        this.file = undefined;
      }
    }
    try {
      this.sink?.(level, safeMessage);
    } catch {
      // A broken sink must not take the caller down with it.
    }
  }

  /** Newest-last formatted lines, for existing callers (settings/catalog status). */
  list(): readonly string[] {
    return this.entries.map((entry) => entry.line);
  }

  /** All retained entries, oldest first, as independent copies. */
  entriesList(): readonly DiagnosticEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  /**
   * Pull every retained entry newer than `revision`, oldest first.
   *
   * @param revision - last revision the caller saw (`0` for everything retained).
   * @returns the newer entries, the current head revision, and whether the
   *   caller missed evicted lines (`truncated` when the oldest retained
   *   revision is already past `revision + 1`).
   */
  since(revision: number): DiagnosticSince {
    const after = Number.isFinite(revision) ? Math.max(0, Math.floor(revision)) : 0;
    const oldest = this.entries[0];
    const truncated = oldest !== undefined && after > 0 && after + 1 < oldest.revision;
    return {
      revision: this.sequence,
      entries: this.entries.filter((entry) => entry.revision > after).map((entry) => ({ ...entry })),
      truncated,
    };
  }

  /** Monotone head revision, so a poller can tell "nothing new" from "same size". */
  get revision(): number {
    return this.sequence;
  }
}
