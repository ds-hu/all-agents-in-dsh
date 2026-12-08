/**
 * Settings page: the daemon connection and the agents this installation offers.
 *
 * DSH renders a bundle's configuration page by filling the
 * `plugins.bundle.config` keyed slot with the bundle package name — so this
 * component is the plugin's entire configuration UI, and it must show the live
 * state on open (connection + which agents are on) with no interaction, because
 * that page is also where a new installation is diagnosed.
 *
 * State comes from two places, each with a single owner:
 * * connection and catalog: the plugin's read model (`/aaid/status` + the SSE
 *   stream), which is already warm before this page opens;
 * * the user's own choices: the standard configuration form for entry
 *   `all-agents-in-dsh` (`enabledAgents`, `daemonUrl`, `showPlan`,
 *   `showNotices`), so edits land in the profile file like every other plugin's.
 *
 * @module all-agents-in-dsh/client/settings
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { Button, Input, StateDot, Switch, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AaidAgentView } from '../shared/api.js'
import type { AaidConfigForm, AaidConfigValues } from './config.js'
import type { AaidKey } from './locales.js'
import type { AaidClientStore } from './store.js'

/** Props of the settings entry: render target, inject face, locale seat. */
export interface SettingsProps extends PropsLocale<'aaid'> {
  /** Which surface the plugin manager is drawing; only the full page is ours. */
  readonly view?: 'page' | 'summary' | undefined
  /** Shared read model (connection + catalog + commands). */
  readonly aaid: AaidClientStore
  /** This bundle's configuration form. */
  readonly config: AaidConfigForm
}

/** Localized readiness word per agent state. */
const AGENT_STATE_KEY: Record<AaidAgentView['status'], AaidKey> = {
  ready: 'settings.ready',
  loading: 'settings.loading',
  error: 'settings.error',
  unavailable: 'settings.unavailable',
}

/**
 * Map an agent state onto the shared status-dot language.
 *
 * @param status - daemon-reported readiness.
 * @returns the dot state.
 */
function agentDot(status: AaidAgentView['status']): StateDotState {
  switch (status) {
    case 'ready': return 'done'
    case 'loading': return 'ongoing'
    case 'error': return 'error'
    case 'unavailable': return 'idle'
  }
}

/**
 * Restrict a daemon-supplied documentation URL to safe protocols.
 *
 * The manifest comes from a local daemon, but it is still third-party data: a
 * `javascript:` href would be live in the settings page.
 *
 * @param value - candidate URL.
 * @returns the URL when it is http(s), otherwise undefined.
 */
function safeHref(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return /^https?:\/\//i.test(value) ? value : undefined
}

/**
 * Build the effective "on" set.
 *
 * The stored list may be empty, which the Host reads as "offer every ready
 * agent"; mirroring that rule is what makes the switches show the real state on
 * a fresh installation.
 *
 * @param agents - catalog entries.
 * @param enabledAgents - stored list.
 * @returns the kinds currently on.
 */
function effectiveAgents(agents: readonly AaidAgentView[], enabledAgents: readonly string[]): ReadonlySet<string> {
  if (enabledAgents.length > 0) return new Set(enabledAgents)
  return new Set(
    agents
      .filter(agent => agent.status === 'ready' || agent.status === 'loading')
      .map(agent => agent.kind),
  )
}

/**
 * Turn one toggle into the next stored list, preserving daemon order.
 *
 * Kinds the daemon no longer reports are kept when they were on, so a temporary
 * provider outage does not silently erase the user's choice.
 *
 * @param agents - catalog entries.
 * @param current - kinds currently on.
 * @param kind - toggled kind.
 * @param next - desired state.
 * @returns the list to store.
 */
function nextAgentList(
  agents: readonly AaidAgentView[],
  current: ReadonlySet<string>,
  kind: string,
  next: boolean,
): string[] {
  const wanted = new Set(current)
  if (next) wanted.add(kind)
  else wanted.delete(kind)
  const ordered: string[] = []
  for (const agent of agents) {
    if (wanted.has(agent.kind)) ordered.push(agent.kind)
  }
  for (const pending of wanted) {
    if (!agents.some(agent => agent.kind === pending)) ordered.push(pending)
  }
  return ordered
}

/** One agent row: identity, readiness, and the enable switch. */
function AgentRow({ agent, enabled, disabled, t, onToggle }: {
  readonly agent: AaidAgentView
  readonly enabled: boolean
  readonly disabled: boolean
  readonly t: SettingsProps['t']
  readonly onToggle: (next: boolean) => void
}) {
  const docs = safeHref(agent.docsUrl)
  const meta = [
    agent.kind,
    t('settings.models', { count: agent.models.length }),
    ...(agent.modes.length === 0 ? [] : [t('settings.modes', { count: agent.modes.length })]),
  ].join(' · ')
  return (
    <li className="aaid-settings-agent" data-aad-agent={agent.kind} data-aad-agent-status={agent.status}>
      <div className="aaid-settings-agentbody">
        <span className="aaid-settings-agentname">
          {agent.label}
          <span className="aaid-settings-statusline">
            <StateDot state={agentDot(agent.status)} size={8} />
            {t(AGENT_STATE_KEY[agent.status])}
          </span>
        </span>
        <span className="aaid-settings-agentmeta">{meta}</span>
        {agent.error === undefined ? null : <span className="aaid-settings-agenterror">{agent.error}</span>}
        {docs === undefined
          ? null
          : <a className="aaid-settings-agentdocs" href={docs} target="_blank" rel="noreferrer">{t('settings.docs')}</a>}
      </div>
      <span
        className="aaid-settings-toggle"
        data-aad-agent-toggle={agent.kind}
        data-aad-enabled={enabled ? 'true' : 'false'}
      >
        <Switch
          checked={enabled}
          onChange={onToggle}
          disabled={disabled}
          label={t('settings.enableAgent', { agent: agent.label })}
          title={disabled ? t('settings.configUnavailable') : undefined}
        />
      </span>
    </li>
  )
}

/**
 * Render the bundle configuration page.
 *
 * @param props - render target, shared read model, configuration form, locale.
 * @returns the page, or null on the manager's summary surface.
 */
export function SettingsPage({ view, aaid, config, t }: SettingsProps) {
  const status = useSyncExternalStore(aaid.subscribe, () => aaid.getSnapshot().status, () => undefined)
  const configSnapshot = useSyncExternalStore(config.subscribe, config.getSnapshot, config.getSnapshot)
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    // The stream is already open; this covers the window before its first frame
    // and the environments where SSE is unavailable.
    aaid.ensureStatus()
  }, [aaid])

  /** Run one command, funnelling failures into the one error line. */
  const run = (key: string, task: () => Promise<void>): void => {
    setBusy(key)
    setError(undefined)
    void task()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : t('settings.actionFailed'))
      })
      .finally(() => { setBusy(undefined) })
  }

  /** Run one connection command and re-read the projection. */
  const command = (key: 'connect' | 'disconnect' | 'refresh'): void => {
    run(key, async () => {
      const result = await aaid[key]()
      if (!result.ok) throw new Error(result.error ?? t('settings.actionFailed'))
      await aaid.reloadStatus()
    })
  }

  if (view !== undefined && view !== 'page') return null

  const values: AaidConfigValues = configSnapshot.value ?? {}
  const writable = configSnapshot.writable
  const agents = status?.agents ?? []
  const stored = values.enabledAgents ?? []
  const current = effectiveAgents(agents, stored)
  const connected = status?.connected === true
  const daemonUrl = values.daemonUrl ?? ''
  const urlValue = draft ?? daemonUrl
  const urlDirty = draft !== null && draft.trim() !== daemonUrl
  const connectionLabel = status === undefined
    ? t('settings.loading')
    : connected ? t('settings.connected') : t('settings.disconnected')

  return (
    <section className="aaid-settings" data-aad-settings aria-label={t('app.title')}>
      <header className="aaid-settings-head">
        <h2 className="aaid-settings-title">{t('app.title')}</h2>
        <p className="aaid-settings-desc">{t('settings.description')}</p>
      </header>

      <section className="aaid-settings-section">
        <div className="aaid-settings-sectionhead">
          <h3 className="aaid-settings-label">{t('settings.title')}</h3>
          <span
            className="aaid-settings-state"
            data-aad-connection
            data-aad-connected={connected ? 'true' : 'false'}
            data-state={status === undefined ? 'unknown' : connected ? 'connected' : 'disconnected'}
          >
            <StateDot state={status === undefined ? 'ongoing' : connected ? 'done' : 'idle'} size={8} />
            {connectionLabel}
          </span>
          {status?.daemonVersion === undefined
            ? null
            : <span className="aaid-settings-hint">{t('settings.version')}: {status.daemonVersion}</span>}
        </div>

        <div className="aaid-settings-urlrow">
          <Input
            value={urlValue}
            placeholder={t('settings.daemonPlaceholder')}
            aria-label={t('settings.daemon')}
            disabled={!writable || busy === 'url'}
            onChange={(event) => { setDraft(event.target.value) }}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={!writable || !urlDirty || busy === 'url'}
            onClick={() => {
              const next = (draft ?? '').trim()
              if (next === '') return
              run('url', async () => {
                const ok = await config.set('daemonUrl', next)
                if (!ok) throw new Error(t('settings.configUnavailable'))
                setDraft(null)
                await aaid.reloadStatus()
              })
            }}
          >
            {busy === 'url' ? t('settings.saving') : t('settings.save')}
          </Button>
        </div>

        <div className="aaid-settings-actions">
          {connected
            ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy !== undefined}
                  onClick={() => { command('disconnect') }}
                >
                  {busy === 'disconnect' ? t('settings.connecting') : t('settings.disconnect')}
                </Button>
              )
            : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy !== undefined}
                  onClick={() => { command('connect') }}
                >
                  {busy === 'connect' ? t('settings.connecting') : t('settings.connect')}
                </Button>
              )}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy !== undefined}
            onClick={() => { command('refresh') }}
          >
            {busy === 'refresh' ? t('settings.refreshing') : t('settings.refresh')}
          </Button>
        </div>

        {status?.error === undefined ? null : <p className="aaid-settings-error">{status.error}</p>}
        {error === undefined ? null : <p className="aaid-settings-error">{error}</p>}
        {writable ? null : <p className="aaid-settings-hint">{t('settings.configUnavailable')}</p>}
        {status === undefined || status.diagnostics.length === 0
          ? null
          : <pre className="aaid-settings-diagnostics">{status.diagnostics.join('\n')}</pre>}
      </section>

      <section className="aaid-settings-section">
        <div className="aaid-settings-sectionhead">
          <h3 className="aaid-settings-label">{t('settings.agents')}</h3>
        </div>
        <p className="aaid-settings-hint">{t('settings.agentsHint')}</p>
        {agents.length === 0
          ? <p className="aaid-settings-empty">{t('settings.noAgents')}</p>
          : (
              <ul className="aaid-settings-list">
                {agents.map(agent => (
                  <AgentRow
                    key={agent.kind}
                    agent={agent}
                    enabled={current.has(agent.kind)}
                    disabled={!writable || busy === `agent:${agent.kind}`}
                    t={t}
                    onToggle={(next) => {
                      run(`agent:${agent.kind}`, async () => {
                        const list = nextAgentList(agents, current, agent.kind, next)
                        const ok = await config.set('enabledAgents', list)
                        if (!ok) throw new Error(t('settings.configUnavailable'))
                        await aaid.reloadStatus()
                      })
                    }}
                  />
                ))}
              </ul>
            )}
      </section>

      <section className="aaid-settings-section">
        <div className="aaid-settings-sectionhead">
          <h3 className="aaid-settings-label">{t('settings.rows')}</h3>
        </div>
        <div className="aaid-settings-switchrow">
          <span className="aaid-settings-switchtext">
            <span>{t('settings.showPlan')}</span>
            <span className="aaid-settings-hint">{t('settings.showPlanHint')}</span>
          </span>
          <Switch
            checked={values.showPlan ?? true}
            disabled={!writable || busy === 'showPlan'}
            label={t('settings.showPlan')}
            onChange={(next) => {
              run('showPlan', async () => {
                const ok = await config.set('showPlan', next)
                if (!ok) throw new Error(t('settings.configUnavailable'))
              })
            }}
          />
        </div>
        <div className="aaid-settings-switchrow">
          <span className="aaid-settings-switchtext">
            <span>{t('settings.showNotices')}</span>
            <span className="aaid-settings-hint">{t('settings.showNoticesHint')}</span>
          </span>
          <Switch
            checked={values.showNotices ?? true}
            disabled={!writable || busy === 'showNotices'}
            label={t('settings.showNotices')}
            onChange={(next) => {
              run('showNotices', async () => {
                const ok = await config.set('showNotices', next)
                if (!ok) throw new Error(t('settings.configUnavailable'))
              })
            }}
          />
        </div>
      </section>

      <p className="aaid-settings-footer">{t('settings.loopbackOnly')}</p>
    </section>
  )
}
