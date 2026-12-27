import { useEffect, useState, type ReactNode } from 'react'
import type { AaidProviderView, AaidRecentSessionView } from '../../shared/protocol.js'
import type { AaidSessionStore } from '../store/session.js'
import { Button, Input, Modal } from '../ui/dsh-ui.js'
import type { T } from './surface-types.js'

/** Only mounted on explicit request. Never fetch prompt bodies or preload other agents. */
export function ResumeSession({ store, provider, t, close }: {
  store: AaidSessionStore
  provider: AaidProviderView
  t: T
  close: () => void
}): ReactNode {
  const [rows, setRows] = useState<readonly AaidRecentSessionView[]>([])
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [retry, setRetry] = useState(0)
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<string>()

  useEffect(() => {
    let disposed = false
    setLoading(true)
    setError('')
    void store.recentSessions(provider.id, offset).then(result => {
      if (disposed) return
      if (!result.ok) { setError(result.error); return }
      const page = result.value.sessions
      setMore(page.length === 100)
      setRows(previous => [...new Map([...(offset ? previous : []), ...page]
        .map(row => [row.providerSessionId, row])).values()])
    }).catch(cause => { if (!disposed) setError(String(cause)) })
      .finally(() => { if (!disposed) setLoading(false) })
    return () => { disposed = true }
  }, [store, provider.id, offset, retry])

  const visible = rows.filter(row => [row.title, row.providerSessionId].some(
    value => value?.toLowerCase().includes(query.trim().toLowerCase()),
  ))
  const apply = async (): Promise<void> => {
    if (!selected || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await store.importApply(provider.id, selected)
      if (result.ok) close()
      else setError(result.error)
    } catch (cause) {
      setError(String(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open title={t('resume.title', { agent: provider.label })} closeLabel={t('common.close')}
      onClose={() => { if (!busy) close() }}
      footer={<>
        <Button variant="outline" size="sm" disabled={busy} onClick={close}>{t('common.cancel')}</Button>
        <Button variant="primary" size="sm" disabled={!selected || busy || loading} onClick={() => { void apply() }}>{t('resume.apply')}</Button>
      </>}>
      <div className="aaid-resume" data-aaid-resume>
        <p className="aaid-note">{t('resume.note')}</p>
        <Input type="search" placeholder={t('resume.search')} aria-label={t('resume.search')} disabled={busy}
          value={query} onChange={event => { setQuery(event.target.value); setSelected(undefined) }} />
        <div className="aaid-resume-list">
          {visible.map(row => (
            <button key={row.providerSessionId} type="button" disabled={busy} aria-pressed={selected === row.providerSessionId}
              className="aaid-resume-row" onClick={() => setSelected(row.providerSessionId)}>
              <strong>{row.title?.trim() || row.providerSessionId}</strong>
              <span className="aaid-note">{row.updatedAt !== undefined && new Date(row.updatedAt).toLocaleString()} {row.title && row.providerSessionId}</span>
            </button>
          ))}
        </div>
        {loading && <span role="status">{t('state.loading')}</span>}
        {!loading && !error && visible.length === 0 && <p role="status" className="aaid-note">{t('resume.empty')}</p>}
        {error && <p role="alert" className="aaid-error-text">{error}</p>}
        {!loading && (more || error) && <Button variant="outline" size="sm" disabled={busy}
          onClick={() => { if (error) { setSelected(undefined); setRetry(n => n + 1); setOffset(0) } else setOffset(n => n + 100) }}>
          {t(error ? 'resume.retry' : 'resume.more')}
        </Button>}
      </div>
    </Modal>
  )
}
