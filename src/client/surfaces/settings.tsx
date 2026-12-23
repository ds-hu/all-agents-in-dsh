/**
 * AAID settings surfaces: compact `settings.section` card + full page.
 *
 * The full page uses DSH's native `SettingsForm`, `SettingsFormModel`,
 * `SettingsValueField`, `SettingsSecretField`, `Menu` and `MenuItemButton`
 * (no hand-rolled draft state machine or raw `<select>` elements).
 *
 * @module all-agents-in-dsh/client/surfaces/settings
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidCredentialView, AaidDaemonView, AaidSettingsView, AaidStatusView } from '../../shared/protocol.js'
import type { AaidKey } from '../ui/locales.js'
import {
  Button,
  CodeBlock,
  DisclosureRow,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  Menu,
  MenuItemButton,
  RiskConfirmation,
  SegmentedControl,
  SettingsForm,
  SettingsFormModel,
  SettingsSecretField,
  SettingsValueField,
  StateDot,
  Switch,
  Tag,
  TerminalBlock,
  settingsTextField,
  type SettingsFieldSpec,
  type SettingsFieldState,
  type SettingsFormPathOp,
  type SettingsFormScope,
  type SettingsFormScopeSnapshot,
  type SettingsFormShell,
  type StateDotState,
  type TerminalBlockLabels,
} from '../ui/dsh-ui.js'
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

/** Connection lifecycle → status-dot colour. */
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

/** Displayable message for a thrown value. */
function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return fallback
}

/**
 * Provider on/off in the draft. Empty stored list = every ready/loading
 * provider (host rule), so toggles show real state on a fresh install.
 */
function providerEnabled(id: string, selected: readonly string[], readyOrLoading: boolean): boolean {
  return selected.length > 0 ? selected.includes(id) : readyOrLoading
}

/**
 * Next `enabledAgents` after one toggle, catalog order preserved; ids the
 * catalog no longer reports are kept so an outage can't erase a choice.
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

/** Flat shape staged through DSH's `SettingsFormModel`. */
interface SettingsFormValue {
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

function toFormValue(settings: AaidSettingsView | undefined): SettingsFormValue | undefined {
  if (settings === undefined) return undefined
  const defaultAgent = settings.defaultAgent ?? ''
  return {
    daemonUrl: settings.daemonUrl ?? '',
    paseoHome: settings.paseoHome ?? '',
    daemonBin: settings.daemonBin ?? 'paseo',
    daemonControlEnabled: settings.daemonControlEnabled ?? true,
    daemonControlTimeoutMs: settings.daemonControlTimeoutMs ?? 20_000,
    credentialRef: settings.credentialRef ?? 'paseo-daemon-token',
    enabledAgents: settings.enabledAgents ?? [],
    enabledAgentsMode: settings.enabledAgentsMode ?? 'all-ready',
    defaultAgent,
    defaultMode: (settings.defaultModes ?? {})[defaultAgent] ?? '',
    activeTurnBehavior: settings.activeTurnBehavior ?? 'steer',
    allowMidChatProviderSwitch: settings.allowMidChatProviderSwitch ?? false,
    connectOnStart: settings.connectOnStart ?? true,
    turnIdleTimeoutMs: settings.turnIdleTimeoutMs ?? 900_000,
  }
}

function minNumberField(field: string, min: number): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'number' && Number.isFinite(value) ? String(value) : '',
    parse: (text) => {
      const trimmed = text.trim()
      if (trimmed === '') return undefined
      const parsed = Number(trimmed)
      return Number.isFinite(parsed) && parsed >= min
        ? { kind: 'set', value: Math.round(parsed) }
        : undefined
    },
  }
}

function booleanField(field: string): SettingsFieldSpec {
  return {
    field,
    format: value => value === true ? 'true' : 'false',
    parse: text => text === 'true'
      ? { kind: 'set', value: true }
      : text === 'false'
        ? { kind: 'set', value: false }
        : undefined,
  }
}

function stringArrayField(field: string): SettingsFieldSpec {
  return {
    field,
    format: value => JSON.stringify(Array.isArray(value) ? value : []),
    parse: (text) => {
      try {
        const parsed = JSON.parse(text) as unknown
        return Array.isArray(parsed) && parsed.every(item => typeof item === 'string')
          ? { kind: 'set', value: parsed }
          : undefined
      } catch {
        return undefined
      }
    },
  }
}

function enumField(field: string, allowed: readonly string[]): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'string' && allowed.includes(value) ? value : allowed[0] ?? '',
    parse: text => allowed.includes(text) ? { kind: 'set', value: text } : undefined,
  }
}

const SETTINGS_FIELD_SPECS: SettingsFieldSpec[] = [
  settingsTextField('daemonUrl'),
  settingsTextField('paseoHome'),
  settingsTextField('daemonBin'),
  booleanField('daemonControlEnabled'),
  minNumberField('daemonControlTimeoutMs', 1000),
  settingsTextField('credentialRef'),
  stringArrayField('enabledAgents'),
  enumField('enabledAgentsMode', ['all-ready', 'selected']),
  settingsTextField('defaultAgent'),
  settingsTextField('defaultMode'),
  enumField('activeTurnBehavior', ['steer', 'queue', 'interrupt']),
  booleanField('allowMidChatProviderSwitch'),
  booleanField('connectOnStart'),
  minNumberField('turnIdleTimeoutMs', 1000),
]

function parseStringList(text: string): string[] {
  try {
    const parsed = JSON.parse(text) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

/** One native text field bound to a `SettingsFormModel` field state. */
function TextSetting(props: {
  readonly id: string
  readonly label: string
  readonly hint?: string
  readonly state: SettingsFieldState
  readonly placeholder?: string
  readonly numeric?: boolean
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
      text={props.state.text}
      overridden={props.state.overridden}
      invalid={props.state.invalid}
      overriddenLabel={props.t('common.overridden')}
      resetLabel={props.t('common.reset')}
      invalidLabel={props.t('common.invalid')}
      disabled={props.disabled}
      onEdit={props.onEdit}
      onReset={props.onReset}
      {...(props.numeric === true ? { numeric: true } : {})}
      {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
    />
  )
}

/** Mutable copy of `AaidSettingsView` fields assembled inside `buildPatchFromOps`. */
type MutableSettingsPatch = { -readonly [K in keyof AaidSettingsView]?: AaidSettingsView[K] }

/** Projected snapshot subscribed from `SettingsFormModel.bind`. */
interface BoundFormSnapshot {
  readonly shell: SettingsFormShell
  readonly daemonUrl: SettingsFieldState
  readonly paseoHome: SettingsFieldState
  readonly daemonBin: SettingsFieldState
  readonly daemonControlEnabled: SettingsFieldState
  readonly daemonControlTimeoutMs: SettingsFieldState
  readonly credentialRef: SettingsFieldState
  readonly enabledAgents: SettingsFieldState
  readonly enabledAgentsMode: SettingsFieldState
  readonly defaultAgent: SettingsFieldState
  readonly defaultMode: SettingsFieldState
  readonly activeTurnBehavior: SettingsFieldState
  readonly allowMidChatProviderSwitch: SettingsFieldState
  readonly connectOnStart: SettingsFieldState
  readonly turnIdleTimeoutMs: SettingsFieldState
}

/** Apply staged `SettingsFormModel` operations onto one AAID settings patch. */
function buildPatchFromOps(
  current: AaidSettingsView,
  ops: readonly SettingsFormPathOp[],
): Partial<AaidSettingsView> {
  const base = toFormValue(current)!
  const patch: MutableSettingsPatch = {}
  let nextAgent = base.defaultAgent
  let nextMode = base.defaultMode
  let touchedAgent = false
  let touchedMode = false

  for (const op of ops) {
    const field = op.path[0]
    if (field === undefined) continue
    switch (field) {
      case 'daemonUrl':
        patch.daemonUrl = op.op === 'unset' ? '' : String(op.value).trim()
        break
      case 'paseoHome':
        patch.paseoHome = op.op === 'unset' ? '' : String(op.value).trim()
        break
      case 'daemonBin':
        patch.daemonBin = op.op === 'unset' ? '' : String(op.value).trim()
        break
      case 'credentialRef':
        patch.credentialRef = op.op === 'unset' ? '' : String(op.value).trim()
        break
      case 'daemonControlEnabled':
        if (op.op === 'set') patch.daemonControlEnabled = Boolean(op.value)
        break
      case 'daemonControlTimeoutMs':
        if (op.op === 'set') patch.daemonControlTimeoutMs = Number(op.value)
        break
      case 'enabledAgents':
        if (op.op === 'set' && Array.isArray(op.value)) patch.enabledAgents = [...(op.value as string[])]
        break
      case 'enabledAgentsMode':
        if (op.op === 'set') patch.enabledAgentsMode = op.value === 'selected' ? 'selected' : 'all-ready'
        break
      case 'defaultAgent':
        touchedAgent = true
        nextAgent = op.op === 'unset' ? '' : String(op.value)
        break
      case 'defaultMode':
        touchedMode = true
        nextMode = op.op === 'unset' ? '' : String(op.value)
        break
      case 'activeTurnBehavior':
        if (op.op === 'set') {
          patch.activeTurnBehavior = op.value === 'queue' || op.value === 'interrupt' ? op.value : 'steer'
        }
        break
      case 'allowMidChatProviderSwitch':
        if (op.op === 'set') patch.allowMidChatProviderSwitch = Boolean(op.value)
        break
      case 'connectOnStart':
        if (op.op === 'set') patch.connectOnStart = Boolean(op.value)
        break
      case 'turnIdleTimeoutMs':
        if (op.op === 'set') patch.turnIdleTimeoutMs = Number(op.value)
        break
    }
  }

  if (touchedAgent && nextAgent !== '') patch.defaultAgent = nextAgent
  if (touchedAgent || touchedMode) {
    const nextModes: Record<string, string> = { ...(current.defaultModes ?? {}) }
    if (nextAgent !== '' && nextMode !== '') nextModes[nextAgent] = nextMode
    else if (nextAgent !== '') delete nextModes[nextAgent]
    patch.defaultModes = nextModes
  }
  return patch
}

/**
 * Full settings page backed by DSH's native `SettingsForm` +
 * `SettingsFormModel`, with native `Menu` + `MenuItemButton` pickers for
 * default agent (showing `AgentMark`) and default mode.
 */
export function SettingsPage({ store, settings, onSave, credential: initialCredential, onCredentialSet, onCredentialClear, t }: SettingsPageProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [error, setError] = useState<string | undefined>(undefined)
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const tRef = useRef(t)
  tRef.current = t

  const formBundle = useMemo(() => {
    const listeners = new Set<() => void>()
    let currentSettings: AaidSettingsView | undefined = settings
    const scope: SettingsFormScope<SettingsFormValue> & { update(next: AaidSettingsView | undefined): void } = {
      update(next) {
        currentSettings = next
        for (const listener of listeners) listener()
      },
      getSnapshot(): SettingsFormScopeSnapshot<SettingsFormValue> {
        const value = toFormValue(currentSettings)
        return {
          status: value === undefined ? 'loading' : 'ready',
          value,
          base: value,
          user: undefined,
          writable: true,
          revision: undefined,
        }
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      async mutate(ops) {
        if (currentSettings === undefined) return false
        setError(undefined)
        try {
          const patch = buildPatchFromOps(currentSettings, ops)
          await onSaveRef.current(patch)
          return true
        } catch (cause: unknown) {
          setError(messageOf(cause, tRef.current('settings.saveFailed')))
          return false
        }
      },
    }
    const model = new SettingsFormModel<SettingsFormValue>(scope, SETTINGS_FIELD_SPECS)
    const actions = model.actions()
    const snapshot = model.bind<BoundFormSnapshot>(() => ({
      shell: model.shell(),
      daemonUrl: model.field('daemonUrl'),
      paseoHome: model.field('paseoHome'),
      daemonBin: model.field('daemonBin'),
      daemonControlEnabled: model.field('daemonControlEnabled'),
      daemonControlTimeoutMs: model.field('daemonControlTimeoutMs'),
      credentialRef: model.field('credentialRef'),
      enabledAgents: model.field('enabledAgents'),
      enabledAgentsMode: model.field('enabledAgentsMode'),
      defaultAgent: model.field('defaultAgent'),
      defaultMode: model.field('defaultMode'),
      activeTurnBehavior: model.field('activeTurnBehavior'),
      allowMidChatProviderSwitch: model.field('allowMidChatProviderSwitch'),
      connectOnStart: model.field('connectOnStart'),
      turnIdleTimeoutMs: model.field('turnIdleTimeoutMs'),
    })) as unknown as {
      getSnapshot(): BoundFormSnapshot
      subscribe(listener: () => void): () => void
    }
    return { scope, model, actions, snapshot }
  }, [])

  useEffect(() => { formBundle.scope.update(settings) }, [formBundle, settings])
  useEffect(() => () => { formBundle.model.dispose() }, [formBundle])

  const form = useSyncExternalStore<BoundFormSnapshot>(
    formBundle.snapshot.subscribe,
    formBundle.snapshot.getSnapshot,
    formBundle.snapshot.getSnapshot,
  )
  const { actions } = formBundle
  const saving = form.shell.saving

  const status = state.status
  const daemon = state.daemon
  const [daemonBusy, setDaemonBusy] = useState<'start' | 'stop' | 'restart' | 'reload' | 'logs' | undefined>(undefined)
  const [daemonLogs, setDaemonLogs] = useState<readonly string[]>([])
  const [daemonError, setDaemonError] = useState<string | undefined>(undefined)
  const [confirmStop, setConfirmStop] = useState(false)
  const [stopAcknowledged, setStopAcknowledged] = useState(false)
  const [agentMenuOpen, setAgentMenuOpen] = useState(false)
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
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
  const enabledList = parseStringList(form.enabledAgents.text)
  const effective = new Set<string>()
  for (const p of providers) {
    if (providerEnabled(p.id, enabledList, p.status === 'ready' || p.status === 'loading')) effective.add(p.id)
  }
  const hosts = settings?.hosts ?? []
  const diagnostics = (status?.diagnostics ?? []).slice(-DIAGNOSTICS_TAIL)
  const available = providers.filter(p => p.status === 'ready' || p.status === 'loading')
  const selectedAgent = available.find(p => p.id === form.defaultAgent.text)
    ?? providers.find(p => p.id === form.defaultAgent.text)
  const defaultModes = selectedAgent?.modes ?? []
  const selectedMode = defaultModes.find(m => m.id === form.defaultMode.text)

  // Probe the local daemon once when the page opens; daemon frames update it after.
  useEffect(() => { void store.refreshDaemon() }, [store])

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

  const loadLogs = (): void => {
    if (daemonBusy !== undefined) return
    setDaemonBusy('logs'); setDaemonError(undefined)
    void store.daemonLogs(200).then((response) => {
      setDaemonBusy(undefined)
      if (response.ok) setDaemonLogs(response.value.lines)
      else setDaemonError(response.error)
    }).catch((cause: unknown) => { setDaemonBusy(undefined); setDaemonError(messageOf(cause, t('settings.daemonFailed'))) })
  }

  const copyDiagnostics = (): void => {
    if (diagnostics.length > 0) void navigator.clipboard?.writeText(diagnostics.join('\n')).catch(() => undefined)
  }

  const saveCredential = (): void => {
    if (onCredentialSet === undefined || secret.length === 0) return
    setCredentialBusy(true); setCredentialError(undefined)
    void onCredentialSet(secret).then((view) => { setCredential(view); setSecret('') }, (cause: unknown) => {
      setCredentialError(messageOf(cause, t('settings.credentialFailed')))
    }).finally(() => { setCredentialBusy(false) })
  }

  const clearCredential = (): void => {
    if (onCredentialClear === undefined) return
    setCredentialBusy(true); setCredentialError(undefined)
    void onCredentialClear().then((view) => { setCredential(view) }, (cause: unknown) => {
      setCredentialError(messageOf(cause, t('settings.credentialFailed')))
    }).finally(() => { setCredentialBusy(false) })
  }

  const checkMark = (selected: boolean): ReactNode =>
    selected ? <span className="aaid-menu-item-check"><IconCheckOutlineRegular size={14} /></span> : null

  return (
    <section className="aaid-settings" data-aaid-settings-page aria-label={t('settings.title')}>
      <p className="aaid-settings-desc">{t('settings.description')}</p>
      <SettingsForm
        state={form.shell}
        labels={{
          unavailable: t('state.loading'),
          readOnly: t('settings.daemonReason.disabled'),
          saveFailed: error ?? t('settings.saveFailed'),
          save: t('common.save'),
          saving: t('common.saving'),
        }}
        onSave={actions.save}
        onDiscard={actions.discard}
      >
        <section className="aaid-settings-section">
          <h3 className="aaid-settings-label">{t('settings.daemonSection')}</h3>
          <TextSetting id="aaid-daemon-url" label={t('settings.daemon')} hint={t('settings.daemonPlaceholder')} state={form.daemonUrl} placeholder={t('settings.daemonPlaceholder')} disabled={saving} t={t} onEdit={text => { actions.edit('daemonUrl', text) }} onReset={() => { actions.resetField('daemonUrl') }} />
          <TextSetting id="aaid-paseo-home" label={t('settings.runtime')} hint={t('settings.runtimePlaceholder')} state={form.paseoHome} placeholder={t('settings.runtimePlaceholder')} disabled={saving} t={t} onEdit={text => { actions.edit('paseoHome', text) }} onReset={() => { actions.resetField('paseoHome') }} />
          <TextSetting id="aaid-daemon-bin" label={t('settings.daemonBin')} state={form.daemonBin} placeholder="paseo" disabled={saving} t={t} onEdit={text => { actions.edit('daemonBin', text) }} onReset={() => { actions.resetField('daemonBin') }} />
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
            <Switch checked={form.daemonControlEnabled.text === 'true'} disabled={saving} label={t('settings.daemonControlEnabled')} onChange={next => { actions.edit('daemonControlEnabled', next ? 'true' : 'false') }} />
          </div>
          <TextSetting id="aaid-daemon-timeout" label={t('settings.daemonTimeout')} state={form.daemonControlTimeoutMs} numeric placeholder="20000" disabled={saving} t={t} onEdit={text => { actions.edit('daemonControlTimeoutMs', text) }} onReset={() => { actions.resetField('daemonControlTimeoutMs') }} />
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
              <SegmentedControl id="aaid-enabled-mode" label={t('settings.enabledModes')} value={form.enabledAgentsMode.text} onChange={v => { actions.edit('enabledAgentsMode', v === 'selected' ? 'selected' : 'all-ready') }} options={[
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
                  <Switch checked={effective.has(p.id)} disabled={saving || form.enabledAgentsMode.text !== 'selected'} label={t('settings.enableAgent', { agent: p.label })} onChange={next => { actions.edit('enabledAgents', JSON.stringify(toggledAgents(providers.map(x => x.id), effective, p.id, next))) }} />
                </li>)})}
            </ul>
          )}
        </section>
        <section className="aaid-settings-section">
          <h3 className="aaid-settings-label">{t('settings.defaultAgent')}</h3>
          <div className="aaid-settings-switchrow">
            <span>{t('settings.defaultAgent')}</span>
            <Menu
              portal
              side="bottom"
              align="end"
              autoFocus
              open={agentMenuOpen}
              onClose={() => { setAgentMenuOpen(false) }}
              anchor={(
                <Button
                  variant="outline"
                  size="sm"
                  disabled={saving || available.length === 0}
                  aria-haspopup="menu"
                  aria-expanded={agentMenuOpen}
                  aria-label={t('settings.defaultAgent')}
                  onClick={() => { setAgentMenuOpen(!agentMenuOpen) }}
                >
                  <span className="aaid-settings-picker">
                    {selectedAgent !== undefined && <AgentMark provider={selectedAgent} size={14} />}
                    <span className="aaid-label">{selectedAgent?.label ?? t('composer.thinkingDefault')}</span>
                    <IconChevronDownOutlineRegular size={12} />
                  </span>
                </Button>
              )}
            >
              <MenuItemButton onSelect={() => { setAgentMenuOpen(false); actions.edit('defaultAgent', ''); actions.edit('defaultMode', '') }}>
                <span className="aaid-menu-row-content">
                  <span className="aaid-menu-item-title">{t('composer.thinkingDefault')}</span>
                  {checkMark(form.defaultAgent.text === '')}
                </span>
              </MenuItemButton>
              {available.map(p => (
                <MenuItemButton
                  key={p.id}
                  icon={<AgentMark provider={p} size={16} />}
                  onSelect={() => { setAgentMenuOpen(false); actions.edit('defaultAgent', p.id); actions.edit('defaultMode', '') }}
                >
                  <span className="aaid-menu-row-content">
                    <span className="aaid-menu-item-title">{p.label}</span>
                    {checkMark(form.defaultAgent.text === p.id)}
                  </span>
                </MenuItemButton>
              ))}
            </Menu>
          </div>
          <div className="aaid-settings-switchrow">
            <span>{t('settings.defaultMode')}</span>
            <Menu
              portal
              side="bottom"
              align="end"
              autoFocus
              open={modeMenuOpen}
              onClose={() => { setModeMenuOpen(false) }}
              anchor={(
                <Button
                  variant="outline"
                  size="sm"
                  disabled={saving || form.defaultAgent.text === '' || defaultModes.length === 0}
                  aria-haspopup="menu"
                  aria-expanded={modeMenuOpen}
                  aria-label={t('settings.defaultMode')}
                  onClick={() => { setModeMenuOpen(!modeMenuOpen) }}
                >
                  <span className="aaid-settings-picker">
                    <span className="aaid-label">{selectedMode?.label ?? t('composer.thinkingDefault')}</span>
                    <IconChevronDownOutlineRegular size={12} />
                  </span>
                </Button>
              )}
            >
              <MenuItemButton onSelect={() => { setModeMenuOpen(false); actions.edit('defaultMode', '') }}>
                <span className="aaid-menu-row-content">
                  <span className="aaid-menu-item-title">{t('composer.thinkingDefault')}</span>
                  {checkMark(form.defaultMode.text === '')}
                </span>
              </MenuItemButton>
              {defaultModes.map(m => (
                <MenuItemButton
                  key={m.id}
                  onSelect={() => { setModeMenuOpen(false); actions.edit('defaultMode', m.id) }}
                >
                  <span className="aaid-menu-row-content">
                    <span className="aaid-menu-item-body">
                      <span className="aaid-menu-item-title">{m.label}</span>
                      {m.description !== undefined && <span className="aaid-menu-item-hint">{m.description}</span>}
                    </span>
                    {checkMark(form.defaultMode.text === m.id)}
                  </span>
                </MenuItemButton>
              ))}
            </Menu>
          </div>
          <div className="aaid-settings-switchrow"><span>{t('settings.defaultBehavior')}</span>
            <SegmentedControl id="aaid-active-turn-behavior" label={t('settings.defaultBehavior')} value={form.activeTurnBehavior.text} onChange={v => { actions.edit('activeTurnBehavior', v === 'queue' || v === 'interrupt' ? v : 'steer') }} options={[
              { value: 'steer', label: t('settings.behaviorSteer') },
              { value: 'queue', label: t('settings.behaviorQueue') },
              { value: 'interrupt', label: t('settings.behaviorInterrupt') },
            ]} />
          </div>
          <div className="aaid-settings-switchrow">
            <span>{t('settings.connectOnStart')}</span>
            <Switch checked={form.connectOnStart.text === 'true'} disabled={saving} label={t('settings.connectOnStart')} onChange={next => { actions.edit('connectOnStart', next ? 'true' : 'false') }} />
          </div>
          <div className="aaid-settings-switchrow">
            <span>{t('settings.midChatSwitch')}</span>
            <Switch checked={form.allowMidChatProviderSwitch.text === 'true'} disabled={saving} label={t('settings.midChatSwitch')} onChange={next => { actions.edit('allowMidChatProviderSwitch', next ? 'true' : 'false') }} />
          </div>
          <TextSetting id="aaid-idle-timeout" label={t('settings.idleTimeout')} state={form.turnIdleTimeoutMs} numeric placeholder="900000" disabled={saving} t={t} onEdit={text => { actions.edit('turnIdleTimeoutMs', text) }} onReset={() => { actions.resetField('turnIdleTimeoutMs') }} />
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
            <TextSetting id="aaid-credential-ref" label={t('settings.credentialRef')} state={form.credentialRef} placeholder="all-agents-in-dsh/paseo-token" disabled={saving} t={t} onEdit={text => { actions.edit('credentialRef', text) }} onReset={() => { actions.resetField('credentialRef') }} />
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
      </SettingsForm>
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
    </section>
  )
}
