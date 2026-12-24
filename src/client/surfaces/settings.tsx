/**
 * AAID settings surfaces: compact `settings.section` card + full page.
 *
 * The full page uses DSH's native `SettingsForm`, `SettingsFormModel`,
 * `SettingsValueField`, `Menu` and `MenuItemButton` (no hand-rolled draft
 * state machine or raw `<select>` elements). Because Paseo's pure Agent core
 * runs embedded inside the plugin, there are no external daemon URL, CLI
 * control, multi-host, or credential fields.
 *
 * @module all-agents-in-dsh/client/surfaces/settings
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { AaidSettingsView, AaidStatusView } from '../../shared/protocol.js'
import type { AaidKey } from '../ui/locales.js'
import {
  Button,
  CodeBlock,
  DisclosureRow,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  Menu,
  MenuItemButton,
  SegmentedControl,
  SettingsForm,
  SettingsFormModel,
  SettingsValueField,
  StateDot,
  Switch,
  Tag,
  settingsTextField,
  type SettingsFieldSpec,
  type SettingsFieldState,
  type SettingsFormPathOp,
  type SettingsFormScope,
  type SettingsFormScopeSnapshot,
  type SettingsFormShell,
  type StateDotState,
} from '../ui/dsh-ui.js'
import { AgentMark } from '../ui/agent-icon.js'
import type { SettingsPageProps, SettingsSectionProps } from './settings-types.js'

/** Diagnostics lines shown on the page (bounded tail of the status log). */
const DIAGNOSTICS_TAIL = 40

/** Embedded engine lifecycle -> status-dot colour. */
function connectionDot(connection: AaidStatusView['connection']): StateDotState {
  switch (connection) {
    case 'connected': return 'done'
    case 'connecting': case 'reconnecting': return 'ongoing'
    case 'failed': return 'error'
    case 'disconnected': return 'idle'
  }
}

/** Embedded engine lifecycle -> localized label key. */
function engineStateKey(status: AaidStatusView | undefined): AaidKey {
  if (status === undefined) return 'state.loading'
  switch (status.connection) {
    case 'connected': return 'settings.engineReady'
    case 'connecting': case 'reconnecting': return 'settings.engineStarting'
    case 'failed': return 'settings.engineError'
    case 'disconnected': return 'settings.engineStopped'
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
function providerEnabled(id: string, selected: readonly string[], readyOrLoading: boolean, allReadyMode: boolean): boolean {
  return allReadyMode ? readyOrLoading : selected.includes(id)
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
 * Compact `settings.section` card: title/description, embedded engine dot,
 * engine version, provider count, refresh action, and a details button that
 * asks the shell's native plugin navigation to open the bundle page.
 */
export function SettingsSection({ store, t, onOpen }: SettingsSectionProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [refreshing, setRefreshing] = useState(false)
  const status = state.status
  const providerCount = status?.providers.length ?? state.catalog?.providers.length ?? 0
  const refresh = (): void => {
    if (refreshing) return
    setRefreshing(true)
    void store.refreshCatalog().finally(() => { setRefreshing(false) })
  }
  return (
    <section className="aaid-settings aaid-card-body" data-aaid-settings-section aria-label={t('settings.title')}>
      <div className="aaid-track-head">
        <span className="aaid-track-title">{t('settings.title')}</span>
        <span className="aaid-track-count" data-aaid-connection>
          <StateDot state={status === undefined ? 'ongoing' : connectionDot(status.connection)} /> {t(engineStateKey(status))}
        </span>
      </div>
      <p className="aaid-settings-desc">{t('settings.description')}</p>
      {status?.engineVersion === undefined ? null : (
        <p className="aaid-note" data-aaid-engine-version>
          {t('settings.engineVersion', { version: status.engineVersion })}
        </p>
      )}
      <p className="aaid-note" data-aaid-provider-count>
        {t('settings.providerCount', { count: providerCount })}
      </p>
      {status?.error === undefined ? null : <p className="aaid-error-text" role="alert">{status.error}</p>}
      {state.lastError === undefined || state.lastError === status?.error ? null : <p className="aaid-error-text" role="alert">{state.lastError}</p>}
      <div className="aaid-card-actions">
        <Button variant="outline" size="sm" disabled={refreshing || status === undefined} onClick={refresh}>
          {t('settings.engineRefresh')}
        </Button>
        <Button data-aaid-open-settings variant="ghost" size="sm" disabled={onOpen === undefined} aria-label={t('settings.openDetails')} onClick={() => { onOpen?.() }}>
          {t('settings.openDetails')}
        </Button>
      </div>
    </section>
  )
}

/** Flat shape staged through DSH's `SettingsFormModel`. */
interface SettingsFormValue {
  readonly enabledAgents: readonly string[]
  readonly enabledAgentsMode: AaidSettingsView['enabledAgentsMode']
  readonly defaultAgent: string
  readonly defaultMode: string
  readonly activeTurnBehavior: AaidSettingsView['activeTurnBehavior']
  readonly allowMidChatProviderSwitch: boolean
  readonly turnIdleTimeoutMs: number
  readonly providerOverrides: string
}

function toFormValue(settings: AaidSettingsView | undefined): SettingsFormValue | undefined {
  if (settings === undefined) return undefined
  const defaultAgent = settings.defaultAgent ?? ''
  return {
    enabledAgents: settings.enabledAgents ?? [],
    enabledAgentsMode: settings.enabledAgentsMode ?? 'all-ready',
    defaultAgent,
    defaultMode: (settings.defaultModes ?? {})[defaultAgent] ?? '',
    activeTurnBehavior: settings.activeTurnBehavior ?? 'queue',
    allowMidChatProviderSwitch: settings.allowMidChatProviderSwitch ?? false,
    turnIdleTimeoutMs: settings.turnIdleTimeoutMs ?? 900_000,
    providerOverrides: JSON.stringify(settings.providerOverrides ?? {}, null, 2),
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

function jsonRecordField(field: string): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2),
    parse: (text) => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'set', value: '{}' }
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
        for (const entry of Object.values(parsed)) {
          if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined
        }
        return { kind: 'set', value: JSON.stringify(parsed, null, 2) }
      } catch {
        return undefined
      }
    },
  }
}

const SETTINGS_FIELD_SPECS: SettingsFieldSpec[] = [
  stringArrayField('enabledAgents'),
  enumField('enabledAgentsMode', ['all-ready', 'selected']),
  settingsTextField('defaultAgent'),
  settingsTextField('defaultMode'),
  enumField('activeTurnBehavior', ['steer', 'queue', 'interrupt']),
  booleanField('allowMidChatProviderSwitch'),
  minNumberField('turnIdleTimeoutMs', 1000),
  jsonRecordField('providerOverrides'),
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
  readonly enabledAgents: SettingsFieldState
  readonly enabledAgentsMode: SettingsFieldState
  readonly defaultAgent: SettingsFieldState
  readonly defaultMode: SettingsFieldState
  readonly activeTurnBehavior: SettingsFieldState
  readonly allowMidChatProviderSwitch: SettingsFieldState
  readonly turnIdleTimeoutMs: SettingsFieldState
  readonly providerOverrides: SettingsFieldState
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
      case 'turnIdleTimeoutMs':
        if (op.op === 'set') patch.turnIdleTimeoutMs = Number(op.value)
        break
      case 'providerOverrides':
        if (op.op === 'unset') {
          patch.providerOverrides = {}
        } else if (op.op === 'set' && typeof op.value === 'string') {
          patch.providerOverrides = JSON.parse(op.value) as AaidSettingsView['providerOverrides']
        }
        break
    }
  }

  if (touchedAgent) patch.defaultAgent = nextAgent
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
export function SettingsPage({ store, settings, onSave, onDiagnostic, onImportLegacy, t }: SettingsPageProps): ReactNode {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [error, setError] = useState<string | undefined>(undefined)
  const [refreshing, setRefreshing] = useState(false)
  const [agentMenuOpen, setAgentMenuOpen] = useState(false)
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const [overridesOpen, setOverridesOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importNotice, setImportNotice] = useState<string | undefined>(undefined)
  const [importError, setImportError] = useState<string | undefined>(undefined)
  const [diagReports, setDiagReports] = useState<Readonly<Record<string, string>>>({})
  const [diagBusy, setDiagBusy] = useState<ReadonlySet<string>>(new Set())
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
      enabledAgents: model.field('enabledAgents'),
      enabledAgentsMode: model.field('enabledAgentsMode'),
      defaultAgent: model.field('defaultAgent'),
      defaultMode: model.field('defaultMode'),
      activeTurnBehavior: model.field('activeTurnBehavior'),
      allowMidChatProviderSwitch: model.field('allowMidChatProviderSwitch'),
      turnIdleTimeoutMs: model.field('turnIdleTimeoutMs'),
      providerOverrides: model.field('providerOverrides'),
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
  const providers = status?.providers ?? state.catalog?.providers ?? []
  const orderedProviders = [
    ...providers.filter(p => p.status === 'ready' || p.status === 'loading'),
    ...providers.filter(p => p.status !== 'ready' && p.status !== 'loading'),
  ]
  const enabledList = parseStringList(form.enabledAgents.text)
  const effective = new Set<string>()
  const allReadyMode = form.enabledAgentsMode.text === 'all-ready'
  for (const p of providers) {
    if (providerEnabled(p.id, enabledList, p.status === 'ready' || p.status === 'loading', allReadyMode)) effective.add(p.id)
  }
  const diagnostics = (status?.diagnostics ?? []).slice(-DIAGNOSTICS_TAIL)
  const available = providers.filter(p => p.status === 'ready' || p.status === 'loading')
  const selectedAgent = available.find(p => p.id === form.defaultAgent.text)
    ?? providers.find(p => p.id === form.defaultAgent.text)
  const defaultModes = selectedAgent?.modes ?? []
  const selectedMode = defaultModes.find(m => m.id === form.defaultMode.text)

  const refreshCatalog = (): void => {
    if (refreshing) return
    setRefreshing(true)
    void store.refreshCatalog().finally(() => { setRefreshing(false) })
  }

  const copyDiagnostics = (): void => {
    if (diagnostics.length > 0) void navigator.clipboard?.writeText(diagnostics.join('\n')).catch(() => undefined)
  }

  const runProviderDiagnostic = (providerId: string): void => {
    if (onDiagnostic === undefined || diagBusy.has(providerId)) return
    setDiagBusy(current => new Set(current).add(providerId))
    void onDiagnostic(providerId).then((report) => {
      setDiagReports(current => ({ ...current, [providerId]: report }))
    }).catch((cause: unknown) => {
      const msg = messageOf(cause, 'unknown error')
      setDiagReports(current => ({ ...current, [providerId]: t('settings.providerDiagnosticFailed', { message: msg }) }))
    }).finally(() => {
      setDiagBusy(current => {
        const next = new Set(current)
        next.delete(providerId)
        return next
      })
    })
  }

  const runLegacyImport = (): void => {
    if (onImportLegacy === undefined || importing) return
    setImporting(true)
    setImportError(undefined)
    setImportNotice(undefined)
    void onImportLegacy().then((result) => {
      if (result.importedProviders.length === 0) {
        setImportNotice(t('settings.importLegacyEmpty', { path: result.sourcePath }))
      } else {
        setImportNotice(t('settings.importLegacyDone', {
          count: result.importedProviders.length,
          path: result.sourcePath,
          providers: result.importedProviders.join(', '),
        }))
      }
      setOverridesOpen(true)
    }).catch((cause: unknown) => {
      setImportError(t('settings.importLegacyFailed', { message: messageOf(cause, 'unknown error') }))
    }).finally(() => {
      setImporting(false)
    })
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
          readOnly: t('settings.readOnly'),
          saveFailed: error ?? t('settings.saveFailed'),
          save: t('common.save'),
          saving: t('common.saving'),
        }}
        onSave={actions.save}
        onDiscard={actions.discard}
      >
        <section className="aaid-settings-section" data-aaid-engine-panel>
          <div className="aaid-track-head">
            <h3 className="aaid-settings-label">{t('settings.engineSection')}</h3>
            <Button variant="ghost" size="sm" disabled={refreshing || status === undefined} onClick={refreshCatalog}>
              {t('settings.engineRefresh')}
            </Button>
          </div>
          <p className="aaid-note" data-aaid-connection>
            <StateDot state={status === undefined ? 'ongoing' : connectionDot(status.connection)} />{' '}
            {t(engineStateKey(status))}
            {status?.engineVersion === undefined ? '' : ` · ${t('settings.engineVersion', { version: status.engineVersion })}`}
          </p>
          {status?.dataDir === undefined ? null : (
            <p className="aaid-note" data-aaid-engine-datadir>{t('settings.engineDataDir', { path: status.dataDir })}</p>
          )}
          {status?.builtinPluginProviders === undefined ? null : (
            <p className="aaid-note" data-aaid-engine-plugins>{t('settings.enginePlugins', { count: status.builtinPluginProviders.length })}</p>
          )}
          <p className="aaid-settings-hint">{t('settings.zeroInjectionHint')}</p>
          {status?.error === undefined ? null : <p className="aaid-error-text" role="alert">{status.error}</p>}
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
              const diagReport = diagReports[p.id]
              const isChecking = diagBusy.has(p.id)
              return (
                <li key={p.id} data-aaid-provider={p.id}>
                  <div className="aaid-settings-switchrow">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <AgentMark provider={p} size={16} />
                      <span className="aaid-label">{p.label}</span>
                      <Tag tone={p.status === 'ready' ? 'success' : p.status === 'error' ? 'danger' : 'neutral'}>{readiness}</Tag>
                      {supportsRewind ? <Tag tone="info">Rewind</Tag> : null}
                      {p.description === undefined ? null : <span className="aaid-settings-hint">{p.description}</span>}
                      {p.error === undefined ? null : <span className="aaid-error-text"> {p.error}</span>}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {onDiagnostic === undefined ? null : (
                        <Button variant="ghost" size="sm" data-aaid-provider-diagnostic={p.id} disabled={isChecking} onClick={() => { runProviderDiagnostic(p.id) }}>
                          {isChecking ? t('settings.providerDiagnosticRunning') : t('settings.providerDiagnostic')}
                        </Button>
                      )}
                      <Switch checked={effective.has(p.id)} disabled={saving || form.enabledAgentsMode.text !== 'selected'} label={t('settings.enableAgent', { agent: p.label })} onChange={next => { actions.edit('enabledAgents', JSON.stringify(toggledAgents(providers.map(x => x.id), effective, p.id, next))) }} />
                    </span>
                  </div>
                  {diagReport === undefined ? null : (
                    <div data-aaid-provider-diagnostic-output={p.id} style={{ marginTop: 8 }}>
                      <CodeBlock code={diagReport} lang="log" copyLabel={t('terminal.copy')} copiedLabel={t('terminal.copied')} showHeader={false} />
                    </div>
                  )}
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
            <span>{t('settings.midChatSwitch')}</span>
            <Switch checked={form.allowMidChatProviderSwitch.text === 'true'} disabled={saving} label={t('settings.midChatSwitch')} onChange={next => { actions.edit('allowMidChatProviderSwitch', next ? 'true' : 'false') }} />
          </div>
          <TextSetting id="aaid-idle-timeout" label={t('settings.idleTimeout')} state={form.turnIdleTimeoutMs} numeric placeholder="900000" disabled={saving} t={t} onEdit={text => { actions.edit('turnIdleTimeoutMs', text) }} onReset={() => { actions.resetField('turnIdleTimeoutMs') }} />
        </section>
        <section className="aaid-settings-section" data-aaid-provider-overrides>
          <DisclosureRow
            icon={<StateDot state={Object.keys(settings?.providerOverrides ?? {}).length > 0 ? 'done' : 'idle'} />}
            title={t('settings.providerOverrides')}
            open={overridesOpen}
            expandable
            onToggle={() => { setOverridesOpen(!overridesOpen) }}
          >
            <p className="aaid-settings-hint">{t('settings.providerOverridesHint')}</p>
            <TextSetting
              id="aaid-provider-overrides"
              label={t('settings.providerOverridesLabel')}
              state={form.providerOverrides}
              placeholder="{}"
              disabled={saving}
              t={t}
              onEdit={text => { actions.edit('providerOverrides', text) }}
              onReset={() => { actions.resetField('providerOverrides') }}
            />
            {onImportLegacy === undefined ? null : (
              <div className="aaid-card-actions">
                <Button variant="outline" size="sm" data-aaid-import-legacy disabled={importing || saving} onClick={runLegacyImport}>
                  {importing ? t('settings.importLegacyImporting') : t('settings.importLegacy')}
                </Button>
              </div>
            )}
            {importNotice === undefined ? null : <p className="aaid-note" data-aaid-import-notice>{importNotice}</p>}
            {importError === undefined ? null : <p className="aaid-error-text" role="alert">{importError}</p>}
          </DisclosureRow>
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
    </section>
  )
}
