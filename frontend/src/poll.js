import { useEffect } from 'react'
import { api } from './api'

// Poll the tiny version key instead of refetching blindly: the backend bumps
// it on every save, so the heavy fetch only runs when data actually changed.
// This keeps KV bandwidth near zero while idle.
export function useVersionPoll(refresh, ms) {
  useEffect(() => {
    let lastV = null
    const tick = async () => {
      try {
        const { v } = await api.pollCheck()
        if (v === lastV) return
        lastV = v
      } catch {
        // version check failed — fall back to a full fetch
      }
      refresh()
    }
    tick()
    const t = setInterval(tick, ms)
    return () => clearInterval(t)
  }, [refresh, ms])
}
