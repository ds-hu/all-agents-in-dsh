/**
 * AAID settings surfaces: compact `settings.section` card + full page (§5).
 * Pure views: read {@link AaidGlobalStore} snapshot / passed settings; act via
 * store `connect`/`disconnect` and `onSave` only (no fetch/transport import).
 * The card's details button navigates to the native Plugins page via
 * `pluginNavigation.openBundle`.
 * @module all-agents-in-dsh/client/surfaces/settings
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidCredentialView, AaidDaemonView, AaidSettingsView, AaidStatusView } from '../../shared/protocol.js'
import type { AaidKey } from '../ui/locales.js'
import { Button, CodeBlock, DisclosureRow, RiskConfirmation, SegmentedControl, SettingsSecretField, SettingsValueField, StateDot, Switch, Tag, TerminalBlock, type StateDotState, type TerminalBlockLabels } from '../ui/dsh-ui.js'
import { AgentMark } from '../ui/agent-icon.js'
import type { SettingsPageProps, SettingsSectionProps } from './settings-types.js'

/** Daemon lifecycle phase → localized label key. */
const DAEMON_STATE_KEY: Readonly<Record<AaidDaemonView['localState'], AaidKey>> = {
  running: 'settings.daemonState.running',
  starting: 'settings.daemonState.starting',
  not_ready: 'settings.daemonState.not_ready',
  stopped: 'settings.daemonState.stopped',
  unreachable: 'settings.daemonState.unreachable',
}

/** Control refusal reason → localized explanation key. */
const DAEMON_REASON_KEY: Readonly<Record<string, AaidKey>> = {
  disabled: 'settings.daemonReason.disabled',
  'desktop-managed': 'settings.daemonReason.desktop-managed',
  'not-running': 'settings.daemonReason.not-running',
  'not-ready': 'settings.daemonReason.not-ready',
  busy: 'settings.daemonReason.busy',
}

/** Diagnostics lines shown on the page (bounded tail of the status log). */
const DIAGNOSTICS_TAIL = 40

/**
 * Connection lifecycle → status-dot colour.
 * @param connection - daemon connection state.
 * @returns the dot state.
 */
function connectionDot(connection: AaidStatusView['connection']): StateDotState {
  switch (connection) {
    case 'connected': return 'done'
    case 'connecting': case 'reconnecting': return 'ongoing'
    case 'failed': return 'error'
    case 'disconnected': return 'idle'
  }
}

/** Terminal labels for the native log/diagnostic blocks. */
function terminalLabels(t: (key: AaidKey, params?: Readonly<Record<string, unknown>>) => string): TerminalBlockLabels {
  return {
    commandLine: line => `#${line}`,
    signal: signal => t('terminal.signal', { signal }),
    exitCode: code => t('terminal.exitCode', { code }),
    noExitCode: t('terminal.noExitCode'),
    running: t('terminal.running'),
    failed: t('terminal.failed'),
    done: t('terminal.done'),
    copy: t('terminal.copy'),
    copied: t('terminal.copied'),
    noOutput: t('terminal.noOutput'),
    collapseAria: t('terminal.collapse'),
    collapse: t('terminal.collapse'),
    expandAria: hidden => t('terminal.expand', { count: hidden }),
    expand: hidden => t('terminal.expand', { count: hidden }),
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
 * host, provider count, connect/disconnect, and a details button that asks
 * the shell's native plugin navigation to open the bundle page.
 * @param props - store, translator and optional open action. @returns the section card.
 */
export function SettingsSection({ store, t, onOpen }: SettingsSectionProps): ReactNode {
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
          <StateDot state={status === undefined ? 'ongoing' : connectionDot(status.connection)} /> {label}
        </span>
      </div>
      <p className="aaid-settings-desc">{t('settings.description')}</p>
      <p className="aaid-note" data-aaid-daemon-host>
        {status?.daemonUrl ?? ''}{status?.daemonVersion === undefined ? '' : ` · ${status.daemonVersion}`}
      </p>
      <p className="aaid-note" data-aaid-provider-count>
        {t('settings.providerCount', { count: providerCount })}
      </p>
      {status?.error === undefined ? null : <p className="aaid-error-text" role="alert">{status.error}</p>}
      {state.lastError === undefined || state.lastError === status?.error ? null : <p className="aaid-error-text" role="alert">{state.lastError}</p>}
      <div className="aaid-card-actions">
        {connected ? (
          <Button variant="outline" size="sm" onClick={() => { void store.disconnect() }}>{t('settings.disconnect')}</Button>
        ) : (
          <Button variant="primary" size="sm" disabled={status === undefined} onClick={() => { void store.connect() }}>{t('settings.connect')}</Button>
        )}
        <Button data-aaid-open-settings variant="ghost" size="sm" disabled={onOpen === undefined} aria-label={t('settings.openDetails')} onClick={() => { onOpen?.() }}>
          {t('settings.openDetails')}
        </Button>
      </div>
    </section>
  )
}

/** Local editable copy of persisted settings (seeded from `settings`). */
interface SettingsDraft {
  readonly daemonUrl: string
  readonly paseoHome: string
  readonly daemonBin: string
  readonly daemonControlEnabled: boolean
  readonly daemonControlTimeoutMs: number
  readonly credentialRef: string
  readonly enabledAgents: readonly string[]
  readonly enabledAgentsMode: AaidSettingsView['enabledAgentsMode']
  readonly defaultAgent: string
  readonly defaultMode: string
  readonly activeTurnBehavior: AaidSettingsView['activeTurnBehavior']
  readonly allowMidChatProviderSwitch: boolean
  readonly connectOnStart: boolean
  readonly turnIdleTimeoutMs: number
}

/**
 * Seed the page draft from loaded settings (empty fields until they arrive).
 * @param settings - persisted settings. @returns the initial draft.
 */
function seedDraft(settings: AaidSettingsView | undefined): SettingsDraft {
  return {
    daemonUrl: settings?.daemonUrl ?? '',
    paseoHome: settings?.paseoHome ?? '',
    daemonBin: settings?.daemonBin ?? 'paseo',
    daemonControlEnabled: settings?.daemonControlEnabled ?? true,
    daemonControlTimeoutMs: settings?.daemonControlTimeoutMs ?? 20_000,
    credentialRef: settings?.credentialRef ?? 'paseo-daemon-token',
    enabledAgents: settings?.enabledAgents ?? [],
    enabledAgentsMode: settings?.enabledAgentsMode ?? 'all-ready',
    defaultAgent: settings?.defaultAgent ?? '',
    defaultMode: (settings?.defaultModes ?? {})[settings?.defaultAgent ?? ''] ?? '',
    activeTurnBehavior: settings?.activeTurnBehavior ?? 'steer',
    allowMidChatProviderSwitch: settings?.allowMidChatProviderSwitch ?? false,
    connectOnStart: settings?.connectOnStart ?? true,
    turnIdleTimeoutMs: settings?.turnIdleTimeoutMs ?? 900_000,
  }
}

/** One native text field bound to a string draft. */
function TextSetting(props: {
  readonly id: string
  readonly label: string
  readonly hint?: string
  readonly text: string
  readonly placeholder?: string
  readonly disabled: boolean
  readonly t: (key: AaidKey, params?: Readonly<Record<string, unknown>>) => string
  readonly onEdit: (text: string) => void
  readonly onReset: () => void
}): ReactNode {
  return (
    <SettingsValueField
      id={props.id}
      label={props.label}
      {...(props.hint === undefined ? {} : { hint: props.hint })}
      text={props.text}
      overridden={false}
      invalid={false}
      overriddenLabel={props.t('common.overridden')}
      resetLabel={props.t('common.reset')}
      invalidLabel={props.t('common.invalid')}
      disabled={props.disabled}
      onEdit={props.onEdit}
      onReset={props.onReset}
      {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
    />
  )
}

/**
 * Full settings page: daemon URL, hosts, provider toggles + enabled scope
 * (when present in settings), default agent/mode, while-running behaviour,
 * credentials hint, bounded diagnostics with copy, save/reset. Draft is
 * local state; Save sends it as one `onSave` patch.
 * @param props - store, loaded settings, save callback, translator.
 * @returns the settings page.
 */
export function SettingsPage({ store, settings, onSave, credential: initialCredential, onCredentialSet, onCredentialClear, t }: SettingsPageProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [draft, setDraft] = useState<SettingsDraft>(() => seedDraft(settings))
  const [saving, setSaving] = useState(false)
  // The page renders before `settings.get` resolves; reseed when it lands so
  // inputs never stay empty against a host that already has values.
  useEffect(() => { if (settings !== undefined) setDraft(seedDraft(settings)) }, [settings])
  const [error, setError] = useState<string | undefined>(undefined)
  const status = state.status
  const daemon = state.daemon
  const [daemonBusy, setDaemonBusy] = useState<'start' | 'stop' | 'restart' | 'reload' | 'logs' | undefined>(undefined)
  const [daemonLogs, setDaemonLogs] = useState<readonly string[]>([])
  const [daemonError, setDaemonError] = useState<string | undefined>(undefined)
  const [confirmStop, setConfirmStop] = useState(false)
  const [stopAcknowledged, setStopAcknowledged] = useState(false)
  const [credential, setCredential] = useState<AaidCredentialView | undefined>(initialCredential)
  const [secret, setSecret] = useState('')
  const [credentialAdvancedOpen, setCredentialAdvancedOpen] = useState(false)
  const [credentialBusy, setCredentialBusy] = useState(false)
  const [credentialError, setCredentialError] = useState<string | undefined>(undefined)
  useEffect(() => { setCredential(initialCredential) }, [initialCredential])
  const labels = terminalLabels(t)
  const providers = status?.providers ?? state.catalog?.providers ?? []
  const orderedProviders = [
    ...providers.filter(p => p.status === 'ready' || p.status === 'loading'),
    ...providers.filter(p => p.status !== 'ready' && p.status !== 'loading'),
  ]
  const effective = new Set<string>()
  for (const p of providers) if (providerEnabled(p.id, draft.enabledAgents, p.status === 'ready' || p.status === 'loading')) effective.add(p.id)
  const hosts = settings?.hosts ?? []
  const diagnostics = (status?.diagnostics ?? []).slice(-DIAGNOSTICS_TAIL)
  const available = providers.filter(p => p.status === 'ready' || p.status === 'loading')
  const defaultModes = providers.find(p => p.id === draft.defaultAgent)?.modes ?? []

  // The daemon panel is a live read model of the *local* machine, not of the
  // connection: probe when the page opens and let daemon frames update it after.
  useEffect(() => { void store.refreshDaemon() }, [store])

  /** Run one local daemon verb; the returned view carries refusal reasons. */
  const control = (action: 'start' | 'stop' | 'restart' | 'reload'): void => {
    if (daemonBusy !== undefined) return
    setDaemonBusy(action); setDaemonError(undefined)
    void store.daemonControl(action).then((response) => {
      setDaemonBusy(undefined)
      if (!response.ok) setDaemonError(response.error)
      else if (response.value.error !== undefined) {
        const key = DAEMON_REASON_KEY[response.value.error]
        setDaemonError(key !== undefined ? t(key) : response.value.error)
      }
    }).catch((cause: unknown) => { setDaemonBusy(undefined); setDaemonError(messageOf(cause, t('settings.daemonFailed'))) })
  }
  /** Read the daemon log tail on demand (never polled). */
  const loadLogs = (): void => {
    if (daemonBusy !== undefined) return
    setDaemonBusy('logs'); setDaemonError(undefined)
    void store.daemonLogs(200).then((response) => {
      setDaemonBusy(undefined)
      if (response.ok) setDaemonLogs(response.value.lines)
      else setDaemonError(response.error)
    }).catch((cause: unknown) => { setDaemonBusy(undefined); setDaemonError(messageOf(cause, t('settings.daemonFailed'))) })
  }

  /** Persist the whole draft as one patch; failures land in the error line. */
  const save = (): void => {
    if (settings === undefined || saving) return
    setSaving(true); setError(undefined)
    const patch: Partial<AaidSettingsView> = {
      daemonUrl: draft.daemonUrl.trim(),
      paseoHome: draft.paseoHome.trim(),
      daemonBin: draft.daemonBin.trim(),
      daemonControlEnabled: draft.daemonControlEnabled,
      daemonControlTimeoutMs: draft.daemonControlTimeoutMs,
      credentialRef: draft.credentialRef.trim(),
      enabledAgents: [...draft.enabledAgents],
      enabledAgentsMode: draft.enabledAgentsMode,
      ...(draft.defaultAgent !== '' ? { defaultAgent: draft.defaultAgent } : {}),
      defaultModes: draft.defaultAgent !== '' && draft.defaultMode !== '' ? { [draft.defaultAgent]: draft.defaultMode } : (settings.defaultModes ?? {}),
      activeTurnBehavior: draft.activeTurnBehavior,
      allowMidChatProviderSwitch: draft.allowMidChatProviderSwitch,
      connectOnStart: draft.connectOnStart,
      turnIdleTimeoutMs: draft.turnIdleTimeoutMs,
    }
    void onSave(patch).then(() => { setSaving(false) }).catch((cause: unknown) => { setSaving(false); setError(messageOf(cause, t('settings.saveFailed'))) })
  }
  /** Copy the visible diagnostics tail to the clipboard. */
  const copyDiagnostics = (): void => { if (diagnostics.length > 0) void navigator.clipboard?.writeText(diagnostics.join('\n')).catch(() => undefined) }

  /** Write one secret through the host; the input is cleared only on success. */
  const saveCredential = (): void => {
    if (onCredentialSet === undefined || secret.length === 0) return
    setCredentialBusy(true); setCredentialError(undefined)
    void onCredentialSet(secret).then((view) => { setCredential(view); setSecret('') }, (cause: unknown) => {
      setCredentialError(messageOf(cause, t('settings.credentialFailed')))
    }).finally(() => { setCredentialBusy(false) })
  }

  /** Remove the stored secret, keeping the configured ref intact. */
  const clearCredential = (): void => {
    if (onCredentialClear === undefined) return
    setCredentialBusy(true); setCredentialError(undefined)
    void onCredentialClear().then((view) => { setCredential(view) }, (cause: unknown) => {
      setCredentialError(messageOf(cause, t('settings.credentialFailed')))
    }).finally(() => { setCredentialBusy(false) })
  }

  return (
    <section className="aaid-settings" data-aaid-settings-page aria-label={t('settings.title')}>
      <p className="aaid-settings-desc">{t('settings.description')}</p>
      <section className="aaid-settings-section">
        <h3 className="aaid-settings-label">{t('settings.daemonSection')}</h3>
        <TextSetting id="aaid-daemon-url" label={t('settings.daemon')} hint={t('settings.daemonPlaceholder')} text={draft.daemonUrl} placeholder={t('settings.daemonPlaceholder')} disabled={saving} t={t} onEdit={text => { setDraft({ ...draft, daemonUrl: text }) }} onReset={() => { setDraft({ ...draft, daemonUrl: seedDraft(settings).daemonUrl }) }} />
        <TextSetting id="aaid-paseo-home" label={t('settings.runtime')} hint={t('settings.runtimePlaceholder')} text={draft.paseoHome} placeholder={t('settings.runtimePlaceholder')} disabled={saving} t={t} onEdit={text => { setDraft({ ...draft, paseoHome: text }) }} onReset={() => { setDraft({ ...draft, paseoHome: seedDraft(settings).paseoHome }) }} />
        <TextSetting id="aaid-daemon-bin" label={t('settings.daemonBin')} text={draft.daemonBin} placeholder="paseo" disabled={saving} t={t} onEdit={text => { setDraft({ ...draft, daemonBin: text }) }} onReset={() => { setDraft({ ...draft, daemonBin: seedDraft(settings).daemonBin }) }} />
        {status === undefined ? null : (
          <p className="aaid-note" data-aaid-connection>
            <StateDot state={connectionDot(status.connection)} />{' '}
            {status.connected ? t('settings.connected') : t('settings.disconnected')}{status.daemonUrl === '' ? '' : ` · ${status.daemonUrl}`}
          </p>
        )}
        {hosts.length === 0 ? null : (
          <ul className="aaid-track-list">{hosts.map(h => (
            <li key={h.id} className="aaid-track-row">
              <StateDot state={h.connected ? 'done' : 'idle'} /><span className="aaid-label">{h.label ?? h.url}</span>
              {h.version === undefined ? null : <span className="aaid-note">{h.version}</span>}
            </li>))}
          </ul>
        )}
      </section>
      <section className="aaid-settings-section" data-aaid-daemon-panel>
        <div className="aaid-track-head">
          <h3 className="aaid-settings-label">{t('settings.daemonControl')}</h3>
          <Button variant="ghost" size="sm" disabled={daemonBusy !== undefined} onClick={() => { void store.refreshDaemon() }}>{t('settings.daemonRefresh')}</Button>
        </div>
        <p className="aaid-settings-hint">{t('settings.daemonControlHint')}</p>
        <div className="aaid-settings-switchrow">
          <span>{t('settings.daemonControlEnabled')}</span>
          <Switch checked={draft.daemonControlEnabled} disabled={saving} label={t('settings.daemonControlEnabled')} onChange={next => { setDraft({ ...draft, daemonControlEnabled: next }) }} />
        </div>
        <TextSetting id="aaid-daemon-timeout" label={t('settings.daemonTimeout')} text={String(draft.daemonControlTimeoutMs)} placeholder="20000" disabled={saving} t={t} onEdit={text => { const n = Number(text); setDraft({ ...draft, daemonControlTimeoutMs: Number.isFinite(n) && n >= 1000 ? Math.round(n) : draft.daemonControlTimeoutMs }) }} onReset={() => { setDraft({ ...draft, daemonControlTimeoutMs: seedDraft(settings).daemonControlTimeoutMs }) }} />
        {daemon === undefined ? <p className="aaid-note">{t('state.loading')}</p> : (
          <div data-aaid-daemon-state={daemon.localState}>
            <p className="aaid-note">
              <StateDot state={daemon.localState === 'running' ? 'done' : daemon.localState === 'unreachable' || daemon.localState === 'not_ready' ? 'error' : daemon.localState === 'starting' ? 'ongoing' : 'idle'} />
              {' '}{t(DAEMON_STATE_KEY[daemon.localState])}
              {daemon.pid === null ? '' : ` · PID ${daemon.pid}`}
              {daemon.listen === null ? '' : ` · ${daemon.listen}`}
              {daemon.desktopManaged ? ` · ${t('settings.daemonDesktopManaged')}` : ''}
            </p>
            <p className="aaid-note">{t('settings.daemonHome', { home: daemon.home })}</p>
            <p className="aaid-note">{t('settings.daemonTransport', { transport: daemon.transport })}</p>
            {daemon.error === undefined ? null : <p className="aaid-error-text" role="alert">{daemon.error}</p>}
            {daemon.lastAction === undefined ? null : (
              <p className={daemon.lastAction.ok ? 'aaid-note' : 'aaid-error-text'} data-aaid-daemon-action>
                {daemon.lastAction.ok ? '✓' : '✕'} {daemon.lastAction.action} · {daemon.lastAction.durationMs} ms · {daemon.lastAction.message}
              </p>
            )}
            <div className="aaid-card-actions">
              <Button variant="primary" size="sm" disabled={daemonBusy !== undefined || !daemon.control.canStart} onClick={() => { control('start') }}>{t('settings.daemonStart')}</Button>
              <Button variant="outline" size="sm" disabled={daemonBusy !== undefined || !daemon.control.canStop} onClick={() => { setStopAcknowledged(false); setConfirmStop(true) }}>{t('settings.daemonStop')}</Button>
              <Button variant="outline" size="sm" disabled={daemonBusy !== undefined || !daemon.control.canRestart} onClick={() => { control('restart') }}>{t('settings.daemonRestart')}</Button>
              <Button variant="outline" size="sm" disabled={daemonBusy !== undefined || !daemon.control.canReload} onClick={() => { control('reload') }}>{t('settings.daemonReload')}</Button>
              <Button variant="ghost" size="sm" disabled={daemonBusy !== undefined} onClick={() => { loadLogs() }}>{t('settings.daemonLogs')}</Button>
            </div>
            {daemon.control.reason === undefined ? null : <p className="aaid-settings-hint">{t(DAEMON_REASON_KEY[daemon.control.reason] ?? 'settings.daemonReason.not-ready', { reason: daemon.control.reason })}</p>}
            {daemonError === undefined ? null : <p className="aaid-error-text" role="alert">{daemonError}</p>}
            {daemonLogs.length === 0 ? null : (
              <div data-aaid-daemon-logs>
                <TerminalBlock command={`paseo daemon logs --home ${daemon.home}`} output={daemonLogs.join('\n')} exitCode={0} labels={labels} />
              </div>
            )}
          </div>
        )}
      </section>
      <section className="aaid-settings-section">
        <h3 className="aaid-settings-label">{t('settings.providers')}</h3>
        <p className="aaid-settings-hint">{t('settings.providersHint')}</p>
        {settings?.enabledAgentsMode === undefined && settings?.enabledAgents === undefined ? null : (
          <div className="aaid-settings-switchrow"><span>{t('settings.enabledModes')}</span>
            <SegmentedControl id="aaid-enabled-mode" label={t('settings.enabledModes')} value={draft.enabledAgentsMode} onChange={v => { setDraft({ ...draft, enabledAgentsMode: v === 'selected' ? 'selected' : 'all-ready' }) }} options={[
              { value: 'all-ready', label: t('settings.enabledModeAllReady') },
              { value: 'selected', label: t('settings.enabledModeSelected') },
            ]} />
          </div>
        )}
        {providers.length === 0 ? <p className="aaid-note">{t('state.loading')}</p> : (
          <ul className="aaid-track-list">{orderedProviders.map(p => {
            const readiness = p.status === 'ready' ? t('settings.providerReady') : p.status === 'error' ? t('settings.providerError') : t('settings.providerUnavailable')
            const supportsRewind = p.supportsRewindConversation === true || p.supportsRewindFiles === true || p.supportsRewindBoth === true
            return (
              <li key={p.id} className="aaid-settings-switchrow" data-aaid-provider={p.id}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <AgentMark provider={p} size={16} />
                  <span className="aaid-label">{p.label}</span>
                  <Tag tone={p.status === 'ready' ? 'success' : p.status === 'error' ? 'danger' : 'neutral'}>{readiness}</Tag>
                  {supportsRewind ? <Tag tone="info">Rewind</Tag> : null}
                  {p.description === undefined ? null : <span className="aaid-settings-hint">{p.description}</span>}
                  {p.error === undefined ? null : <span className="aaid-error-text"> {p.error}</span>}
                </span>
                <Switch checked={effective.has(p.id)} disabled={saving || draft.enabledAgentsMode !== 'selected'} label={t('settings.enableAgent', { agent: p.label })} onChange={next => { setDraft({ ...draft, enabledAgents: toggledAgents(providers.map(x => x.id), effective, p.id, next) }) }} />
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
          <SegmentedControl id="aaid-active-turn-behavior" label={t('settings.defaultBehavior')} value={draft.activeTurnBehavior} onChange={v => { setDraft({ ...draft, activeTurnBehavior: v === 'queue' || v === 'interrupt' ? v : 'steer' }) }} options={[
            { value: 'steer', label: t('settings.behaviorSteer') },
            { value: 'queue', label: t('settings.behaviorQueue') },
            { value: 'interrupt', label: t('settings.behaviorInterrupt') },
          ]} />
        </div>
        <div className="aaid-settings-switchrow">
          <span>{t('settings.connectOnStart')}</span>
          <Switch checked={draft.connectOnStart} disabled={saving} label={t('settings.connectOnStart')} onChange={next => { setDraft({ ...draft, connectOnStart: next }) }} />
        </div>
        <div className="aaid-settings-switchrow">
          <span>{t('settings.midChatSwitch')}</span>
          <Switch checked={draft.allowMidChatProviderSwitch} disabled={saving} label={t('settings.midChatSwitch')} onChange={next => { setDraft({ ...draft, allowMidChatProviderSwitch: next }) }} />
        </div>
        <TextSetting id="aaid-idle-timeout" label={t('settings.idleTimeout')} text={String(draft.turnIdleTimeoutMs)} placeholder="900000" disabled={saving} t={t} onEdit={text => { const n = Number(text); setDraft({ ...draft, turnIdleTimeoutMs: Number.isFinite(n) && n >= 1000 ? Math.round(n) : draft.turnIdleTimeoutMs }) }} onReset={() => { setDraft({ ...draft, turnIdleTimeoutMs: seedDraft(settings).turnIdleTimeoutMs }) }} />
      </section>
      <section className="aaid-settings-section" data-aaid-credentials>
        <h3 className="aaid-settings-label">{t('settings.credentials')}</h3>
        <p className="aaid-settings-hint">{t('settings.credentialsHint')}</p>
        <SettingsSecretField
          id="aaid-credential-secret"
          label={t('settings.credentialValue')}
          hint={t('settings.credentialValueHint')}
          text={secret}
          configured={credential?.configured === true}
          stateLabel={credential?.configured === true ? t('settings.credentialConfigured') : t('settings.credentialMissing')}
          disabled={credentialBusy || credential?.kind === 'none' || credential?.writable === false}
          onEdit={setSecret}
        />
        <DisclosureRow
          icon={<StateDot state={credential?.configured === true ? 'done' : 'idle'} />}
          title={t('settings.credentialRef')}
          open={credentialAdvancedOpen}
          expandable
          onToggle={() => { setCredentialAdvancedOpen(!credentialAdvancedOpen) }}
        >
          <TextSetting id="aaid-credential-ref" label={t('settings.credentialRef')} text={draft.credentialRef} placeholder="all-agents-in-dsh/paseo-token" disabled={saving} t={t} onEdit={text => { setDraft({ ...draft, credentialRef: text }) }} onReset={() => { setDraft({ ...draft, credentialRef: seedDraft(settings).credentialRef }) }} />
        </DisclosureRow>
        <div className="aaid-card-actions">
          <Button variant="outline" size="sm" disabled={credentialBusy || secret.length === 0} onClick={saveCredential}>{t('settings.credentialsSave')}</Button>
          <Button variant="ghost" size="sm" disabled={credentialBusy || credential?.configured !== true} onClick={clearCredential}>{t('settings.credentialClear')}</Button>
        </div>
        {credentialError === undefined ? null : <p className="aaid-error-text" role="alert">{credentialError}</p>}
      </section>
      <section className="aaid-settings-section">
        <div className="aaid-track-head">
          <h3 className="aaid-settings-label">{t('settings.diagnostics')}</h3>
          <Button variant="ghost" size="sm" disabled={diagnostics.length === 0} onClick={() => { copyDiagnostics() }}>{t('common.copy')}</Button>
        </div>
        {diagnostics.length === 0 ? null : (
            <div data-aaid-diagnostics>
              <CodeBlock code={diagnostics.join('\n')} lang="log" copyLabel={t('terminal.copy')} copiedLabel={t('terminal.copied')} showHeader={false} />
            </div>
          )}
      </section>
      {error === undefined ? null : <p className="aaid-error-text" role="alert">{error}</p>}
      <RiskConfirmation
        open={confirmStop}
        title={t('settings.stopTitle')}
        description={t('settings.stopDescription')}
        acknowledgeLabel={t('settings.stopAcknowledge')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('common.close')}
        confirmLabel={t('settings.daemonStop')}
        acknowledged={stopAcknowledged}
        onAcknowledgedChange={setStopAcknowledged}
        onCancel={() => { setConfirmStop(false) }}
        onConfirm={() => { setConfirmStop(false); control('stop') }}
      />
      <div className="aaid-card-actions">
        <Button variant="primary" disabled={saving || settings === undefined} onClick={() => { save() }}>{saving ? t('common.saving') : t('common.save')}</Button>
        <Button variant="ghost" disabled={saving} onClick={() => { setDraft(seedDraft(settings)); setError(undefined) }}>{t('common.cancel')}</Button>
      </div>
    </section>
  )
}
