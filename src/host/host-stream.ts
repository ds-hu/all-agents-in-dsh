/**
 * Host transport and SSE frame endpoint.
 *
 * One class owns the authenticated registration (`transport.ts`), the
 * monotone frame sequence, the ready/connection/catalog dedupe keys and every
 * frame the coordinator publishes. Lifecycle wiring and connection management
 * call these methods instead of touching an `AaidTransport` or building frame
 * literals themselves.
 *
 * @module all-agents-in-dsh/host/host-stream
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AaidDaemonView, AaidSessionView, AaidStatusView, AaidStreamFrame } from '../shared/protocol.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalogSnapshot } from './paseo/catalog.js'
import { DEFAULT_HOST_ID, type PaseoPoolStatus } from './paseo/host-pool.js'
import { catalogPayloadOf } from './rpc-views.js'
import {
  registerAaidTransport,
  type AaidDispatch, type AaidTransport, type AaidTransportDisposer, type AaidTransportHostContext,
} from './transport.js'

/** Facts the stream needs that only the coordinator can answer live. */
export interface HostStreamDeps {
  readonly log: DiagnosticLog
  /** Activation epoch; every reload starts a new one. */
  readonly epoch: number
  readonly statusView: () => AaidStatusView
  readonly catalog: () => PaseoCatalogSnapshot
  readonly daemon: () => Promise<AaidDaemonView>
}

/** SSE/transport facade of one AAID Host activation. */
export class HostStream {
  private transport: AaidTransport | undefined
  private transportDispose: AaidTransportDisposer | undefined
  private seq = 0
  private lastConnectionKey = ''
  private lastCatalogKey = ''

  constructor(private readonly deps: HostStreamDeps) {}

  /** Register the RPC channel and SSE route under the owner-scoped context. */
  start(ctx: Context, dispatch: AaidDispatch): void {
    // The owner scope must inject `webServer`: Connection resolves that service through
    // the explicit owner when it mounts the SSE route. A headless profile has no
    // webServer; there the transport falls back to `connection.rpc.handle` (owner omitted).
    const run = (scope: Context, owner: Context | undefined): void => {
      scope.effect(() => {
        let dispose: AaidTransportDisposer | undefined
        let cancelled = false
        void registerAaidTransport(scope as unknown as AaidTransportHostContext, {
          dispatch,
          ...(owner === undefined ? { forceRpcHandle: true } : { owner }),
          onWarn: (message) => this.deps.log.add('warn', message),
          onTransport: (transport) => { this.transport = transport },
        }).then((d) => {
          if (cancelled) { void d().catch(() => undefined); return }
          dispose = d; this.transportDispose = d; this.publishReady()
        }).catch((error: unknown) => this.deps.log.add('warn', `aaid: transport registration failed: ${errorMessage(error)}`))
        return () => { cancelled = true; void dispose?.().catch(() => undefined) }
      }, 'aaid: transport')
    }
    if (ctx.get('webServer') !== undefined) {
      ctx.inject(['connection', 'webServer'], (scope) => run(scope, scope as Context))
    } else {
      ctx.inject(['connection'], (scope) => run(scope, undefined))
    }
  }

  /** Remove both registrations; idempotent. */
  async stop(): Promise<void> {
    await this.transportDispose?.().catch(() => undefined)
  }

  /** Publish a local-daemon state change. */
  publishDaemon(daemon: AaidDaemonView): void {
    this.broadcast({ type: 'daemon', seq: this.nextSeq(), daemon })
  }

  /** Publish one partial Session patch. */
  publishSessionPatch(sessionId: string, patch: Partial<AaidSessionView>): void {
    this.broadcast({ type: 'session-patch', seq: this.nextSeq(), sessionId, patch })
  }

  /** Publish a pool change, deduped by the coarse facts the client renders. */
  publishConnection(status: PaseoPoolStatus): void {
    const primary = status.hosts.find((host) => host.hostId === DEFAULT_HOST_ID) ?? status.hosts[0]
    const key = `${status.state}|${status.connected}|${primary?.error ?? ''}|${primary?.version ?? ''}`
    if (key === this.lastConnectionKey) return
    this.lastConnectionKey = key
    this.broadcast({
      type: 'connection', seq: this.nextSeq(), connection: status.state, connected: status.connected,
      ...(primary?.error === undefined ? {} : { error: primary.error }),
    })
  }

  /** Publish a catalog snapshot, deduped by its wire payload. */
  publishCatalog(snapshot: PaseoCatalogSnapshot): void {
    const payload = catalogPayloadOf(snapshot)
    const key = JSON.stringify(payload)
    if (key === this.lastCatalogKey) return
    this.lastCatalogKey = key
    this.broadcast({ type: 'catalog', seq: this.nextSeq(), providers: payload.providers, ...(payload.refreshedAt === undefined ? {} : { refreshedAt: payload.refreshedAt }) })
  }

  /** Forget the last connection frame so a reconnected pool always publishes. */
  resetConnectionKey(): void {
    this.lastConnectionKey = ''
  }

  private publishReady(): void {
    const base = { type: 'ready' as const, seq: this.nextSeq(), epoch: this.deps.epoch, status: this.deps.statusView(), catalog: catalogPayloadOf(this.deps.catalog()) }
    void this.deps.daemon().then((daemon) => {
      this.broadcast({ ...base, daemon })
    }).catch(() => {
      this.broadcast(base)
    })
  }

  private nextSeq(): number {
    this.seq += 1
    return this.seq
  }

  private broadcast(frame: AaidStreamFrame): void {
    this.transport?.broadcast(frame)
  }
}

/** Human-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
