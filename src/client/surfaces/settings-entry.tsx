/**
 * Settings entry: the root-scoped `settings.section` registration.
 *
 * The card is a compact status summary; its details action asks the shell's
 * native plugin navigation to open this bundle's page. The full form lives in
 * {@link SettingsBundlePage} under `plugins.bundle.config`, so this module owns
 * no modal, page chrome, or settings fetch of its own.
 *
 * @module all-agents-in-dsh/client/surfaces/settings-entry
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { SettingsPage, SettingsSection } from './settings.js'
import type { AaidSettingsView } from '../../shared/protocol.js'
import type { AaidRpcValue } from '../../shared/protocol.js'
import type { AaidGlobalStore } from '../store/global.js'
import type { AaidClientTransport } from '../store/transport.js'
import type { AaidT } from './settings-types.js'

/** Props of {@link SettingsEntry}: the root settings-section occupant. */
export interface SettingsEntryProps {
  /** Connection-wide read model (status/catalog/connection actions). */
  readonly store: AaidGlobalStore
  /** Browser RPC transport for `settings.get` / `settings.set`. */
  readonly transport: AaidClientTransport
  /** Namespace translator (the slot kit's `aaid` seat). */
  readonly t: AaidT
  /** Open the native bundle page; absent in shells without plugin navigation. */
  readonly onOpen?: () => void
}

/**
 * Render the compact settings card.
 * @param props - store, translator and the native open action.
 * @returns the summary card.
 */
export function SettingsEntry({ store, t, onOpen }: SettingsEntryProps): ReactNode {
  return <SettingsSection store={store} t={t} {...onOpen === undefined ? {} : { onOpen }} />
}

/**
 * Native Plugins-page configuration body for this bundle.
 *
 * The Plugins page owns the title, one-liner and navigation; this component
 * only loads `settings.get` on mount and renders {@link SettingsPage}. There
 * is no local modal: DSH's plugin page is the full-page surface.
 *
 * @param props - global store, RPC transport and translator.
 * @returns the settings form body.
 */
export function SettingsBundlePage({ store, transport, t }: SettingsEntryProps): ReactNode {
  const [settings, setSettings] = useState<AaidSettingsView | undefined>(undefined)
  useEffect(() => {
    store.retain()
    return () => { store.release() }
  }, [store])
  useEffect(() => {
    let cancelled = false
    void transport.call('settings.get', {} as unknown as AaidRpcValue<'settings.get'>).then((response) => {
      if (!cancelled && response.ok) setSettings(response.value)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [transport])
  const onSave = async (patch: Partial<AaidSettingsView>): Promise<void> => {
    const response = await transport.call('settings.set', { settings: patch } as unknown as AaidRpcValue<'settings.set'>)
    if (!response.ok) throw new Error(response.error)
    setSettings(response.value)
  }
  const onDiagnostic = async (providerId: string): Promise<string> => {
    const response = await transport.call('provider.diagnostic', { providerId } as unknown as AaidRpcValue<'provider.diagnostic'>)
    if (!response.ok) throw new Error(response.error)
    return response.value.diagnostic
  }
  const onImportLegacy = async () => {
    const response = await transport.call('settings.importLegacy', {} as unknown as AaidRpcValue<'settings.importLegacy'>)
    if (!response.ok) throw new Error(response.error)
    setSettings(response.value.settings)
    return response.value
  }
  return (
    <div data-aaid-settings-bundle-page>
      <SettingsPage store={store} settings={settings} onSave={onSave} onDiagnostic={onDiagnostic} onImportLegacy={onImportLegacy} t={t} />
    </div>
  )
}
