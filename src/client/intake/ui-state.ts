/**
 * Open/closed state of the agent-command panel, per Session.
 *
 * The panel is opened by a *command* (the `+` menu entry runs an action) and
 * rendered by a *slot* (the composer overlay). Those are two different React
 * trees with no shared parent, so the state they share cannot be props: it is
 * this little external store, read through `useSyncExternalStore` by the
 * renderer and written by the action.
 *
 * Per Session, because the overlay slot is session-scoped and a person can have
 * two Sessions open: opening the panel in one must not open it in the other.
 *
 * @module all-agents-in-dsh/client/intake/ui-state
 */

/**
 * Which Sessions currently show the agent-command panel.
 *
 * The snapshot is a boolean per Session (a primitive), so the store satisfies the
 * `useSyncExternalStore` contract without allocating a new object per read.
 */
export class IntakePanelState {
  private readonly open = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private disposed = false

  /** Subscribe to open/close changes (`useSyncExternalStore` contract). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Whether one Session's panel is showing.
   *
   * @param sessionId - DSH Session identity.
   * @returns true while the panel is open.
   */
  readonly isOpen = (sessionId: string): boolean => this.open.has(sessionId)

  /**
   * Show one Session's panel.
   *
   * @param sessionId - DSH Session identity.
   */
  show(sessionId: string): void {
    if (this.disposed || this.open.has(sessionId)) return
    this.open.add(sessionId)
    this.publish()
  }

  /**
   * Hide one Session's panel.
   *
   * @param sessionId - DSH Session identity.
   */
  hide(sessionId: string): void {
    if (!this.open.delete(sessionId)) return
    this.publish()
  }

  /** Stop publishing; a reload must not leave a listener pointing at the closed store. */
  dispose(): void {
    this.disposed = true
    this.open.clear()
    this.listeners.clear()
  }

  /** Notify every mounted panel once. */
  private publish(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        // One faulty subscriber (a component React already unmounted) must not
        // stop the others from learning the new state.
        console.error('[aaid] intake panel listener failed:', error)
      }
    }
  }
}
