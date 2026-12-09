/**
 * Per-Session diagnostics, never model-visible.
 *
 * The Host logger already carries stack traces where they belong; this module
 * exists so the browser half can show *why* an agent is unavailable without
 * exposing a Node stack to a plugin page. Every entry is bounded so a broken
 * daemon that repeats itself cannot grow the plugin's memory without limit.
 *
 * @module all-agents-in-dsh/host/log
 */

import { appendFileSync } from 'node:fs'

/** One bounded diagnostic ring shared by the Host and the settings page. */
export class DiagnosticLog {
  private readonly entries: string[] = []
  private sequence = 0

  private sink: ((level: 'debug' | 'info' | 'warn' | 'error', message: string) => void) | undefined

  /** Optional append-only mirror; the CI lane points it at an uploaded artifact. */
  private file: string | undefined

  /**
   * @param capacity - number of retained lines.
   */
  constructor(private readonly capacity = 200) {}

  /**
   * Mirror every later line to the Host logger.
   *
   * Attached after construction because the sink needs a live plugin context,
   * while the log itself has to exist from the first field initialiser on.
   *
   * @param sink - receiver of the level and message.
   */
  attach(sink: (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void): void {
    this.sink = sink
  }

  /**
   * Mirror every later line to an append-only file.
   *
   * Why a file: the cordis logger in a `dsh web` profile is buffered and never
   * printed, so a CI run has no Host-side record at all unless the plugin writes
   * one. `AAID_LOG_FILE` is a deployment/CI fact like `AAID_PASEO_URL`, not user
   * state, which is why it is read from the environment rather than configured in
   * the profile (ADR-010). Any failure disables the mirror instead of breaking the
   * plugin: diagnostics must never be able to take the conversation down.
   *
   * @param file - absolute path to append to.
   */
  attachFile(file: string): void {
    this.file = file
    try {
      appendFileSync(file, `# all-agents-in-dsh diagnostics ${new Date().toISOString()}\n`)
    } catch {
      this.file = undefined
    }
  }

  /** Append one line and mirror it to the Host logger. */
  add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    const line = `${new Date().toISOString()} ${level} ${message}`
    this.entries.push(line)
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity)
    this.sequence += 1
    if (this.file !== undefined) {
      try {
        appendFileSync(this.file, `${line}\n`)
      } catch {
        this.file = undefined
      }
    }
    this.sink?.(level, message)
  }

  /** Newest-last copy for the settings page. */
  list(): readonly string[] {
    return [...this.entries]
  }

  /** Monotone counter, so a poller can tell "nothing new" from "same size". */
  get revision(): number {
    return this.sequence
  }
}
