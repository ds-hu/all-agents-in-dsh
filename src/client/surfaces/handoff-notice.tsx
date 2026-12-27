import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { isTurnActive } from '../../shared/state-machines.js'
import type { AaidSessionStore } from '../store/session.js'
import { Button } from '../ui/dsh-ui.js'
import type { T } from './surface-types.js'

/** Pending handoffs survive reloads and are consumed by the first successful send. */
export function HandoffNotice({ store, t }: { store: AaidSessionStore; t: T }): ReactNode {
  const { view } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!view || isTurnActive(view.turnState)) return null
  const { handoff, forkFromTurn } = view
  if (!handoff && !forkFromTurn) return null
  const cancel = async (): Promise<void> => {
    if (!handoff || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await store.switchProvider(handoff.providerId, true)
      if (!result.ok) setError(result.error)
    } catch (cause) {
      setError(String(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="aaid-handoff-banner" data-aaid-handoff role="status">
      {handoff ? <>
        <span>{t('composer.switchQueued', { provider: [handoff.providerId, handoff.modelId].filter(Boolean).join(' · ') })}</span>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void cancel() }}>{t('composer.cancelSwitch')}</Button>
        {error && <span role="alert" className="aaid-error-text">{t('composer.switchFailed', { message: error })}</span>}
      </> : <span>{t('composer.forkQueued', { turn: forkFromTurn! })}</span>}
    </div>
  )
}
