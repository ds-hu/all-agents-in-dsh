/**
 * AAID settings surfaces: compact `settings.section` card + full page (§5).
 * Pure views: read {@link AaidGlobalStore} snapshot / passed settings; act via
 * store `connect`/`disconnect` and `onSave` only (no fetch/transport import).
 * The card's details button dispatches `aaid:open-settings` for the host.
 * @module all-agents-in-dsh/client/surfaces/settings
 */
import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidSettingsView, AaidStatusView } from '../../shared/protocol.js'
import { Button, Segmented, StateDot, type AaidStateDotState } from '../ui/primitives.js'
import type { SettingsPageProps, SettingsSectionProps } from './settings-types.js'

/** Custom event dispatched to ask the host to open the full settings page. */
export const AAID_OPEN_SETTINGS_EVENT = 'aaid:open-settings'
/** Diagnostics lines shown on the page (bounded tail of the status log). */
const DIAGNOSTICS_TAIL = 40

/**
 * Connection lifecycle → status-dot colour.
 * @param connection - daemon connection state.
 * @returns the dot state.
 */
function connectionDot(connection: AaidStatusView['connection']): AaidStateDotState {
  switch (connection) {
    case 'connected': return 'success'
    case 'connecting': case 'reconnecting': return 'ongoing'
    case 'failed': return 'error'
    case 'disconnected': return 'idle'
  }
}

/**
 * Displayable message for a thrown value.
 * @param error - caught value; @param fallback - used when it has no message.
 * @returns a non-empty message.
 */
function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return fallback
}

/**
 * Provider on/off in the draft. Empty stored list = every ready/loading
 * provider (host rule), so toggles show real state on a fresh install.
 * @param id - provider id; @param selected - stored selection.
 * @param readyOrLoading - provider readiness. @returns whether it is on.
 */
function providerEnabled(id: string, selected: readonly string[], readyOrLoading: boolean): boolean {
  return selected.length > 0 ? selected.includes(id) : readyOrLoading
}

/**
 * Next `enabledAgents` after one toggle, catalog order preserved; ids the
 * catalog no longer reports are kept so an outage can't erase a choice.
 * @param order - catalog ids; @param current - effective ids.
 * @param id - toggled provider; @param on - desired state. @returns next list.
 */
function toggledAgents(order: readonly string[], current: ReadonlySet<string>, id: string, on: boolean): string[] {
  const wanted = new Set(current)
  if (on) wanted.add(id); else wanted.delete(id)
  const next: string[] = []
  for (const pid of order) if (wanted.has(pid)) next.push(pid)
  for (const pid of wanted) if (!order.includes(pid)) next.push(pid)
  return next
}

/**
 * Compact `settings.section` card: title/description, connection dot, daemon
 * host, provider count, connect/disconnect, and a details button that
 * dispatches {@link AAID_OPEN_SETTINGS_EVENT}.
 * @param props - store + translator. @returns the section card.
 */
export function SettingsSection({ store, t }: SettingsSectionProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const status = state.status
  const connected = status?.connected === true
  const label = status === undefined ? t('state.loading') : connected ? t('settings.connected') : t('settings.disconnected')
  const providerCount = status?.providers.length ?? state.catalog?.providers.length ?? 0
  return (
    <section className="aaid-settings aaid-card-body" data-aaid-settings-section aria-label={t('settings.title')}>
      <div className="aaid-track-head">
        <span className="aaid-track-title">{t('settings.title')}</span>
        <span className="aaid-track-count" data-aaid-connection>
          <StateDot state={status === undefined ? 'ongoing' : connectionDot(status.connection)} label={label} /> {label}
        </span>
      </div>
      <p className="aaid-settings-desc">{t('settings.description')}</p>
      <p className="aaid-note" data-aaid-daemon-host>
        {status?.daemonUrl ?? ''}{status?.daemonVersion === undefined ? '' : ` · ${status.daemonVersion}`}
      </p>
      <p className="aaid-note" data-aaid-provider-count>
        {/* TODO(locale): settings.providerCount — "{count}" not in ui/locales.ts yet; literal until added. */}
        {String(providerCount)} · {t('settings.providers')}
      </p>
      {status?.error === undefined ? null : <p className="aaid-error-text" role="alert">{status.error}</p>}
      {state.lastError === undefined || state.lastError === status?.error ? null : <p className="aaid-error-text" role="alert">{state.lastError}</p>}
      <div className="aaid-card-actions">
        {connected ? (
          <Button variant="outline" size="sm" onClick={() => { void store.disconnect() }}>{t('settings.disconnect')}</Button>
        ) : (
          <Button variant="primary" size="sm" disabled={status === undefined} onClick={() => { void store.connect() }}>{t('settings.connect')}</Button>
        )}
        <Button variant="ghost" size="sm" aria-label={t('settings.title')} onClick={() => { window.dispatchEvent(new CustomEvent(AAID_OPEN_SETTINGS_EVENT)) }}>
          {/* TODO(locale): settings.openDetails — text not in ui/locales.ts yet; literal until added. */}
          Open details
        </Button>
      </div>
    </section>
  )
}

/** Local editable copy of persisted settings (seeded from `settings`). */
interface SettingsDraft {
  readonly daemonUrl: string
  readonly enabledAgents: readonly string[]
  readonly enabledAgentsMode: AaidSettingsView['enabledAgentsMode']
  readonly defaultAgent: string
  readonly defaultMode: string
  readonly activeTurnBehavior: AaidSettingsView['activeTurnBehavior']
}

/**
 * Seed the page draft from loaded settings (empty fields until they arrive).
 * @param settings - persisted settings. @returns the initial draft.
 */
function seedDraft(settings: AaidSettingsView | undefined): SettingsDraft {
  return {
    daemonUrl: settings?.daemonUrl ?? '',
    enabledAgents: settings?.enabledAgents ?? [],
    enabledAgentsMode: settings?.enabledAgentsMode ?? 'all-ready',
    defaultAgent: settings?.defaultAgent ?? '',
    defaultMode: (settings?.defaultModes ?? {})[settings?.defaultAgent ?? ''] ?? '',
    activeTurnBehavior: settings?.activeTurnBehavior ?? 'steer',
  }
}

/**
 * Full settings page: daemon URL, hosts, provider toggles + enabled scope
 * (when present in settings), default agent/mode, while-running behaviour,
 * credentials hint, bounded diagnostics with copy, save/reset. Draft is
 * local state; Save sends it as one `onSave` patch.
 * @param props - store, loaded settings, save callback, translator.
 * @returns the settings page.
 */
export function SettingsPage({ store, settings, onSave, t }: SettingsPageProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [draft, setDraft] = useState<SettingsDraft>(() => seedDraft(settings))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const status = state.status
  const providers = status?.providers ?? state.catalog?.providers ?? []
  const effective = new Set<string>()
  for (const p of providers) if (providerEnabled(p.id, draft.enabledAgents, p.status === 'ready' || p.status === 'loading')) effective.add(p.id)
  const hosts = settings?.hosts ?? []
  const diagnostics = (status?.diagnostics ?? []).slice(-DIAGNOSTICS_TAIL)
  const available = providers.filter(p => p.status === 'ready' || p.status === 'loading')
  const defaultModes = providers.find(p => p.id === draft.defaultAgent)?.modes ?? []

  /** Persist the whole draft as one patch; failures land in the error line. */
  const save = (): void => {
    if (settings === undefined || saving) return
    setSaving(true); setError(undefined)
    const patch: Partial<AaidSettingsView> = {
      daemonUrl: draft.daemonUrl.trim(),
      enabledAgents: [...draft.enabledAgents],
      enabledAgentsMode: draft.enabledAgentsMode,
      ...(draft.defaultAgent !== '' ? { defaultAgent: draft.defaultAgent } : {}),
      defaultModes: draft.defaultAgent !== '' && draft.defaultMode !== '' ? { [draft.defaultAgent]: draft.defaultMode } : (settings.defaultModes ?? {}),
      activeTurnBehavior: draft.activeTurnBehavior,
    }
    // TODO(locale): settings.saveFailed — not in ui/locales.ts yet; literal fallback until added.
    void onSave(patch).then(() => { setSaving(false) }).catch((cause: unknown) => { setSaving(false); setError(messageOf(cause, 'Could not save settings.')) })
  }
  /** Copy the visible diagnostics tail to the clipboard. */
  const copyDiagnostics = (): void => { if (diagnostics.length > 0) void navigator.clipboard?.writeText(diagnostics.join('\n')).catch(() => undefined) }

  return (
    <section className="aaid-settings" data-aaid-settings-page aria-label={t('settings.title')}>
      <p className="aaid-settings-desc">{t('settings.description')}</p>
      <section className="aaid-settings-section">
        <h3 className="aaid-settings-label">{t('settings.daemon')}</h3>
        <label className="aaid-settings-hint">{t('settings.daemon')}
          <input type="text" value={draft.daemonUrl} placeholder={t('settings.daemonPlaceholder')} disabled={saving} onChange={e => { setDraft({ ...draft, daemonUrl: e.target.value }) }} />
        </label>
        {status === undefined ? null : (
          <p className="aaid-note" data-aaid-connection>
            <StateDot state={connectionDot(status.connection)} label={status.connected ? t('settings.connected') : t('settings.disconnected')} />{' '}
            {status.connected ? t('settings.connected') : t('settings.disconnected')}{status.daemonUrl === '' ? '' : ` · ${status.daemonUrl}`}
          </p>
        )}
        {hosts.length === 0 ? null : (
          <ul className="aaid-track-list">{hosts.map(h => (
            <li key={h.id} className="aaid-track-row">
              <StateDot state={h.connected ? 'success' : 'idle'} label={h.label ?? h.url} /><span className="aaid-label">{h.label ?? h.url}</span>
              {h.version === undefined ? null : <span className="aaid-note">{h.version}</span>}
            </li>))}
          </ul>
        )}
      </section>
      <section className="aaid-settings-section">
        <h3 className="aaid-settings-label">{t('settings.providers')}</h3>
        <p className="aaid-settings-hint">{t('settings.providersHint')}</p>
        {settings?.enabledAgentsMode === undefined && settings?.enabledAgents === undefined ? null : (
          <div className="aaid-settings-switchrow"><span>{t('settings.enabledModes')}</span>
            <Segmented aria-label={t('settings.enabledModes')} value={draft.enabledAgentsMode} onChange={v => { setDraft({ ...draft, enabledAgentsMode: v === 'selected' ? 'selected' : 'all-ready' }) }} options={[
              // TODO(locale): settings.enabledModeAllReady — not in ui/locales.ts yet; literal until added.
              { value: 'all-ready', label: 'All ready agents' },
              // TODO(locale): settings.enabledModeSelected — not in ui/locales.ts yet; literal until added.
              { value: 'selected', label: 'Selected agents' },
            ]} />
          </div>
        )}
        {providers.length === 0 ? <p className="aaid-note">{t('state.loading')}</p> : (
          <ul className="aaid-track-list">{providers.map(p => {
            const readiness = p.status === 'ready' ? t('settings.providerReady') : p.status === 'error' ? t('settings.providerError') : t('settings.providerUnavailable')
            return (
              <li key={p.id} className="aaid-settings-switchrow" data-aaid-provider={p.id}>
                <span><span className="aaid-label">{p.label}</span> <span className="aaid-note">{readiness}</span>
                  {p.description === undefined ? null : <span className="aaid-settings-hint"> · {p.description}</span>}
                  {p.error === undefined ? null : <span className="aaid-error-text"> {p.error}</span>}</span>
                <input type="checkbox" checked={effective.has(p.id)} disabled={saving || draft.enabledAgentsMode !== 'selected'} aria-label={t('settings.enableAgent', { agent: p.label })} onChange={e => { setDraft({ ...draft, enabledAgents: toggledAgents(providers.map(x => x.id), effective, p.id, e.target.checked) }) }} />
              </li>)})}
          </ul>
        )}
      </section>
      <section className="aaid-settings-section">
        <h3 className="aaid-settings-label">{t('settings.defaultAgent')}</h3>
        <label className="aaid-settings-hint">{t('settings.defaultAgent')}
          <select value={draft.defaultAgent} disabled={saving || available.length === 0} onChange={e => { setDraft({ ...draft, defaultAgent: e.target.value, defaultMode: '' }) }}>
            <option value="">{t('settings.defaultAgent')}</option>
            {available.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label className="aaid-settings-hint">{t('settings.defaultMode')}
          <select value={draft.defaultMode} disabled={saving || draft.defaultAgent === ''} onChange={e => { setDraft({ ...draft, defaultMode: e.target.value }) }}>
            <option value="">{t('settings.defaultMode')}</option>
            {defaultModes.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <div className="aaid-settings-switchrow"><span>{t('settings.defaultBehavior')}</span>
          <Segmented aria-label={t('settings.defaultBehavior')} value={draft.activeTurnBehavior} onChange={v => { setDraft({ ...draft, activeTurnBehavior: v === 'queue' || v === 'interrupt' ? v : 'steer' }) }} options={[
            { value: 'steer', label: t('settings.behaviorSteer') },
            // TODO(locale): settings.behaviorQueue — not in ui/locales.ts yet; literal until added.
            { value: 'queue', label: 'Queue while running' },
            // TODO(locale): settings.behaviorInterrupt — not in ui/locales.ts yet; literal until added.
            { value: 'interrupt', label: 'Send now (interrupt)' },
          ]} />
        </div>
      </section>
      <section className="aaid-settings-section">
        <h3 className="aaid-settings-label">{t('settings.credentials')}</h3>
        <p className="aaid-settings-hint">{t('settings.credentialsHint')}</p>
      </section>
      <section className="aaid-settings-section">
        <div className="aaid-track-head">
          <h3 className="aaid-settings-label">{t('settings.diagnostics')}</h3>
          <Button variant="ghost" size="sm" disabled={diagnostics.length === 0} onClick={() => { copyDiagnostics() }}>{t('common.copy')}</Button>
        </div>
        {diagnostics.length === 0 ? null : <pre className="aaid-settings-diagnostics" data-aaid-diagnostics>{diagnostics.join('\n')}</pre>}
      </section>
      {error === undefined ? null : <p className="aaid-error-text" role="alert">{error}</p>}
      <div className="aaid-card-actions">
        <Button variant="primary" disabled={saving || settings === undefined} onClick={() => { save() }}>{saving ? t('common.saving') : t('common.save')}</Button>
        <Button variant="ghost" disabled={saving} onClick={() => { setDraft(seedDraft(settings)); setError(undefined) }}>{t('common.cancel')}</Button>
      </div>
    </section>
  )
}
