import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { api, mediaUrl } from './api'
import Ava, { initial, toneOf } from './Ava'
import Icon from './Icon'
import { compressImage } from './image'
import { useVersionPoll } from './poll'
import { openChatId } from './state'
import { fmtChatTime, fmtDay, fmtLastSeen, fmtLastSeenShort, fmtTime } from './time'

const POLL_MS = 2000

const EMOJIS = [
  '😀', '😂', '🤣', '😊', '😍', '😘', '😜', '🤪', '😎', '🥳', '🤩', '😇',
  '🙃', '😉', '😋', '😛', '🤗', '🤔', '🤨', '😐', '😑', '🙄', '😏', '😴',
  '😪', '😌', '🤤', '😷', '🤒', '🤕', '🤢', '🤮', '🥵', '🥶', '😱', '😨',
  '😰', '😥', '😢', '😭', '😤', '😡', '🤬', '🤯', '😳', '🥺', '❤️', '🧡',
  '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '❣️', '💕', '💞', '💓', '💗',
  '💖', '💘', '👍', '👎', '👏', '🙌', '🙏', '💪', '🤝', '✌️', '🤞', '👋',
]

const REACT_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

const WAVE_BUCKETS = 36
const DEFAULT_WAVE = [
  0.3, 0.5, 0.7, 0.45, 0.8, 0.6, 0.9, 0.5, 0.35, 0.65, 0.85, 0.4,
  0.55, 0.75, 0.95, 0.5, 0.3, 0.6, 0.8, 0.45, 0.7, 0.9, 0.55, 0.35,
  0.6, 0.75, 0.5, 0.85, 0.4, 0.65, 0.8, 0.45, 0.6, 0.5, 0.35, 0.4,
]

// Turn a recorded blob into ~36 normalized amplitude bars.
async function blobToWave(blob) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)()
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer())
    const data = buf.getChannelData(0)
    const step = Math.max(1, Math.floor(data.length / WAVE_BUCKETS))
    const wave = []
    for (let i = 0; i < WAVE_BUCKETS; i++) {
      let peak = 0
      const end = Math.min((i + 1) * step, data.length)
      for (let j = i * step; j < end; j += 32) {
        const v = Math.abs(data[j])
        if (v > peak) peak = v
      }
      wave.push(peak)
    }
    ctx.close()
    const max = Math.max(...wave, 0.01)
    return wave.map((v) => Math.max(0.08, Math.round((v / max) * 100) / 100))
  } catch {
    return []
  }
}

function fmtSecs(s) {
  s = Math.max(0, Math.floor(s || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function VoiceMsg({ msg }) {
  const audioRef = useRef(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const [dur, setDur] = useState(0)
  const [speed, setSpeed] = useState(1)
  const wave = msg.wave?.length ? msg.wave : DEFAULT_WAVE

  useEffect(() => {
    const a = audioRef.current
    if (!a) return
    const onTime = () => setPos(a.currentTime)
    const onMeta = () => setDur(a.duration || 0)
    const onEnd = () => {
      setPlaying(false)
      setPos(0)
    }
    a.addEventListener('timeupdate', onTime)
    a.addEventListener('loadedmetadata', onMeta)
    a.addEventListener('ended', onEnd)
    return () => {
      a.removeEventListener('timeupdate', onTime)
      a.removeEventListener('loadedmetadata', onMeta)
      a.removeEventListener('ended', onEnd)
    }
  }, [])

  const toggle = () => {
    const a = audioRef.current
    if (!a) return
    if (playing) {
      a.pause()
    } else {
      a.play().catch(() => {})
    }
    setPlaying(!playing)
  }

  const playedBars = dur ? Math.floor((pos / dur) * wave.length) : 0

  const cycleSpeed = () => {
    const next = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1
    setSpeed(next)
    if (audioRef.current) audioRef.current.playbackRate = next
  }

  return (
    <div className="voice-msg">
      <audio ref={audioRef} src={mediaUrl(msg.media)} preload="metadata" />
      <button type="button" className="voice-play" onClick={toggle}>
        {playing ? '⏸' : '▶'}
      </button>
      <span className="voice-wave">
        {wave.map((h, i) => (
          <i
            key={i}
            className={i < playedBars ? 'wbar played' : 'wbar'}
            style={{ height: `${6 + h * 24}px` }}
          />
        ))}
      </span>
      <button
        type="button"
        className={speed === 1 ? 'voice-speed' : 'voice-speed on'}
        onClick={cycleSpeed}
        title="Playback speed"
      >
        {speed}×
      </button>
      <span className="voice-dur">{fmtSecs(playing ? pos : dur)}</span>
    </div>
  )
}

function PollMsg({ msg, meId, onVote }) {
  const poll = msg.poll
  if (!poll) return null
  const votes = poll.votes || {}
  const names = msg.poll_names || {}
  const total = Object.keys(votes).length
  const counts = poll.options.map(
    (_, i) => Object.values(votes).filter((v) => v === i).length
  )
  const mine = votes[meId]
  const votersFor = (i) =>
    Object.entries(votes)
      .filter(([, v]) => v === i)
      .map(([uid]) => names[uid] || '?')
  return (
    <div className="poll">
      <div className="poll-q">{poll.question}</div>
      {poll.options.map((o, i) => {
        const voters = votersFor(i)
        return (
          <div key={i} className="poll-opt-wrap">
            <button
              type="button"
              className={mine === i ? 'poll-opt mine' : 'poll-opt'}
              onClick={() => onVote(i)}
            >
              <span
                className="poll-fill"
                style={{
                  width: `${total ? Math.round((counts[i] / total) * 100) : 0}%`,
                }}
              />
              <span className="poll-label">
                {mine === i ? '✓ ' : ''}
                {o}
              </span>
              <span className="poll-count">{counts[i]}</span>
            </button>
            {voters.length > 0 && (
              <div className="poll-voters">{voters.join(', ')}</div>
            )}
          </div>
        )
      })}
      <div className="poll-meta">
        {total} vote{total === 1 ? '' : 's'}
      </div>
    </div>
  )
}

const GIFS = [
  'mindblown', 'facepalm', 'pulpfiction', 'surprised-pikachu', 'homerbush',
  'nod', 'hellno', 'nope', 'nopesimpsons', 'notsure', 'woohoo',
  'itshappening', 'entertained', 'kermit', 'kidthumbsup', 'gladiatorthumbsup',
  'excellentburns', 'whatever', 'magic', 'makeitrain', 'thinkaboutit',
  'themoreyouknow', 'ohsnap', 'doit', 'butwhy', 'babyconfused', 'grimacing',
  'disappointed-fan', 'evil-laughter', 'idowhatiwant', 'jokerclapping',
  'panda', 'patrick', 'raiseglass', 'yougotitdude', '9000',
  'holdontoyourbutts', 'bees', 'goodgood', 'stopgirl', 'itsatrap',
]

const STICKERS = [
  '🌶️', '🔥', '🎉', '🎂', '🎈', '🏆', '⚽', '🏀', '🎮', '🎸', '🍕', '🍔',
  '🍩', '☕', '💯', '👑', '🚀', '⭐', '🌈', '☀️', '🌙', '⚡', '🎁', '🏅',
  '🥇', '🎯', '🎲', '🎧', '📚', '✏️', '🤡', '👻', '💩', '🦄', '🐸', '🐶',
]



function ChatList({ me, onOpen, unread, openId, online = [] }) {
  const [chats, setChats] = useState(null)
  const [error, setError] = useState(null)
  const [menuFor, setMenuFor] = useState(null)
  const [showArchived, setShowArchived] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState(null)
  const searchTimer = useRef(null)
  const [starredOpen, setStarredOpen] = useState(false)
  const [starred, setStarred] = useState([])
  const [manualUnread, setManualUnread] = useState(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('rp-manual-unread') || '[]'))
    } catch {
      return new Set()
    }
  })

  const markUnread = (c) => {
    setMenuFor(null)
    setManualUnread((s) => {
      const n = new Set(s)
      if (n.has(c.id)) n.delete(c.id)
      else n.add(c.id)
      localStorage.setItem('rp-manual-unread', JSON.stringify([...n]))
      return n
    })
  }

  // Opening a chat clears its manual "mark as unread" flag.
  const openAndRead = (c) => {
    if (manualUnread.has(c.id)) {
      setManualUnread((s) => {
        const n = new Set(s)
        n.delete(c.id)
        localStorage.setItem('rp-manual-unread', JSON.stringify([...n]))
        return n
      })
    }
    onOpen(c)
  }

  const openStarred = async () => {
    setStarredOpen(true)
    try {
      const d = await api.getStarred(me.id)
      setStarred(d.messages || [])
    } catch {
      setStarred([])
    }
  }

  const refresh = useCallback(async () => {
    try {
      const d = await api.getChatList(me.id)
      setChats(d.chats)
      setError(null)
    } catch (err) {
      setError(err.message)
    }
  }, [me.id])

  useVersionPoll(refresh, POLL_MS * 2)

  useEffect(() => {
    if (!menuFor) return
    // Presses inside the menu must reach its buttons first.
    const close = (e) => {
      if (!e.target.closest('.chat-menu, .chat-menu-btn')) setMenuFor(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menuFor])

  const pref = async (chatId, key, on) => {
    setMenuFor(null)
    try {
      await api.setChatPref(me.id, chatId, key, on)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  // Debounced message search while the box has text.
  useEffect(() => {
    clearTimeout(searchTimer.current)
    if (!query.trim()) {
      setResults(null)
      return
    }
    searchTimer.current = setTimeout(async () => {
      try {
        const d = await api.searchMessages(me.id, query)
        setResults(d.results || [])
      } catch {
        setResults([])
      }
    }, 300)
    return () => clearTimeout(searchTimer.current)
  }, [query, me.id])

  const openResult = (r) => {
    setQuery('')
    setResults(null)
    onOpen({
      id: r.chat_id,
      name: r.chat_name,
      group: r.chat_id === 'group',
      saved: r.chat_id === me.id,
    })
  }

  const searchBox = (
    <div className="chat-tools">
      <label className="search-wrap">
        <Icon name="search" size={20} />
        <input
          className="chat-search"
          type="text"
          aria-label="Search messages"
          placeholder="Search messages"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <button
        className="icon-btn star-btn"
        aria-label="Starred messages"
        title="Starred messages"
        onClick={openStarred}
      >
        <Icon name="star" size={22} />
      </button>
    </div>
  )

  if (error) return <div className="banner error">{error}</div>
  if (!chats) {
    return (
      <div className="chat-list">
        {searchBox}
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="chat-item skeleton">
            <span className="avatar skel" />
            <span className="chat-item-body">
              <span className="skel-line w60" />
              <span className="skel-line w80" />
            </span>
          </div>
        ))}
      </div>
    )
  }

  const visible = chats.filter((c) => !c.archived)
  const archived = chats.filter((c) => c.archived)

  const renderChat = (c) => (
    <div
      key={c.id}
      className={
        `chat-row tone-${toneOf(c.name)}` +
        (c.group ? ' is-group' : '') +
        (menuFor === c.id ? ' menu-open' : '')
      }
    >
      <button
        className={
          'chat-item' +
          (unread?.has(c.id) || manualUnread.has(c.id) ? ' unread' : '') +
          (openId === c.id ? ' active' : '')
        }
        onClick={() => openAndRead(c)}
      >
        <Ava
          name={c.name}
          avatar={c.avatar}
          group={c.group}
          on={!c.group && !c.saved && online.includes(c.id)}
        />
        <span className="chat-item-body">
          <span className="chat-item-name">
            <span className="chat-name-text">{c.name}</span>
            {c.pinned && <span className="chat-flag" title="Pinned"><Icon name="pin" size={15} /></span>}
            {c.muted && <span className="chat-flag" title="Muted"><Icon name="mute" size={15} /></span>}
            {!c.group && !c.saved && !online.includes(c.id) && c.last_seen > 0 && (
              <small className="presence">{fmtLastSeenShort(c.last_seen)}</small>
            )}
          </span>
          <span className="chat-item-last">
            {c.last_mine && c.last_ts > 0 && (
              <span className={c.seen ? 'ticks seen' : 'ticks'}>✓✓ </span>
            )}
            {c.last_kind === 'image'
              ? `Photo${c.last_text ? `: ${c.last_text}` : ''}`
              : c.last_kind === 'audio'
                ? 'Voice message'
                : c.last_kind === 'file'
                  ? `${c.last_text || 'File'}`
                  : c.last_kind === 'poll'
                    ? 'Poll'
                    : c.last_kind === 'call'
                      ? c.last_text
                      : c.last_text || 'Say hi!'}
          </span>
        </span>
        <span className="chat-item-side">
          {c.last_ts > 0 && (
            <span className="chat-item-time">{fmtChatTime(c.last_ts)}</span>
          )}
          {(c.unread > 0 || unread?.has(c.id) || manualUnread.has(c.id)) && (
            <span className="unread-pill">{c.unread > 0 ? c.unread : ''}</span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="chat-menu-btn"
        aria-label="Chat options"
        onClick={(e) => {
          e.stopPropagation()
          setMenuFor(menuFor === c.id ? null : c.id)
        }}
      >
        <Icon name="more" size={20} />
      </button>
      {menuFor === c.id && <div className="menu-catch sheet-bg" />}
      {menuFor === c.id && (
        <div className="chat-menu" onClick={(e) => e.stopPropagation()}>
          {!c.group && (
            <button onClick={() => pref(c.id, 'pinned', !c.pinned)}>
              {c.pinned ? 'Unpin' : 'Pin to top'}
            </button>
          )}
          <button onClick={() => markUnread(c)}>
            {manualUnread.has(c.id) ? 'Mark as read' : 'Mark as unread'}
          </button>
          <button onClick={() => pref(c.id, 'muted', !c.muted)}>
            {c.muted ? 'Unmute' : 'Mute'}
          </button>
          {!c.group && (
            <button onClick={() => pref(c.id, 'archived', !c.archived)}>
              {c.archived ? 'Unarchive' : 'Archive'}
            </button>
          )}
        </div>
      )}
    </div>
  )

  const onlineNow = visible.filter((c) => !c.group && !c.saved && online.includes(c.id))

  return (
    <div className="chat-list">
      {searchBox}
      {results === null && onlineNow.length > 0 && (
        <div className="online-strip">
          <span className="strip-title">Online now</span>
          <div className="strip-row">
            {onlineNow.map((c) => (
              <button key={c.id} onClick={() => openAndRead(c)}>
                <Ava name={c.name} avatar={c.avatar} />
                <span>{c.name.split(' ')[0]}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {results !== null ? (
        <>
          {results.map((r) => (
            <button
              key={r.id}
              className="chat-item"
              onClick={() => openResult(r)}
            >
              <span className="chat-item-body">
                <span className="chat-item-name">
                  {r.chat_name}
                  <small className="presence"> · {r.sender_name}</small>
                </span>
                <span className="chat-item-last">{r.text}</span>
              </span>
              <span className="chat-item-time">{fmtChatTime(r.ts)}</span>
            </button>
          ))}
          {results.length === 0 && (
            <p className="muted" style={{ padding: '8px 14px' }}>
              No messages match "{query}"
            </p>
          )}
        </>
      ) : (
        <>
      {archived.length > 0 && (
        <button
          className="chat-item archived-row"
          onClick={() => setShowArchived((s) => !s)}
        >
          <span className="ava-wrap"><span className="avatar plain"><Icon name="box" size={22} /></span></span>
          <span className="chat-item-body">
            <span className="chat-item-name">
              Archived{' '}
              <small className="presence">
                ({archived.length}) {showArchived ? '▲' : '▼'}
              </small>
            </span>
          </span>
        </button>
      )}
      {showArchived && archived.map(renderChat)}
      <div className="chat-rows">{visible.map(renderChat)}</div>
        </>
      )}
      {starredOpen && (
        <div className="msg-overlay" onClick={() => setStarredOpen(false)}>
          <div className="seen-card starred-card" onClick={(e) => e.stopPropagation()}>
            <h3>Starred messages</h3>
            {starred.length === 0 && (
              <p className="muted">Nothing starred yet. Tap ⋮ on a message, then Star.</p>
            )}
            {starred.map((s) => (
              <button
                key={s.id}
                className="chat-item starred-row"
                onClick={() => {
                  setStarredOpen(false)
                  onOpen({
                    id: s.chat_id,
                    name: s.chat_label,
                    group: s.chat_id === 'group',
                    saved: s.chat_id === me.id,
                  })
                }}
              >
                <span className="chat-item-body">
                  <span className="chat-item-name">
                    {s.sender_name}
                    <small className="presence"> · {s.chat_label}</small>
                  </span>
                  <span className="chat-item-last">
                    {s.kind === 'image'
                      ? '📷 Photo'
                      : s.kind === 'audio'
                        ? '🎤 Voice message'
                        : s.kind === 'file'
                          ? `📄 ${s.file_name || 'File'}`
                          : s.kind === 'poll'
                            ? '📊 Poll'
                            : s.text}
                  </span>
                </span>
                <span className="chat-item-time">{fmtChatTime(s.ts)}</span>
              </button>
            ))}
            <button className="link" onClick={() => setStarredOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// Fetch a media blob and save it with its original filename.
const downloadMedia = async (m) => {
  const res = await fetch(mediaUrl(m.media))
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = m.file_name || 'file'
  a.click()
  URL.revokeObjectURL(url)
}

// Deterministic avatar color from a name — colorful initials fallback.
function ChatWindow({ me, chat, onBack, onCall, online = [] }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState(
    () => localStorage.getItem(`rp-draft-${chat.id}`) || ''
  )
  const textRef = useRef(text)
  textRef.current = text
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [pickerTab, setPickerTab] = useState('emoji')
  const [msgMenu, setMsgMenu] = useState(null)
  const [editing, setEditing] = useState(null)
  const [replyTo, setReplyTo] = useState(null)
  const [seenInfo, setSeenInfo] = useState(null)
  const [pinned, setPinned] = useState(null)
  const [forward, setForward] = useState(null)
  const [fwdTargets, setFwdTargets] = useState(null)
  const [pollOpen, setPollOpen] = useState(false)
  const [pollQ, setPollQ] = useState('')
  const [pollOpts, setPollOpts] = useState(['', ''])
  const [aiOpen, setAiOpen] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [gifQuery, setGifQuery] = useState('')
  const [gifResults, setGifResults] = useState(null)
  const [gifFail, setGifFail] = useState(false)
  const [recentGifs, setRecentGifs] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('rp-recent-gifs') || '[]')
    } catch {
      return []
    }
  })
  const gifSearchTimer = useRef(null)

  // Auto-saved drafts — keep half-typed messages when switching chats.
  useEffect(() => {
    setText(localStorage.getItem(`rp-draft-${chat.id}`) || '')
    return () => {
      const v = textRef.current.trim()
      if (v) localStorage.setItem(`rp-draft-${chat.id}`, textRef.current)
      else localStorage.removeItem(`rp-draft-${chat.id}`)
    }
  }, [chat.id])
  const [typing, setTyping] = useState([])
  const [peerSeen, setPeerSeen] = useState(chat.last_seen || 0)
  const [callMenu, setCallMenu] = useState(false)
  const typingSent = useRef(0)
  const bottomRef = useRef(null)
  const fileRef = useRef(null)
  const pickerRef = useRef(null)
  const [recording, setRecording] = useState(false)
  const [recSecs, setRecSecs] = useState(0)
  const [recBars, setRecBars] = useState([])
  const recRef = useRef(null)
  const recChunks = useRef([])
  const recTimer = useRef(null)
  const recBarsRef = useRef([])
  const audioCtxRef = useRef(null)
  const rafRef = useRef(null)

  useEffect(() => {
    if (!pickerOpen) return
    const close = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) {
        setPickerOpen(false)
      }
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [pickerOpen])

  const refresh = useCallback(async () => {
    try {
      const d = chat.group
        ? await api.getGroupMessages(me.id)
        : await api.getDmMessages(chat.id, me.id)
      setMessages(d.messages)
      setTyping(d.typing || [])
      setPinned(d.pinned || null)
      if (!chat.group) setPeerSeen(d.peer_last_seen || 0)
      setError(null)
    } catch (err) {
      setError(err.message)
    }
  }, [chat, me.id])

  useVersionPoll(refresh, POLL_MS)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length])

  const send = async (e) => {
    e.preventDefault()
    const trimmed = text.trim()
    if (!trimmed) return
    setText('')
    localStorage.removeItem(`rp-draft-${chat.id}`)
    try {
      if (editing) {
        await api.editMessage(editing.id, { text: trimmed })
        setEditing(null)
      } else {
        await api.sendMessage({
          sender: me.id,
          to: chat.id,
          text: trimmed,
          reply_to: replyTo,
        })
        setReplyTo(null)
      }
      await refresh()
    } catch (err) {
      setError(err.message)
      setText(trimmed)
    }
  }

  const sendImage = async (media) => {
    setBusy(true)
    try {
      await api.sendMessage({
        sender: me.id,
        to: chat.id,
        text: text.trim(),
        kind: 'image',
        media,
      })
      setText('')
      await refresh()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const vote = async (msgId, option) => {
    try {
      await api.votePoll(msgId, me.id, option)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const isStarred = (m) => (m.starred_by || []).includes(me.id)

  const star = async (m) => {
    setMsgMenu(null)
    try {
      await api.starMessage(m.id, me.id, !isStarred(m))
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const pin = async (m) => {
    setMsgMenu(null)
    try {
      await api.pinMessage(m.id, me.id, pinned?.id !== m.id)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const openForward = (m) => {
    setMsgMenu(null)
    setForward(m)
    setFwdTargets(null)
    api
      .getChatList(me.id)
      .then((d) => setFwdTargets(d.chats || []))
      .catch(() => setFwdTargets([]))
  }

  const doForward = async (m, target) => {
    const payload = {
      sender: me.id,
      to: target.id,
      text: m.text || '',
      kind: m.kind || 'text',
      media: m.media || '',
      file_name: m.file_name || '',
      fwd: true,
    }
    if (payload.kind === 'poll') {
      payload.kind = 'text'
      payload.text = `📊 ${m.poll?.question || 'Poll'}`
    }
    setForward(null)
    try {
      await api.sendMessage(payload)
      if (target.id === chat.id) await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const copyText = (m) => {
    setMsgMenu(null)
    navigator.clipboard?.writeText(m.text).catch(() => {})
  }

  const sendPoll = async () => {
    const options = pollOpts.map((o) => o.trim()).filter(Boolean)
    if (!pollQ.trim() || options.length < 2) return
    setPollOpen(false)
    try {
      await api.sendMessage({
        sender: me.id,
        to: chat.id,
        text: '',
        kind: 'poll',
        poll: { question: pollQ.trim(), options },
      })
      setPollQ('')
      setPollOpts(['', ''])
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const pickFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      if (file.type.startsWith('image/')) {
        const dataUrl = await compressImage(file)
        const { id } = await api.uploadMedia(dataUrl, file.name)
        await api.sendMessage({
          sender: me.id,
          to: chat.id,
          text: text.trim(),
          kind: 'image',
          media: `media:${id}`,
        })
      } else {
        if (file.size > 2_800_000)
          throw new Error('File too big — max ~3 MB')
        const dataUrl = await new Promise((res, rej) => {
          const r = new FileReader()
          r.onload = () => res(r.result)
          r.onerror = rej
          r.readAsDataURL(file)
        })
        const { id } = await api.uploadMedia(dataUrl, file.name)
        await api.sendMessage({
          sender: me.id,
          to: chat.id,
          text: text.trim(),
          kind: 'file',
          media: `media:${id}`,
          file_name: file.name,
        })
      }
      setText('')
      await refresh()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
      })
      const rec = new MediaRecorder(stream)
      recChunks.current = []
      rec.ondataavailable = (e) => {
        if (e.data.size) recChunks.current.push(e.data)
      }
      recRef.current = rec
      rec.start()
      setRecSecs(0)
      recTimer.current = setInterval(() => setRecSecs((s) => s + 1), 1000)
      // Live mic visualizer — bars move with your voice while recording.
      const actx = new (window.AudioContext || window.webkitAudioContext)()
      const analyser = actx.createAnalyser()
      analyser.fftSize = 256
      actx.createMediaStreamSource(stream).connect(analyser)
      audioCtxRef.current = actx
      recBarsRef.current = new Array(WAVE_BUCKETS).fill(0.08)
      const buf = new Uint8Array(analyser.frequencyBinCount)
      const tick = () => {
        analyser.getByteTimeDomainData(buf)
        let peak = 0
        for (let i = 0; i < buf.length; i += 4) {
          const v = Math.abs(buf[i] - 128) / 128
          if (v > peak) peak = v
        }
        const bars = recBarsRef.current
        bars.push(Math.min(1, peak * 2.2))
        if (bars.length > WAVE_BUCKETS) bars.shift()
        setRecBars([...bars])
        rafRef.current = requestAnimationFrame(tick)
      }
      rafRef.current = requestAnimationFrame(tick)
      setRecording(true)
    } catch {
      setError('Microphone access denied — allow mic to send voice messages')
    }
  }

  const stopRecording = (sendIt) => {
    const rec = recRef.current
    if (!rec) return
    clearInterval(recTimer.current)
    cancelAnimationFrame(rafRef.current)
    audioCtxRef.current?.close().catch(() => {})
    audioCtxRef.current = null
    setRecBars([])
    rec.onstop = async () => {
      rec.stream.getTracks().forEach((t) => t.stop())
      recRef.current = null
      setRecording(false)
      const blob = new Blob(recChunks.current, {
        type: rec.mimeType || 'audio/webm',
      })
      recChunks.current = []
      if (!sendIt || blob.size < 500) return
      setBusy(true)
      try {
        const [dataUrl, wave] = await Promise.all([
          new Promise((res, rej) => {
            const fr = new FileReader()
            fr.onload = () => res(fr.result)
            fr.onerror = rej
            fr.readAsDataURL(blob)
          }),
          blobToWave(blob),
        ])
        const { id } = await api.uploadMedia(dataUrl)
        await api.sendMessage({
          sender: me.id,
          to: chat.id,
          text: '',
          kind: 'audio',
          media: `media:${id}`,
          wave,
        })
        await refresh()
      } catch (err) {
        setError(err.message)
      } finally {
        setBusy(false)
      }
    }
    rec.stop()
  }

  const sendLink = () => {
    const url = window.prompt('Paste an image or GIF link')
    const trimmed = url?.trim()
    if (trimmed && /^https?:\/\//.test(trimmed)) sendImage(trimmed)
  }

  // Debounced GIF search / trending load while the GIF tab is open.
  useEffect(() => {
    if (!pickerOpen || pickerTab !== 'gif') return
    clearTimeout(gifSearchTimer.current)
    gifSearchTimer.current = setTimeout(async () => {
      try {
        const d = await api.gifSearch(gifQuery)
        setGifResults(d.gifs || [])
        setGifFail(false)
      } catch {
        setGifFail(true)
      }
    }, 350)
    return () => clearTimeout(gifSearchTimer.current)
  }, [pickerOpen, pickerTab, gifQuery])

  const sendGifUrl = async (url) => {
    setPickerOpen(false)
    const rec = [url, ...recentGifs.filter((u) => u !== url)].slice(0, 12)
    setRecentGifs(rec)
    localStorage.setItem('rp-recent-gifs', JSON.stringify(rec))
    try {
      await api.sendMessage({
        sender: me.id,
        to: chat.id,
        text: '',
        kind: 'image',
        media: url,
      })
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const aiWrite = async () => {
    const p = aiPrompt.trim()
    if (!p || aiBusy) return
    setAiBusy(true)
    try {
      const d = await api.aiDraft(me.id, p)
      setText(d.text)
      setAiOpen(false)
      setAiPrompt('')
    } catch (err) {
      setError(err.message)
    } finally {
      setAiBusy(false)
    }
  }

  const sendGif = async (name) => {
    setPickerOpen(false)
    try {
      await api.sendMessage({
        sender: me.id,
        to: chat.id,
        text: '',
        kind: 'image',
        media: `/gifs/${name}.gif`,
      })
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const deleteMsg = async (id) => {
    if (!window.confirm('Delete this message for everyone?')) return
    try {
      await api.deleteMessage(id)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const react = async (m, emoji) => {
    setMsgMenu(null)
    try {
      await api.reactMessage(m.id, { user: me.id, emoji })
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const reportMsg = async (m) => {
    const name = m.sender_name || chat.name
    if (!window.confirm(`Report this message from ${name} to the admin?`))
      return
    try {
      await api.reportMessage({ reporter: me.id, message_id: m.id })
      window.alert('Reported — the admin will review it.')
    } catch (err) {
      setError(err.message)
    }
  }

  const insertEmoji = (e) => setText((t) => t + e)

  const sendSticker = async (emoji) => {
    setPickerOpen(false)
    setBusy(true)
    try {
      await api.sendMessage({
        sender: me.id,
        to: chat.id,
        text: emoji,
        kind: 'sticker',
      })
      await refresh()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`chat-window tone-${toneOf(chat.name)}${chat.group ? ' is-group' : ''}`}>
      <div className="chat-header">
        <button className="icon-btn back-btn" onClick={onBack} aria-label="Back">
          <Icon name="back" size={26} />
        </button>
        <Ava name={chat.name} avatar={chat.avatar} group={chat.group} />
        <span className="chat-peer">
          <strong>{chat.name}</strong>
          {chat.group && online.length > 0 && (
            <small className="presence online">{online.length} online</small>
          )}
          {!chat.group && !chat.saved && (
            <small
              className={
                online.includes(chat.id) ? 'presence online' : 'presence'
              }
            >
              {online.includes(chat.id) ? 'online' : fmtLastSeen(peerSeen)}
            </small>
          )}
        </span>
        {!chat.group && !chat.saved && onCall && (
          <span className="call-menu-wrap">
            <button
              className="icon-btn call-btn"
              onClick={() => setCallMenu((o) => !o)}
              aria-label="Call"
            >
              <Icon name="call" />
            </button>
            {callMenu && (
              <span className="msg-menu call-menu">
                <button
                  className="menu-item"
                  onClick={() => {
                    setCallMenu(false)
                    onCall({ id: chat.id, name: chat.name, video: false })
                  }}
                >
                  <Icon name="call" size={20} /> Voice call
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setCallMenu(false)
                    onCall({ id: chat.id, name: chat.name, video: true })
                  }}
                >
                  <Icon name="video" size={20} /> Video call
                </button>
              </span>
            )}
          </span>
        )}
      </div>

      {pinned && (
        <div
          className="pin-banner"
          onClick={() =>
            document
              .getElementById(`msg-${pinned.id}`)
              ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        >
          <span className="pin-ico"><Icon name="pin" size={20} /></span>
          <span className="pin-text">
            <strong>{pinned.sender_name}</strong>{' '}
            {pinned.kind === 'image'
              ? '📷 Photo'
              : pinned.kind === 'audio'
                ? '🎤 Voice message'
                : pinned.kind === 'file'
                  ? `📄 ${pinned.file_name || 'File'}`
                  : pinned.kind === 'poll'
                    ? `📊 ${pinned.text}`
                    : pinned.text}
          </span>
          <button
            className="icon-btn pin-unpin"
            aria-label="Unpin"
            onClick={(e) => {
              e.stopPropagation()
              api.pinMessage(pinned.id, me.id, false).then(refresh).catch(() => {})
            }}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      )}
      <div className="messages">
        {msgMenu && (
          <div className="msg-overlay" onClick={() => setMsgMenu(null)} />
        )}
        {seenInfo && (
          <div className="msg-overlay" onClick={() => setSeenInfo(null)}>
            <div className="seen-card" onClick={(e) => e.stopPropagation()}>
              <h3>Seen by</h3>
              {(seenInfo.seen_details || []).length === 0 ? (
                <p className="muted">Nobody has seen it yet</p>
              ) : (
                (seenInfo.seen_details || []).map((d, i) => (
                  <div key={i} className="seen-row">
                    <span className="avatar small">
                      {d.name[0]?.toUpperCase()}
                    </span>
                    <strong>{d.name}</strong>
                    <span className="ticks seen">✓✓</span>
                    <span className="muted small">{fmtTime(d.ts)}</span>
                  </div>
                ))
              )}
              <button className="link" onClick={() => setSeenInfo(null)}>
                Close
              </button>
            </div>
          </div>
        )}
        {forward && (
          <div className="call-overlay" onClick={() => setForward(null)}>
            <div className="call-card fwd-card" onClick={(e) => e.stopPropagation()}>
              <h3>Forward to</h3>
              <div className="fwd-list">
                {!fwdTargets && <p className="muted">Loading…</p>}
                {(fwdTargets || [])
                  .filter((c) => !c.saved && !c.archived)
                  .map((c) => (
                    <button
                      key={c.id}
                      className="chat-item fwd-row"
                      onClick={() => doForward(forward, c)}
                    >
                      <Ava name={c.name} avatar={c.avatar} group={c.group} small />
                      <span className="chat-item-body">
                        <span className="chat-item-name">{c.name}</span>
                      </span>
                    </button>
                  ))}
                {fwdTargets && fwdTargets.length === 0 && (
                  <p className="muted">No chats to forward to</p>
                )}
              </div>
              <button className="link" onClick={() => setForward(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <Fragment key={m.id}>
          {(i === 0 || fmtDay(m.ts) !== fmtDay(messages[i - 1].ts)) && (
            <div className="day-line">{fmtDay(m.ts)}</div>
          )}
          <div
            id={`msg-${m.id}`}
            className={`bubble ${m.sender === me.id ? 'mine' : 'theirs'}${msgMenu === m.id ? ' menu-open' : ''}${m.kind === 'sticker' ? ' sticker' : ''} tone-${toneOf(m.sender_name || chat.name)}`}
          >
            {chat.group && m.sender !== me.id && (
              <span className="bubble-ava" aria-hidden="true">
                {initial(m.sender_name)}
              </span>
            )}
            <span className="msg-menu-wrap">
              <button
                className="msg-menu-btn"
                onClick={() => {
                  setMsgMenu(msgMenu === m.id ? null : m.id)
                }}
                aria-label="Message options"
              >
                <Icon name="more" size={18} />
              </button>
              {msgMenu === m.id && (
                <span className="msg-menu">
                  <span className="react-row">
                    {REACT_EMOJIS.map((e) => (
                      <button
                        key={e}
                        className={
                          (m.reactions || []).some(
                            (r) => r.user === me.id && r.emoji === e
                          )
                            ? 'react-btn mine'
                            : 'react-btn'
                        }
                        onClick={() => react(m, e)}
                      >
                        {e}
                      </button>
                    ))}
                  </span>
                      <button
                        className="menu-item"
                        onClick={() => {
                          setReplyTo({
                            name:
                              m.sender === me.id
                                ? me.name
                                : m.sender_name || chat.name,
                            text:
                              m.kind === 'image'
                                ? '📷 Photo'
                                : (m.text || '').slice(0, 80),
                          })
                          setEditing(null)
                          setMsgMenu(null)
                        }}
                      >
                        Reply
                      </button>
                      <button className="menu-item" onClick={() => star(m)}>
                        {isStarred(m) ? 'Unstar' : 'Star'}
                      </button>
                      <button className="menu-item" onClick={() => openForward(m)}>
                        Forward
                      </button>
                      <button className="menu-item" onClick={() => pin(m)}>
                        {pinned?.id === m.id ? 'Unpin' : 'Pin to top'}
                      </button>
                      {(m.kind || 'text') === 'text' && (
                        <button
                          className="menu-item"
                          onClick={() => copyText(m)}
                        >
                          Copy
                        </button>
                      )}
                      {m.sender !== me.id && (
                        <button
                          className="menu-item"
                          onClick={() => {
                            setMsgMenu(null)
                            reportMsg(m)
                          }}
                        >
                        Report
                        </button>
                      )}
                      {m.sender === me.id &&
                        (m.kind || 'text') === 'text' && (
                          <button
                            className="menu-item"
                            onClick={() => {
                              setEditing(m)
                              setText(m.text)
                              setReplyTo(null)
                              setMsgMenu(null)
                            }}
                          >
                            Edit
                          </button>
                        )}
                      {(m.sender === me.id || me.admin) && (
                        <button
                          className="menu-item"
                          onClick={() => {
                            setSeenInfo(m)
                            setMsgMenu(null)
                          }}
                        >
                          Seen by {(m.seen_details || []).length
                            ? `(${m.seen_details.length})`
                            : ''}
                        </button>
                      )}
                      {(m.sender === me.id || me.admin) && (
                        <button
                          className="menu-item danger"
                          onClick={() => {
                            setMsgMenu(null)
                            deleteMsg(m.id)
                          }}
                        >
                          Delete
                        </button>
                      )}
                </span>
              )}
            </span>
            {chat.group && m.sender !== me.id && (
              <div className="bubble-sender">{m.sender_name}</div>
            )}
            {m.fwd && <div className="fwd-tag">Forwarded</div>}
            {m.reply_to && (
              <div className="reply-quote">
                <strong>{m.reply_to.name}</strong>
                <div>{m.reply_to.text}</div>
              </div>
            )}
            {m.kind === 'image' && m.media && (
              <img className="bubble-img" src={mediaUrl(m.media)} alt="photo" />
            )}
            {m.kind === 'audio' && m.media && <VoiceMsg msg={m} />}
            {m.kind === 'file' && m.media && (
              <button
                type="button"
                className="file-bubble"
                onClick={() => downloadMedia(m)}
              >
                <span className="file-ico"><Icon name="clip" size={20} /></span>
                <span className="file-name">{m.file_name || 'File'}</span>
                
              </button>
            )}
            {m.kind === 'poll' && (
              <PollMsg msg={m} meId={me.id} onVote={(i) => vote(m.id, i)} />
            )}
            {m.kind === 'call' && (
              <div className={m.text.includes('Missed') ? 'call-msg missed' : 'call-msg'}>
                {m.text}
              </div>
            )}
            {m.kind === 'sticker' ? (
              <div className="bubble-sticker">{m.text}</div>
            ) : (
              m.kind !== 'call' &&
              m.text && <div className="bubble-text">{m.text}</div>
            )}
            {(m.reactions || []).length > 0 && (
              <div className="reactions">
                {Object.entries(
                  m.reactions.reduce((acc, r) => {
                    acc[r.emoji] = acc[r.emoji] || { count: 0, mine: false }
                    acc[r.emoji].count++
                    if (r.user === me.id) acc[r.emoji].mine = true
                    return acc
                  }, {})
                ).map(([emoji, info]) => (
                  <button
                    key={emoji}
                    className={info.mine ? 'reaction-chip mine' : 'reaction-chip'}
                    onClick={() => react(m, emoji)}
                  >
                    {emoji}
                    {info.count > 1 && ` ${info.count}`}
                  </button>
                ))}
              </div>
            )}
            <div className="bubble-time">
              {m.edited && <span className="edited-tag">edited</span>}
              {isStarred(m) && <span className="star-tag" title="Starred"><Icon name="star" size={13} /></span>}
              {fmtTime(m.ts)}
              {m.sender === me.id && (
                <span className={m.seen ? 'ticks seen' : 'ticks'}>✓✓</span>
              )}
            </div>
          </div>
          </Fragment>
        ))}
        {messages.length === 0 && (
          <p className="muted center">No messages yet — say hi!</p>
        )}
        <div ref={bottomRef} />
      </div>

      {error && <div className="banner error">{error}</div>}

      {pollOpen && (
        <div className="call-overlay" onClick={() => setPollOpen(false)}>
          <div className="call-card poll-card" onClick={(e) => e.stopPropagation()}>
            <h3 className="poll-title">New poll</h3>
            <input
              className="poll-input"
              placeholder="Ask a question…"
              value={pollQ}
              onChange={(e) => setPollQ(e.target.value)}
              autoFocus
            />
            {pollOpts.map((o, i) => (
              <input
                key={i}
                className="poll-input"
                placeholder={`Option ${i + 1}`}
                value={o}
                onChange={(e) =>
                  setPollOpts(
                    pollOpts.map((x, j) => (j === i ? e.target.value : x))
                  )
                }
              />
            ))}
            {pollOpts.length < 8 && (
              <button
                type="button"
                className="link"
                onClick={() => setPollOpts([...pollOpts, ''])}
              >
                + Add option
              </button>
            )}
            <div className="poll-actions">
              <button className="link" onClick={() => setPollOpen(false)}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={
                  !pollQ.trim() ||
                  pollOpts.filter((o) => o.trim()).length < 2
                }
                onClick={sendPoll}
              >
                Send poll
              </button>
            </div>
          </div>
        </div>
      )}
      {typing.length > 0 && (
        <div className="typing-line">
          <span className="tdots">
            <i />
            <i />
            <i />
          </span>
          {typing.join(', ')} {typing.length === 1 ? 'is' : 'are'} typing…
        </div>
      )}

      <div className="composer-area" ref={pickerRef}>
        {editing && (
          <div className="editing-bar">
            <span>Editing message</span>
            <button
              className="link"
              onClick={() => {
                setEditing(null)
                setText('')
              }}
            >
              ✕
            </button>
          </div>
        )}
        {replyTo && (
          <div className="editing-bar">
            <span>
              Replying to <strong>{replyTo.name}</strong>: {replyTo.text}
            </span>
            <button className="link" onClick={() => setReplyTo(null)}>
              ✕
            </button>
          </div>
        )}
        {aiOpen && (
          <div className="ai-write-bar">
            <span className="ai-write-title">What should the message say?</span>
            <div className="ai-write-row">
              <input
                placeholder="e.g. wish Noa happy birthday, apologize for being late…"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && aiWrite()}
                autoFocus
              />
              <button
                className="primary"
                onClick={aiWrite}
                disabled={aiBusy || !aiPrompt.trim()}
              >
                {aiBusy ? 'Writing…' : 'Write it'}
              </button>
              <button className="link" onClick={() => setAiOpen(false)}>
                ✕
              </button>
            </div>
          </div>
        )}
        {pickerOpen && (
          <div className="emoji-panel">
            <div className="emoji-tabs">
              <button
                type="button"
                className={pickerTab === 'emoji' ? 'emoji-tab active' : 'emoji-tab'}
                onClick={() => setPickerTab('emoji')}
              >
                Emoji
              </button>
              <button
                type="button"
                className={pickerTab === 'sticker' ? 'emoji-tab active' : 'emoji-tab'}
                onClick={() => setPickerTab('sticker')}
              >
                Stickers
              </button>
              <button
                type="button"
                className={pickerTab === 'gif' ? 'emoji-tab active' : 'emoji-tab'}
                onClick={() => setPickerTab('gif')}
              >
                GIFs
              </button>
            </div>
            {pickerTab === 'gif' ? (
              <div className="gif-panel">
                <div className="gif-searchrow">
                  <input
                    className="gif-search"
                    type="text"
                    placeholder="Search GIFs…"
                    value={gifQuery}
                    onChange={(e) => setGifQuery(e.target.value)}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="gif-linkbtn"
                    title="Paste a GIF link"
                    onClick={() => {
                      setPickerOpen(false)
                      sendLink()
                    }}
                  >
                    🔗
                  </button>
                </div>
                {gifFail && (
                  <p className="gif-note">
                    Search busy — showing the classics
                  </p>
                )}
                <div className="gif-scroll">
                  {!gifQuery && recentGifs.length > 0 && (
                    <>
                      <p className="gif-note">Your GIFs</p>
                      <div className="emoji-grid gif-grid">
                        {recentGifs.map((u) => (
                          <button
                            key={u}
                            type="button"
                            className="gif-cell"
                            onClick={() => sendGifUrl(u)}
                          >
                            <img src={u} alt="" loading="lazy" />
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  {gifFail ? (
                    <div className="emoji-grid gif-grid">
                      {GIFS.map((g) => (
                        <button
                          key={g}
                          type="button"
                          className="gif-cell"
                          onClick={() => sendGif(g)}
                        >
                          <img src={`/gifs/${g}.gif`} alt={g} loading="lazy" />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="emoji-grid gif-grid">
                      {(gifResults || []).map((g) => (
                        <button
                          key={g.full}
                          type="button"
                          className="gif-cell"
                          onClick={() => sendGifUrl(g.full)}
                        >
                          <img src={g.preview} alt="" loading="lazy" />
                        </button>
                      ))}
                      {gifResults && gifResults.length === 0 && (
                        <p className="gif-note">No GIFs found</p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="emoji-grid">
                {(pickerTab === 'emoji' ? EMOJIS : STICKERS).map((e) => (
                  <button
                    key={e}
                    type="button"
                    className="emoji-btn"
                    onClick={() =>
                      pickerTab === 'emoji' ? insertEmoji(e) : sendSticker(e)
                    }
                  >
                    {e}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {recording ? (
          <div className="composer rec-bar">
            <span className="rec-dot" />
            <span className="rec-time">
              {Math.floor(recSecs / 60)}:{String(recSecs % 60).padStart(2, '0')}
            </span>
            <span className="voice-wave rec-wave">
              {recBars.map((h, i) => (
                <i
                  key={i}
                  className="wbar live"
                  style={{ height: `${6 + h * 24}px` }}
                />
              ))}
            </span>
            <button
              type="button"
              className="link"
              onClick={() => stopRecording(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => stopRecording(true)}
            >
              Send
            </button>
          </div>
        ) : (
        <form className="composer" onSubmit={send}>
          {attachOpen && (
            <>
              <div className="menu-catch" onClick={() => setAttachOpen(false)} />
              <div className="attach-menu">
                <button type="button" onClick={() => { setAttachOpen(false); fileRef.current?.click() }}>
                  <span className="tone-0"><Icon name="photo" /></span>Photo or file
                </button>
                {chat.group && (
                  <button type="button" onClick={() => { setAttachOpen(false); setPollOpen(true) }}>
                    <span className="tone-1"><Icon name="poll" /></span>Poll
                  </button>
                )}
                <button type="button" onClick={() => { setAttachOpen(false); setPickerTab('gif'); setPickerOpen(true) }}>
                  <span className="tone-2"><Icon name="gif" /></span>GIF
                </button>
                <button type="button" onClick={() => { setAttachOpen(false); setPickerTab('emoji'); setPickerOpen(true) }}>
                  <span className="tone-3"><Icon name="smile" /></span>Emoji and stickers
                </button>
                <button type="button" onClick={() => { setAttachOpen(false); setAiOpen(true) }}>
                  <span className="tone-4"><Icon name="ai" /></span>Write it with AI
                </button>
              </div>
            </>
          )}
          <button
            type="button"
            className={attachOpen ? 'icon-btn plus-btn open' : 'icon-btn plus-btn'}
            onClick={() => setAttachOpen((o) => !o)}
            aria-label="Add a photo, file, poll or GIF"
            aria-expanded={attachOpen}
            disabled={busy}
          >
            <Icon name="plus" />
          </button>
        <input
          placeholder={chat.group ? 'Message the class' : 'Message'}
          aria-label="Message"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            const now = Date.now()
            if (now - typingSent.current > 3000) {
              typingSent.current = now
              api
                .sendTyping({ user: me.id, to: chat.id })
                .catch(() => {})
            }
          }}
          autoFocus={window.innerWidth >= 880} // on phones it would pop the keyboard up
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/*,audio/*,video/mp4,.pdf,.zip,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
          hidden
          onChange={pickFile}
        />
          {text.trim() ? (
            <button className="icon-btn send-btn" type="submit" disabled={busy} aria-label="Send">
              <Icon name="send" />
            </button>
          ) : (
            <button
              type="button"
              className="icon-btn send-btn"
              onClick={() => { setPickerOpen(false); startRecording() }}
              aria-label="Record a voice message"
              disabled={busy}
            >
              <Icon name="mic" />
            </button>
          )}
        </form>
        )}
      </div>
    </div>
  )
}

export default function Chats({ me, onChatRead, unread, onCall, requestOpen, onRequestHandled, online = [], onInChat }) {
  const [openChat, setOpenChat] = useState(null)

  const open = (c) => {
    setOpenChat(c)
    onChatRead?.(c.id)
  }

  // Let App.jsx (toast taps) / Home.jsx (fav chips) open a chat directly.
  useEffect(() => {
    if (requestOpen && requestOpen.id !== openChat?.id) {
      open(requestOpen)
    }
    if (requestOpen) onRequestHandled?.()
  }, [requestOpen])

  // Phones hide the top and bottom bars while a chat is open.
  useEffect(() => {
    onInChat?.(!!openChat)
    return () => onInChat?.(false)
  }, [openChat, onInChat])

  // Expose which chat is open so the notifier can suppress its toasts.
  useEffect(() => {
    openChatId.current = openChat?.id || null
    return () => {
      openChatId.current = null
    }
  }, [openChat])

  return (
    <div className={openChat ? 'chat-split has-open' : 'chat-split'}>
      <div className="chat-side">
        <ChatList me={me} onOpen={open} unread={unread} openId={openChat?.id} online={online} />
      </div>
      <div className="chat-main">
        {openChat ? (
          <ChatWindow
            me={me}
            chat={openChat}
            onBack={() => setOpenChat(null)}
            onCall={onCall}
            online={online}
          />
        ) : (
          <div className="no-chat">
            <img src="/pepper.png" alt="" className="no-chat-logo" />
            <h2>Red Peppa</h2>
            <p className="muted">Pick a chat to start talking</p>
          </div>
        )}
      </div>
    </div>
  )
}
