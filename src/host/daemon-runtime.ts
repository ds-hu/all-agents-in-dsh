/**
 * Local Paseo daemon lifecycle: one probe/control controller, rebuilt when the
 * home/bin/control settings change, with a single broadcast subscription.
 *
 * The coordinator should not know how a daemon view is produced or when the
 * watcher restarts; it only asks this runtime for probes, verbs and updates.
 *
 * @module all-agents-in-dsh/host/daemon-runtime
 */

import { DaemonController, type DaemonVerb } from './paseo/daemon-controller.js'
import { resolvePaseoHome } from './paseo/target.js'
import type { DiagnosticLog } from './log.js'
import type { SettingsStore } from './settings-store.js'
import type { AaidDaemonView } from '../shared/protocol.js'

/** Live connection facts the daemon controller reports in its view. */
interface DaemonConnection { readonly transport: string; readonly version?: string }

/** Dependencies of the daemon runtime; all reads are live. */
export interface DaemonRuntimeDeps {
  readonly settings: SettingsStore
  readonly log: DiagnosticLog
  readonly connection: () => DaemonConnection
  readonly onUpdate: (view: AaidDaemonView) => void
}

/** One daemon controller plus its watcher subscription. */
export class DaemonRuntime {
  private controller: DaemonController
  private dispose: (() => void) | undefined

  constructor(private readonly deps: DaemonRuntimeDeps) {
    this.controller = this.create()
    this.watch()
  }

  /** Create a controller from the current settings state. */
  private create(): DaemonController {
    const state = this.deps.settings.state
    return new DaemonController({
      home: resolvePaseoHome(state.paseoHome),
      bin: state.daemonBin,
      controlEnabled: state.daemonControlEnabled,
      timeoutMs: state.daemonControlTimeoutMs,
      logger: this.deps.log,
      connection: this.deps.connection,
    })
  }

  /** Re-subscribe the watcher, emitting each view to the coordinator. */
  private watch(): void {
    this.dispose?.()
    this.dispose = this.controller.onChange((view) => { this.deps.onUpdate(view) })
    this.controller.watch()
  }

  /** Rebuild after a home/bin/control change; the old watcher is released first. */
  rebuild(): void {
    this.dispose?.()
    this.dispose = undefined
    this.controller.dispose()
    this.controller = this.create()
    this.watch()
  }

  /** Probe once without changing the watcher. */
  probe(): ReturnType<DaemonController['probe']> { return this.controller.probe() }

  /** Run one control verb and publish the resulting view. */
  async run(action: DaemonVerb): Promise<AaidDaemonView> {
    const view = await this.controller.run(action)
    this.deps.onUpdate(view)
    return view
  }

  /** Tail the controller's log ring. */
  async logs(limit: number): Promise<readonly string[]> { return await this.controller.logs(limit) }

  /** Stop the watcher and dispose the controller. */
  close(): void {
    this.dispose?.()
    this.dispose = undefined
    this.controller.dispose()
  }
}
