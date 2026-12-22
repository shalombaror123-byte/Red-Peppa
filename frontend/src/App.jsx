import { useCallback, useEffect, useRef, useState } from 'react'
import { api, mediaUrl, urlB64ToUint8 } from './api'
import { useVersionPoll } from './poll'
import AvatarPicker from './AvatarPicker'
import { AppBanner, GetAppDialog, inApp } from './GetApp'
import Login from './Login'
import Chats from './Chats'
import Directory from './Directory'
import { PostBoard } from './Boards'
import Jokes from './Jokes'
import Birthdays from './Birthdays'
import Reports from './Reports'
import Requests from './Requests'
import CallManager from './Call'
import CallLog from './CallLog'
import Feed from './Feed'
import AI from './AI'
import { openChatId } from './state'
import { playDing, resumeAudio } from './sound'
import Icon from './Icon'
import ClassHome from './ClassHome'
import Settings from './Settings'
import { LOOKS, applyLook, loadLook } from './looks'
import { toneOf } from './Ava'
import './App.css'
import './looks.css'

const STORAGE_KEY = 'class-app-user-id'



// Look switch on the login page; Settings has the full picker.
function LookTabs({ value, onChange }) {
  return (
    <div className="auth-tabs mode-tabs">
      {LOOKS.map((l) => (
        <button
          key={l.id}
          className={value.look === l.id ? 'auth-tab active' : 'auth-tab'}
          onClick={() => onChange({ ...value, look: l.id })}
        >
          {l.name}
        </button>
      ))}
    </div>
  )
}

// `sub` tabs sit behind "Class" on phones and get their own sidebar rows on desktop.
const TABS = [
  { id: 'chats', label: 'Chats', icon: 'chat' },
  { id: 'feed', label: 'Feed', icon: 'feed' },
  { id: 'calls', label: 'Calls', icon: 'call' },
  { id: 'ai', label: 'AI', icon: 'ai' },
  { id: 'class', label: 'Class', icon: 'grid' },
  { id: 'important', label: 'Important', icon: 'bell', sub: true, hint: 'Announcements' },
  { id: 'reports', label: 'Reports', icon: 'flag', sub: true, admin: true, hint: 'Reported messages' },
  { id: 'requests', label: 'Requests', icon: 'adduser', sub: true, admin: true, hint: 'People who want to join' },
  { id: 'directory', label: 'Directory', icon: 'people', sub: true, hint: 'Phones and emails' },
  { id: 'news', label: 'News', icon: 'news', sub: true, hint: 'What’s new in class' },
  { id: 'study', label: 'Study Help', icon: 'book', sub: true, hint: 'Homework and notes' },
  { id: 'jokes', label: 'Jokes', icon: 'smile', sub: true, hint: 'Joke of the day' },
  { id: 'birthdays', label: 'Birthdays', icon: 'cake', sub: true, hint: 'Who’s next' },
]

export default function App() {
  const [users, setUsers] = useState(null)
  const [me, setMe] = useState(null)
  const [tab, setTab] = useState('chats')
  const [openChatReq, setOpenChatReq] = useState(null)
  const [toasts, setToasts] = useState([])
  const [offline, setOffline] = useState(!navigator.onLine)
  const [annUnread, setAnnUnread] = useState(false)
  const [repUnread, setRepUnread] = useState(false)
  const [reqUnread, setReqUnread] = useState(false)
  const [callsUnread, setCallsUnread] = useState(false)
  const [feedUnread, setFeedUnread] = useState(false)
  const [callPeer, setCallPeer] = useState(null)
  const [online, setOnline] = useState([])
  const [warning, setWarning] = useState(null)
  const banDismissed = useRef(null)
  const [error, setError] = useState(null)
  const [look, setLook] = useState(loadLook)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [getApp, setGetApp] = useState(false)
  const [inChat, setInChat] = useState(false)
  const [chatsKey, setChatsKey] = useState(0)

  useEffect(() => applyLook(look), [look])

  const footer = (
    <footer className="app-footer">
      <LookTabs value={look} onChange={setLook} />
    </footer>
  )

  const loadUsers = useCallback(async () => {
    if (!localStorage.getItem('rp-token')) return null // /users needs a session
    try {
      const d = await api.getUsers()
      setUsers(d.users)
      setError(null)
      return d.users
    } catch (err) {
      setError(err.message)
      return null
    }
  }, [])

  useEffect(() => {
    loadUsers().then((list) => {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved && list?.some((u) => u.id === saved)) {
        setMe(list.find((u) => u.id === saved))
      }
    })
  }, [loadUsers])

  useVersionPoll(loadUsers, 15000)

  // Presence heartbeat — keeps "online" fresh without burning KV bandwidth.
  useEffect(() => {
    if (!me) return
    const beat = () => {
      if (!document.hidden) api.ping().catch(() => {})
    }
    beat()
    const t = setInterval(beat, 45000)
    const onVis = () => {
      if (!document.hidden) beat()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [me])

  const loginAtRef = useRef(0)

  const login = (user) => {
    loginAtRef.current = Date.now()
    localStorage.setItem(STORAGE_KEY, user.id)
    if (user.token) localStorage.setItem('rp-token', user.token)
    setUsers((list) =>
      list && !list.some((u) => u.id === user.id) ? [...list, user] : list
    )
    setMe(user)
    loadUsers()
  }

  const logout = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem('rp-token')
    setMe(null)
    setTab('chats')
  }, [])

  // Subscribe to Web Push so notifications arrive even when the app is
  // closed — the server pushes them and the service worker pops them up.
  useEffect(() => {
    if (!me) return
    let cancelled = false
    ;(async () => {
      try {
        if (
          !('serviceWorker' in navigator) ||
          !('PushManager' in window) ||
          !('Notification' in window)
        )
          return
        if (Notification.permission === 'default') {
          if ((await Notification.requestPermission()) !== 'granted') return
        } else if (Notification.permission !== 'granted') return
        const reg = await navigator.serviceWorker.ready
        const { key } = await api.pushKey()
        const sub =
          (await reg.pushManager.getSubscription()) ||
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlB64ToUint8(key),
          }))
        if (!cancelled) await api.pushSubscribe(sub.toJSON())
      } catch {
        // Push unsupported or blocked — in-app notifications still work.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [me?.id])

  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const [avatarPick, setAvatarPick] = useState(false)

  useEffect(() => {
    if (!menuOpen) return
    const close = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menuOpen])

  const deleteAccount = async () => {
    setMenuOpen(false)
    if (!window.confirm('Delete your account? This cannot be undone.')) return
    try {
      await api.deleteUser(me.id)
      logout()
    } catch (err) {
      window.alert(err.message)
    }
  }

  // If the account was deleted/reset on the backend, send back to login
  // instead of getting stuck on "User not found". Skip for 30s after
  // sign-in so a stale in-flight users fetch can't bounce a fresh login.
  useEffect(() => {
    if (!me || !users) return
    const fresh = users.find((u) => u.id === me.id)
    if (!fresh) {
      if (Date.now() - loginAtRef.current >= 30_000) logout()
      return
    }
    if (
      fresh.banned_until !== me.banned_until ||
      fresh.admin !== me.admin ||
      fresh.status !== me.status ||
      fresh.name !== me.name
    ) {
      setMe(fresh)
    }
  }, [me, users, logout])

  // Watch for new incoming messages and fire a browser notification when
  // the user isn't looking at the tab (same as WhatsApp Web).
  const lastMsgTs = useRef({})
  const unreadChats = useRef(new Set())
  const baseTitle = useRef(null)
  const baseIcon = useRef(null)

  // Google-Chat-style tab badge: red dot on the favicon + (n) in title.
  const setBadge = useCallback((count) => {
    baseTitle.current ??= document.title
    document.title =
      count > 0 ? `(${count}) ${baseTitle.current}` : baseTitle.current
    let link = document.querySelector("link[rel~='icon']")
    if (!link) {
      link = document.createElement('link')
      link.rel = 'icon'
      document.head.appendChild(link)
    }
    baseIcon.current ??= link.href
    if (count === 0) {
      link.href = baseIcon.current
      return
    }
    const img = new Image()
    img.onload = () => {
      if (unreadChats.current.size === 0) return
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, 64, 64)
      ctx.fillStyle = '#e53935'
      ctx.beginPath()
      ctx.arc(46, 18, 15, 0, Math.PI * 2)
      ctx.fill()
      link.href = canvas.toDataURL('image/png')
    }
    img.src = baseIcon.current
  }, [])

  // Clear a chat's unread badge once the user opens that conversation.
  const markChatRead = useCallback(
    (chatId) => {
      if (unreadChats.current.delete(chatId)) {
        setBadge(unreadChats.current.size)
      }
    },
    [setBadge]
  )

  useEffect(() => {
    if (!me) return
    lastMsgTs.current = {}
    unreadChats.current.clear()
    let alive = true
    const check = async () => {
      try {
        const [d, ann, reps, warns, clog, feed, pend] = await Promise.all([
          api.getChatList(me.id),
          api.getAnnouncements(),
          me.admin
            ? api.getReports(me.id)
            : Promise.resolve({ reports: [] }),
          api.getWarnings(me.id),
          api.getCallLog(me.id),
          api.getFeed(),
          me.admin ? api.getPending() : Promise.resolve({ pending: [] }),
        ])
        if (!alive) return
        const map = lastMsgTs.current
        const newestPost = (feed.posts || [])[0]
        if (newestPost && newestPost.author !== me.id) {
          const prev = map['__feed']
          map['__feed'] = newestPost.ts
          if (prev !== undefined && newestPost.ts > prev) {
            playDing()
            if (
              !(document.visibilityState === 'visible' && document.hasFocus())
            ) {
              unreadChats.current.add('feed')
              setBadge(unreadChats.current.size)
              if (
                'Notification' in window &&
                Notification.permission === 'granted'
              ) {
                new Notification('📰 New post', {
                  body: `${newestPost.author_name}: ${newestPost.text || '📷 Photo'}`,
                  icon: '/pepper.png',
                })
              }
            } else {
              setFeedUnread(true)
            }
          }
        }
        const newestRep = (reps.reports || []).find(
          (r) => r.status === 'pending'
        )
        if (newestRep) {
          const prev = map['__rep']
          map['__rep'] = newestRep.ts
          if (prev !== undefined && newestRep.ts > prev) {
            playDing()
            setRepUnread(true)
            if (
              !(document.visibilityState === 'visible' && document.hasFocus())
            ) {
              unreadChats.current.add('reports')
              setBadge(unreadChats.current.size)
            }
            if (
              'Notification' in window &&
              Notification.permission === 'granted'
            ) {
              new Notification('🚩 New report', {
                body: `${newestRep.reporter_name} reported ${newestRep.reported_name}`,
                icon: '/pepper.png',
              })
            }
          }
        }
        const newestPend = (pend.pending || [])[0]
        if (newestPend) {
          const prev = map['__pend']
          map['__pend'] = newestPend.ts
          if (prev !== undefined && newestPend.ts > prev) {
            playDing()
            setReqUnread(true)
            if (
              !(document.visibilityState === 'visible' && document.hasFocus())
            ) {
              unreadChats.current.add('requests')
              setBadge(unreadChats.current.size)
              if (
                'Notification' in window &&
                Notification.permission === 'granted'
              ) {
                new Notification('👋 Join request', {
                  body: `${newestPend.name} wants to join the class`,
                  icon: '/pepper.png',
                })
              }
            }
          }
        }
        const unseenWarn = (warns.warnings || [])[0]
        if (unseenWarn) setWarning(unseenWarn)
        const missedCalls = (clog.calls || []).filter(
          (c) => c.callee === me.id && !c.answered
        )
        if (missedCalls[0]) {
          const prev = map['__call']
          map['__call'] = missedCalls[0].ts
          if (prev !== undefined && missedCalls[0].ts > prev) {
            playDing()
            setCallsUnread(true)
            if (
              !(document.visibilityState === 'visible' && document.hasFocus())
            ) {
              unreadChats.current.add('calls')
              setBadge(unreadChats.current.size)
              if (
                'Notification' in window &&
                Notification.permission === 'granted'
              ) {
                new Notification('📞 Missed call', {
                  body: `${missedCalls[0].caller_name} tried to ${
                    missedCalls[0].video ? 'video ' : ''
                  }call you`,
                  icon: '/pepper.png',
                })
              }
            }
          }
        }
        const newest = ann.announcements[0]
        if (newest) {
          const prev = map['__ann']
          map['__ann'] = newest.ts
          if (prev !== undefined && newest.ts > prev && newest.author !== me.id) {
            playDing()
            if (
              !(document.visibilityState === 'visible' && document.hasFocus())
            ) {
              unreadChats.current.add('important')
              setBadge(unreadChats.current.size)
              setAnnUnread(true)
              if (
                'Notification' in window &&
                Notification.permission === 'granted'
              ) {
                new Notification('📢 Important announcement', {
                  body: `${newest.author_name}: ${newest.text}`,
                  icon: '/pepper.png',
                })
              }
            }
          }
        }
        for (const c of d.chats) {
          const prev = map[c.id]
          map[c.id] = c.last_ts
          if (prev === undefined || c.last_ts <= prev || c.last_mine) continue
          const focused =
            document.visibilityState === 'visible' && document.hasFocus()
          if (focused && openChatId.current !== c.id && !c.muted) {
            const toast = {
              id: `${c.id}-${c.last_ts}`,
              chat: c,
              text:
                c.last_kind === 'image'
                  ? '📷 Photo'
                  : c.last_kind === 'audio'
                    ? '🎤 Voice message'
                    : c.last_kind === 'file'
                      ? `📄 ${c.last_text || 'File'}`
                      : c.last_kind === 'poll'
                        ? '📊 Poll'
                        : c.last_text,
            }
            setToasts((ts) => [...ts.slice(-3), toast])
            setTimeout(
              () => setToasts((ts) => ts.filter((t) => t.id !== toast.id)),
              4500
            )
          }
          if (!c.muted) playDing()
          if (!focused) {
            unreadChats.current.add(c.id)
            setBadge(unreadChats.current.size)
            if (
              !c.muted &&
              'Notification' in window &&
              Notification.permission === 'granted'
            ) {
              new Notification(c.name, {
                body: c.last_kind === 'image' ? '📷 Photo' : c.last_text,
                icon: '/pepper.png',
              })
            }
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }
    let lastV = null
    const tick = async () => {
      try {
        const { v, on } = await api.pollCheck()
        setOnline(on || [])
        if (v === lastV) return
        lastV = v
      } catch {
        // version check failed — fall back to a full fetch
      }
      check()
    }
    tick()
    const t = setInterval(tick, 5000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [me])

  // Connection indicator — show a banner when the network drops.
  useEffect(() => {
    const off = () => setOffline(true)
    const on = () => setOffline(false)
    window.addEventListener('offline', off)
    window.addEventListener('online', on)
    return () => {
      window.removeEventListener('offline', off)
      window.removeEventListener('online', on)
    }
  }, [])

  // Open a chat from a toast tap or the Home dashboard.
  const openChatFrom = useCallback((chat) => {
    setTab('chats')
    setOpenChatReq(chat)
  }, [])

  // Browsers only allow audio after a user gesture — resume the shared
  // context on any tap so the first ding isn't silent.
  useEffect(() => {
    const unlock = () => {
      resumeAudio()
    }
    document.addEventListener('pointerdown', unlock)
    return () => document.removeEventListener('pointerdown', unlock)
  }, [])

  if (!me) {
    return (
      <Login
        users={users}
        error={error}
        onLogin={login}
        onRefresh={loadUsers}
        footer={footer}
      />
    )
  }

  const tabs = TABS.filter((t) => !t.admin || me.admin)
  const current = TABS.find((t) => t.id === tab)
  const dots = {
    feed: feedUnread,
    calls: callsUnread,
    important: annUnread,
    reports: repUnread,
    requests: reqUnread,
  }
  const classDot = tabs.some((t) => t.sub && dots[t.id])
  const clearDot = {
    feed: setFeedUnread,
    calls: setCallsUnread,
    important: setAnnUnread,
    reports: setRepUnread,
    requests: setReqUnread,
  }
  const openTab = (id) => {
    // Tapping Chats inside a chat goes back to the list.
    if (id === 'chats' && tab === 'chats') setChatsKey((k) => k + 1)
    setTab(id)
    if (clearDot[id]) {
      clearDot[id](false)
      markChatRead(id)
    }
  }

  return (
    <div className={inChat ? 'page shell in-chat' : 'page shell'}>
      {settingsOpen && (
        <Settings value={look} onChange={setLook} onClose={() => setSettingsOpen(false)} />
      )}
      {getApp && <GetAppDialog onClose={() => setGetApp(false)} />}
      {!inChat && <AppBanner onOpen={() => setGetApp(true)} />}
      <header>
        <div className="header-row">
          {current?.sub && (
            <button className="icon-btn back-btn sub-back" onClick={() => setTab('class')} aria-label="Back to Class">
              <Icon name="back" />
            </button>
          )}
          <h1 className={tab === 'chats' ? 'on-chats' : ''}>
            <span className="logo-wrap">
              <img src="/pepper.png" alt="" className="logo" />
            </span>
            <span className="brand-name">Red Peppa</span>
            <span className="page-title">
              {tab !== 'chats'
                ? current?.label
                : look.look === 'tiles'
                  ? `Hi ${me.name.split(' ')[0]}!`
                  : look.look === 'night'
                    ? 'Red Peppa'
                    : 'Chats'}
            </span>
          </h1>
          <div className="me-chip">
            {online.length > 0 && (
              <span className="online-count" title="Classmates online now">
                {online.length} online
              </span>
            )}
            <div className="me-menu" ref={menuRef}>
              <button
                className={`me-btn tone-${toneOf(me.name)}`}
                onClick={() => setMenuOpen((o) => !o)}
                aria-label="Account menu"
                aria-expanded={menuOpen}
              >
                <span className="avatar me-avatar">
                  {me.avatar ? (
                    <img src={mediaUrl(me.avatar)} alt="" className="avatar-img" />
                  ) : (
                    me.name[0]?.toUpperCase()
                  )}
                </span>
              </button>
              {menuOpen && (
                <div className="me-dropdown">
                  <strong className="me-name">{me.name}</strong>
                  <button onClick={() => { setMenuOpen(false); setSettingsOpen(true) }}>
                    <Icon name="palette" size={20} /> Look and colors
                  </button>
                  <button onClick={() => { setMenuOpen(false); setAvatarPick(true) }}>
                    <Icon name="photo" size={20} /> Change photo
                  </button>
                  {!inApp && (
                    <button onClick={() => { setMenuOpen(false); setGetApp(true) }}>
                      <Icon name="phone" size={20} /> Get the app
                    </button>
                  )}
                  <button onClick={() => { setMenuOpen(false); logout() }}>
                    Sign out
                  </button>
                  <button className="danger" onClick={deleteAccount}>
                    Delete my account
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>
      <nav className="main-nav" aria-label="Main">
        {tabs.map((t) => (
          <button
            key={t.id}
            className={
              'nav-btn' +
              (t.sub ? ' sub' : '') +
              (t.id === 'class' ? ' class-btn' : '') +
              (tab === t.id ? ' active' : '') +
              (t.id === 'class' && current?.sub ? ' active' : '')
            }
            aria-current={tab === t.id ? 'page' : undefined}
            onClick={() => openTab(t.id)}
          >
            <span className="nav-ico">
              <Icon name={t.icon} size={25} />
              {(t.id === 'class' ? classDot : dots[t.id]) && <i className="tab-dot" />}
            </span>
            <span className="nav-label">{t.label}</span>
          </button>
        ))}
      </nav>

      {offline && (
        <div className="offline-banner">No connection. Trying again…</div>
      )}
      <main className="tab-content" key={tab}>
        {tab === 'chats' && (
          <Chats
            key={chatsKey}
            me={me}
            onChatRead={markChatRead}
            unread={unreadChats.current}
            onCall={setCallPeer}
            requestOpen={openChatReq}
            onRequestHandled={() => setOpenChatReq(null)}
            online={online}
            onInChat={setInChat}
          />
        )}
        {tab === 'class' && (
          <ClassHome items={tabs.filter((t) => t.sub)} dots={dots} onOpen={openTab} />
        )}
        {tab === 'important' && (
          <PostBoard
            title="Important Announcements"
            placeholder="Post an important announcement…"
            fetchPosts={api.getAnnouncements}
            sendPost={(text) => api.postAnnouncement({ author: me.id, text })}
            itemsKey="announcements"
          />
        )}
        {tab === 'feed' && <Feed me={me} users={users} />}
        {tab === 'ai' && <AI me={me} />}
        {tab === 'calls' && <CallLog me={me} onCall={setCallPeer} />}
        {tab === 'reports' && me.admin && (
          <Reports me={me} users={users} onRefresh={loadUsers} />
        )}
        {tab === 'requests' && me.admin && <Requests />}
        {tab === 'directory' && (
          <Directory me={me} users={users} onRefresh={loadUsers} onMeUpdate={setMe} online={online} />
        )}
        {tab === 'news' && (
          <PostBoard
            title="Class News"
            placeholder="Share news with the class…"
            fetchPosts={api.getNews}
            sendPost={(text) => api.postNews({ author: me.id, text })}
            itemsKey="news"
          />
        )}
        {tab === 'study' && (
          <PostBoard
            title="Study & Homework Help"
            placeholder="Ask a question or share notes…"
            fetchPosts={api.getStudy}
            sendPost={(text, subject) => api.postStudy({ author: me.id, text, subject })}
            itemsKey="posts"
            withSubject
          />
        )}
        {tab === 'jokes' && <Jokes me={me} />}
        {tab === 'birthdays' && <Birthdays />}
      </main>
      {toasts.length > 0 && (
        <div className="toasts">
          {toasts.map((t) => (
            <button
              key={t.id}
              className="toast"
              onClick={() => {
                setToasts((ts) => ts.filter((x) => x.id !== t.id))
                openChatFrom(t.chat)
              }}
            >
              <strong>{t.chat.name}</strong>
              <span className="toast-body">{t.text}</span>
            </button>
          ))}
        </div>
      )}
      <CallManager
        me={me}
        outgoing={callPeer}
        onDone={() => setCallPeer(null)}
      />
      {avatarPick && (
        <AvatarPicker
          me={me}
          onPicked={(u) => {
            setAvatarPick(false)
            setMe(u)
          }}
          onDone={() => setAvatarPick(false)}
        />
      )}
      {me.banned_until !== undefined &&
        (me.banned_until === -1 ||
          me.banned_until > Date.now() / 1000) &&
        banDismissed.current !== me.banned_until && (
          <div className="call-overlay">
            <div className="call-card">
              <div className="call-icon">🔨</div>
              <div className="call-name">You've been banned</div>
              <div className="muted">
                {me.banned_until === -1
                  ? 'An admin banned you — you can read but not post until they lift it.'
                  : `You can post again at ${new Date(
                      me.banned_until * 1000
                    ).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}.`}
              </div>
              <div className="call-actions">
                <button
                  className="primary"
                  onClick={() => {
                    banDismissed.current = me.banned_until
                    setMe((m) => ({ ...m }))
                  }}
                >
                  OK
                </button>
              </div>
            </div>
          </div>
        )}
      {warning && (
        <div className="call-overlay">
          <div className="call-card">
            <div className="call-icon">⚠️</div>
            <div className="call-name">Warning from admin</div>
            <div className="muted">{warning.text}</div>
            <div className="call-actions">
              <button
                className="primary"
                onClick={() => {
                  api.ackWarning(warning.id).catch(() => {})
                  setWarning(null)
                }}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
