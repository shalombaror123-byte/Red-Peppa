import { useEffect, useState } from 'react'
import { api, mediaUrl } from './api'
import { fmtTime } from './time'

const greet = () => {
  const h = new Date().getHours()
  if (h < 6) return 'Up late?'
  if (h < 12) return 'Good morning'
  if (h < 18) return 'Good afternoon'
  return 'Good evening'
}

const AVATAR_COLORS = [
  '#e53935', '#d81b60', '#8e24aa', '#5e35b1', '#3949ab',
  '#1e88e5', '#00897b', '#43a047', '#f4511e', '#6d4c41',
]
const avColor = (name) => {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}

/**
 * Lightweight dashboard: greeting, unread, favorites (pinned), upcoming
 * birthdays, recent calls, and quick links. Chats is always one tab away.
 */
export default function Home({ me, onOpenChat, onGo }) {
  const [data, setData] = useState(null)

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const [chats, bdays, calls, ann] = await Promise.all([
          api.getChatList(me.id),
          api.getBirthdays(),
          api.getCallLog(me.id),
          api.getAnnouncements(),
        ])
        if (alive)
          setData({
            chats: chats.chats,
            birthdays: bdays.birthdays,
            calls: calls.calls,
            announcements: ann.announcements,
          })
      } catch {
        // dashboard is best-effort; tabs still work
      }
    }
    load()
    const t = setInterval(load, 15000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [me.id])

  const unreadTotal = (data?.chats || []).reduce((n, c) => n + (c.unread || 0), 0)
  const onlineNow = (data?.chats || []).filter(
    (c) => !c.group && !c.saved && c.last_seen && Date.now() / 1000 - c.last_seen < 75
  ).length
  const pinned = (data?.chats || []).filter((c) => c.pinned)
  const recents = (data?.chats || [])
    .filter((c) => c.last_ts > 0 && !c.saved)
    .slice(0, 5)
  const upcoming = (data?.birthdays || []).slice(0, 3)
  const recentCalls = (data?.calls || []).slice(0, 3)
  const latestAnn = data?.announcements?.[0]

  return (
    <div className="home">
      <h2 className="home-greet">
        {greet()}, {me.name.split(' ')[0]}! 🌶️
      </h2>
      <div className="home-chips">
        <span className="home-chip">
          💬 {unreadTotal} unread
        </span>
        <span className="home-chip">🟢 {onlineNow} online</span>
      </div>

      {pinned.length > 0 && (
        <>
          <h3 className="home-h">📌 Favorites</h3>
          <div className="fav-row">
            {pinned.map((c) => (
              <button
                key={c.id}
                className="fav-chip"
                onClick={() => onOpenChat(c)}
              >
                <span
                  className="avatar"
                  style={
                    !c.group && !c.saved && !c.avatar
                      ? { background: avColor(c.name) }
                      : undefined
                  }
                >
                  {c.saved ? (
                    '⭐'
                  ) : c.avatar ? (
                    <img src={mediaUrl(c.avatar)} alt="" className="avatar-img" />
                  ) : c.group ? (
                    '👥'
                  ) : (
                    c.name[0]?.toUpperCase()
                  )}
                </span>
                <span className="fav-name">{c.name.split(' ')[0]}</span>
                {c.unread > 0 && (
                  <span className="unread-pill">{c.unread}</span>
                )}
              </button>
            ))}
          </div>
        </>
      )}

      <h3 className="home-h">💬 Recent chats</h3>
      <div className="home-list">
        {recents.map((c) => (
          <button key={c.id} className="home-row" onClick={() => onOpenChat(c)}>
            <span className="home-row-main">
              <strong>{c.name}</strong>
              <span className="muted">
                {c.last_kind === 'image'
                  ? '📷 Photo'
                  : c.last_kind === 'audio'
                    ? '🎤 Voice message'
                    : c.last_kind === 'file'
                      ? `📄 ${c.last_text || 'File'}`
                      : c.last_kind === 'poll'
                        ? '📊 Poll'
                        : c.last_text}
              </span>
            </span>
            <span className="home-row-side">
              {c.unread > 0 && <span className="unread-pill">{c.unread}</span>}
              <small className="muted">{fmtTime(c.last_ts)}</small>
            </span>
          </button>
        ))}
        {recents.length === 0 && (
          <p className="muted">No chats yet — say hi to someone! 👋</p>
        )}
      </div>

      {upcoming.length > 0 && (
        <>
          <h3 className="home-h">🎂 Coming up</h3>
          <div className="home-list">
            {upcoming.map((b) => (
              <div key={b.id} className="home-row">
                <span className="home-row-main">
                  <strong>{b.name}</strong>
                </span>
                <span className="muted">
                  {b.today ? 'today! 🎉' : `in ${b.days_until} days`}
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      {recentCalls.length > 0 && (
        <>
          <h3 className="home-h">📞 Recent calls</h3>
          <div className="home-list">
            {recentCalls.map((c) => {
              const other =
                c.caller === me.id ? c.callee_name : c.caller_name
              return (
                <div key={c.id} className="home-row">
                  <span className="home-row-main">
                    <strong className={c.answered ? '' : 'missed'}>
                      {other}
                    </strong>
                    <span className="muted">
                      {c.caller === me.id ? '↗ Outgoing' : '↙ Incoming'}
                      {c.video ? ' · 📹' : ''}
                    </span>
                  </span>
                  <small className="muted">{fmtTime(c.ts)}</small>
                </div>
              )
            })}
          </div>
        </>
      )}

      {latestAnn && (
        <>
          <h3 className="home-h">📢 Important</h3>
          <button className="home-ann" onClick={() => onGo('important')}>
            <strong>{latestAnn.author_name}</strong>
            <span>{latestAnn.text}</span>
          </button>
        </>
      )}

      <h3 className="home-h">⚡ Quick links</h3>
      <div className="quick-grid">
        <button className="quick-link" onClick={() => onGo('study')}>
          📚 Study Help
        </button>
        <button className="quick-link" onClick={() => onGo('important')}>
          📢 Important
        </button>
        <button className="quick-link" onClick={() => onGo('directory')}>
          📇 Directory
        </button>
        <button className="quick-link" onClick={() => onGo('jokes')}>
          😂 Jokes
        </button>
      </div>
    </div>
  )
}
