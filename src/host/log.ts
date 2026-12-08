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

/** One bounded diagnostic ring shared by the Host and the settings page. */
export class DiagnosticLog {
  private readonly entries: string[] = []
  private sequence = 0

  /**
   * @param capacity - number of retained lines.
   * @param sink - Host logger sink, when one is mounted.
   */
  constructor(
    private readonly capacity = 200,
    private readonly sink?: (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void,
  ) {}

  /** Append one line and mirror it to the Host logger. */
  add(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    this.entries.push(`${new Date().toISOString()} ${level} ${message}`)
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity)
    this.sequence += 1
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
