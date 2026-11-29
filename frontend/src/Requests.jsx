import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import { fmtAgo } from './time'

/**
 * Admin-only tab: pending join requests. Each signup lands here until
 * the admin approves (account activates) or declines (deleted).
 */
export default function Requests() {
  const [pending, setPending] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(null)

  const load = useCallback(async () => {
    try {
      const d = await api.getPending()
      setPending(d.pending || [])
    } catch (err) {
      setError(err.message)
      setPending([])
    }
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [load])

  const decide = async (u, action) => {
    setBusy(u.id)
    setError(null)
    try {
      await api.decidePending(u.id, action)
      setPending((ps) => (ps || []).filter((x) => x.id !== u.id))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="board">
      <h2 className="board-title">Join Requests</h2>
      {error && <div className="banner error">{error}</div>}
      {pending === null ? (
        <p className="muted">Loading…</p>
      ) : pending.length === 0 ? (
        <div className="board-empty">
          <div className="board-empty-icon">✅</div>
          <p>No pending requests — everyone who's in is approved.</p>
        </div>
      ) : (
        pending.map((u) => (
          <div key={u.id} className="req-row">
            <span className="req-name">{u.name}</span>
            <small className="muted">
              asked {u.ts ? fmtAgo(u.ts) : 'recently'}
            </small>
            <span className="req-actions">
              <button
                className="primary"
                disabled={busy === u.id}
                onClick={() => decide(u, 'approve')}
              >
                ✓ Accept
              </button>
              <button
                className="link danger"
                disabled={busy === u.id}
                onClick={() => decide(u, 'decline')}
              >
                ✕ Decline
              </button>
            </span>
          </div>
        ))
      )}
    </div>
  )
}
