/**
 * Host transport and SSE frame endpoint.
 *
 * @module all-agents-in-dsh/host/host-stream
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AaidBackgroundItemView, AaidQueueRowView, AaidSessionView, AaidStatusView, AaidStreamFrame } from '../shared/protocol.js'
import type { DiagnosticLog } from './log.js'
import type { PaseoCatalogSnapshot } from './paseo/catalog.js'
import type { EmbeddedEngineStatus } from './paseo/embedded-engine.js'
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

  /** Publish one partial Session patch. */
  publishSessionPatch(sessionId: string, patch: Partial<AaidSessionView>): void {
    this.broadcast({ type: 'session-patch', seq: this.nextSeq(), sessionId, patch })
  }

  /** Publish a live queue snapshot for one Session. */
  publishQueue(sessionId: string, queue: readonly AaidQueueRowView[], held: boolean): void {
    this.broadcast({ type: 'queue', seq: this.nextSeq(), sessionId, queue, held })
  }

  /** Publish a live background-work snapshot for one Session. */
  publishBackground(sessionId: string, background: readonly AaidBackgroundItemView[]): void {
    this.broadcast({ type: 'background', seq: this.nextSeq(), sessionId, background })
  }

  /** Publish a user-facing banner frame. */
  publishBanner(level: 'info' | 'warning' | 'error', message: string): void {
    this.broadcast({ type: 'banner', seq: this.nextSeq(), level, message })
  }

  /** Publish an embedded-engine state change, deduped by coarse status facts. */
  publishConnection(status: EmbeddedEngineStatus): void {
    const key = `${status.state}|${status.connected}|${status.error ?? ''}|${status.version ?? ''}`
    if (key === this.lastConnectionKey) return
    this.lastConnectionKey = key
    this.broadcast({
      type: 'connection', seq: this.nextSeq(), connection: status.state, connected: status.connected,
      ...(status.error === undefined ? {} : { error: status.error }),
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

  private publishReady(): void {
    this.broadcast({
      type: 'ready',
      seq: this.nextSeq(),
      epoch: this.deps.epoch,
      status: this.deps.statusView(),
      catalog: catalogPayloadOf(this.deps.catalog()),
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
