/**
 * Settings entry: the root-scoped `settings.section` registration.
 *
 * Renders the compact {@link SettingsSection} card (global store + `t`) and,
 * when the card's details button dispatches `aaid:open-settings`, opens the
 * full {@link SettingsPage} in a local {@link Modal}. Opening fetches
 * `settings.get` through the transport (the only fetch this shell owns);
 * saving goes through `settings.set` and the returned view re-seeds the page,
 * so a reload of the modal never shows a stale draft against the host.
 *
 * The section is root-scoped (no `sessionId` inject): it reads the global
 * store, which the entry creates once per plugin mount. The `t` prop is the
 * slot kit's `aaid` translator, arrived via the registration's `locale`.
 *
 * @module all-agents-in-dsh/client/surfaces/settings-entry
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { AAID_OPEN_SETTINGS_EVENT, SettingsPage, SettingsSection } from './settings.js'
import type { AaidSettingsView } from '../../shared/protocol.js'
import type { AaidRpcValue } from '../../shared/protocol.js'
import type { AaidGlobalStore } from '../store/global.js'
import type { AaidClientTransport } from '../store/transport.js'
import { Modal } from '../ui/primitives.js'
import type { AaidT } from './settings-types.js'

/** Props of {@link SettingsEntry}: the root settings-section occupant. */
export interface SettingsEntryProps {
  /** Connection-wide read model (status/catalog/connection actions). */
  readonly store: AaidGlobalStore
  /** Browser RPC transport for `settings.get` / `settings.set`. */
  readonly transport: AaidClientTransport
  /** Namespace translator (the slot kit's `aaid` seat). */
  readonly t: AaidT
}

/**
 * Render the settings section; open the full page modal on the card's
 * details event. `settings.get` is fetched on open (single-flight by the
 * `open` edge), `settings.set` on save; failures reject into the page's
 * inline error line instead of throwing out of the slot.
 */
export function SettingsEntry({ store, transport, t }: SettingsEntryProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState<AaidSettingsView | undefined>(undefined)

  // The settings section is the one native-scoped consumer of the global
  // connection: retain it while this section is mounted so a Standard Session
  // that never opens settings still makes zero `/api/aaid` requests.
  useEffect(() => {
    if (!open) return
    store.retain()
    return () => { store.release() }
  }, [open, store])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    // `settings.get` carries no request fields; the transport types its
    // payload slot as the response value, so the empty object casts through
    // (the same narrow cast the stores use for their request payloads).
    void transport.call('settings.get', {} as unknown as AaidRpcValue<'settings.get'>).then((response) => {
      if (cancelled) return
      if (response.ok) setSettings(response.value)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [open, transport])

  useEffect(() => {
    const onOpen = (): void => { setOpen(true) }
    window.addEventListener(AAID_OPEN_SETTINGS_EVENT, onOpen)
    return () => { window.removeEventListener(AAID_OPEN_SETTINGS_EVENT, onOpen) }
  }, [])

  const onSave = async (patch: Partial<AaidSettingsView>): Promise<void> => {
    const response = await transport.call(
      'settings.set',
      { settings: patch } as unknown as AaidRpcValue<'settings.set'>,
    )
    if (!response.ok) throw new Error(response.error)
    setSettings(response.value)
  }

  return (
    <>
      <SettingsSection store={store} t={t} />
      <Modal open={open} onClose={() => { setOpen(false) }} title={t('settings.title')}>
        <SettingsPage store={store} settings={settings} onSave={onSave} t={t} />
      </Modal>
    </>
  )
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
  return (
    <div data-aaid-settings-bundle-page>
      <SettingsPage store={store} settings={settings} onSave={onSave} t={t} />
    </div>
  )
}
