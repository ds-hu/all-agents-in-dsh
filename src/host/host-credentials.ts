/**
 * Daemon credential resolution and the settings-page credential actions.
 *
 * The pool asks {@link HostCredentials.fetch} for the token on every dial; the
 * RPC layer asks for presence/writability and for set/clear. Only this class
 * knows the configured-reference → daemon-env fallback order and tracks
 * whether a value was actually resolved, so no secret ever reaches a view.
 *
 * @module all-agents-in-dsh/host/host-credentials
 */
import type { Context } from '@deepseek-ai/cordis'
import { AAID_ERROR_CODES, type AaidCredentialView } from '../shared/protocol.js'
import type { Config } from './config.js'
import { clearCredentialOf, credentialViewOf, readCredentialOf, setCredentialOf, type CredentialStorePort } from './credential-target.js'
import { AaidDispatchError } from './dispatch-error.js'
import type { DiagnosticLog } from './log.js'
import type { SettingsStore } from './settings-store.js'

/** Construction seams for {@link HostCredentials}; every read stays live. */
export interface HostCredentialsDeps {
  readonly ctx: Context
  readonly config: Config
  readonly settings: SettingsStore
  readonly log: DiagnosticLog
}

/** Resolves the daemon token and answers the credential RPCs. */
export class HostCredentials {
  private presence = false

  constructor(private readonly deps: HostCredentialsDeps) {}

  /** Whether the last resolve/set/clear saw a configured value. */
  get configured(): boolean {
    return this.presence
  }

  /** Credentials priority: the configured reference/record → daemon env ref. */
  async fetch(hostId: string): Promise<string | undefined> {
    const store = this.store()
    try {
      const configured = await readCredentialOf(store, this.deps.settings.state.credentialRef)
      if (configured !== undefined) { this.presence = true; return configured }
      const envName = (this.deps.config.daemonPasswordEnv ?? '').trim() || 'PASEO_PASSWORD'
      const resolved = await readCredentialOf(store, envName)
      if (resolved !== undefined) { this.presence = true; return resolved }
    } catch (error) {
      this.deps.log.add('debug', `aaid: credential lookup for ${hostId} failed: ${errorMessage(error)}`)
    }
    return undefined
  }

  /** Credential presence/writability for the settings page (no secret value). */
  async view(): Promise<AaidCredentialView> {
    return credentialViewOf(this.store(), this.deps.settings.state.credentialRef)
  }

  /** Store one secret under the configured ref/record key and report presence. */
  async set(value: string): Promise<AaidCredentialView> {
    if (value.length === 0) throw new AaidDispatchError(AAID_ERROR_CODES.BadRequest, 'the credential value is empty')
    const view = await setCredentialOf(this.store(), this.deps.settings.state.credentialRef, value)
    this.presence = view.configured
    this.deps.log.add('info', `aaid: credential ${view.ref} updated (${view.kind})`)
    return view
  }

  /** Remove the configured credential and report the remaining presence. */
  async clear(): Promise<AaidCredentialView> {
    const view = await clearCredentialOf(this.store(), this.deps.settings.state.credentialRef)
    this.presence = view.configured
    this.deps.log.add('info', `aaid: credential ${view.ref} cleared (${view.kind})`)
    return view
  }

  private store(): CredentialStorePort | undefined {
    return this.deps.ctx.get('credentials') as unknown as CredentialStorePort | undefined
  }
}

/** Human-facing message for any thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
