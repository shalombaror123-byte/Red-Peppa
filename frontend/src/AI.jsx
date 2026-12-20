import Icon from './Icon'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, mediaUrl } from './api'
import { fmtTime } from './time'

const SUGGESTIONS = [
  'Explain photosynthesis simply 🌱',
  'Quiz me on multiplication ✏️',
  'Help me write an email ✉️',
  'Tell me a fun fact 🤯',
]

/**
 * Red Peppa AI — a personal assistant chat per user, powered by a
 * backend-proxied chat completions API with saved history.
 */
export default function AI({ me }) {
  const [messages, setMessages] = useState(null)
  const [text, setText] = useState('')
  const [imgMode, setImgMode] = useState(false)
  const [thinking, setThinking] = useState(false)
  const [error, setError] = useState(null)
  const bottomRef = useRef(null)

  const load = useCallback(async () => {
    try {
      const d = await api.getAIHistory(me.id)
      setMessages(d.messages)
    } catch (err) {
      setError(err.message)
      setMessages([])
    }
  }, [me.id])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, thinking])

  const send = async (e) => {
    e?.preventDefault()
    const t = text.trim()
    if (!t || thinking) return
    setText('')
    setError(null)
    setMessages((ms) => [
      ...(ms || []),
      {
        role: 'user',
        content: imgMode ? `🎨 ${t}` : t,
        ts: Date.now() / 1000,
      },
    ])
    setThinking(true)
    try {
      if (imgMode) {
        const d = await api.aiImage(me.id, t)
        setMessages((ms) => [
          ...(ms || []),
          {
            role: 'assistant',
            content: '',
            image: d.image,
            ts: Date.now() / 1000,
          },
        ])
      } else {
        const d = await api.aiChat(me.id, t)
        setMessages((ms) => [
          ...(ms || []),
          { role: 'assistant', content: d.reply, ts: Date.now() / 1000 },
        ])
      }
    } catch (err) {
      setError(err.message)
      setMessages((ms) => (ms || []).slice(0, -1))
      setText(t)
    } finally {
      setThinking(false)
    }
  }

  const newChat = async () => {
    if (!window.confirm('Start a new chat? The AI will forget this conversation.')) return
    try {
      await api.clearAI(me.id)
      setMessages([])
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className="ai-chat">
      <div className="ai-head">
        <span className="avatar ai-avatar"><Icon name="ai" size={22} /></span>
        <span className="ai-head-text">
          <strong>Red Peppa AI</strong>
          <small className="muted">
            {thinking ? 'thinking…' : 'always here to help'}
          </small>
        </span>
        <button className="link" onClick={newChat}>
          New chat
        </button>
      </div>

      <div className="messages ai-messages">
        {messages && messages.length === 0 && !thinking && (
          <div className="ai-empty">
            <img src="/pepper.png" alt="" className="no-chat-logo" />
            <h3>Hey {me.name.split(' ')[0]}! I’m Red Peppa AI</h3>
            <p className="muted">
              Ask me anything — homework help, explanations, ideas…
            </p>
            <div className="ai-suggests">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  className="ai-suggest"
                  onClick={() => {
                    setText(s)
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {(messages || []).map((m, i) => (
          <div
            key={i}
            className={m.role === 'user' ? 'msg-row mine' : 'msg-row'}
          >
            {m.role !== 'user' && <span className="avatar ai-avatar sm"><Icon name="ai" size={18} /></span>}
            <div className={m.role === 'user' ? 'bubble mine' : 'bubble'}>
              {m.image && (
                <img
                  src={mediaUrl(m.image)}
                  alt="AI generated"
                  className="ai-img"
                />
              )}
              {m.content && (
                <div className="bubble-text ai-text">{m.content}</div>
              )}
              <div className="bubble-time">{fmtTime(m.ts)}</div>
            </div>
          </div>
        ))}
        {thinking && (
          <div className="msg-row">
            <span className="avatar ai-avatar sm"><Icon name="ai" size={18} /></span>
            <div className="bubble">
              <span className="tdots">
                <i />
                <i />
                <i />
              </span>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error && <div className="banner error">{error}</div>}
      <form className="composer" onSubmit={send}>
        <button
          type="button"
          className={imgMode ? 'icon-btn ai-img-btn on' : 'icon-btn ai-img-btn'}
          title={imgMode ? 'Image mode on — describe a picture' : 'Switch to image generation'}
          onClick={() => setImgMode((v) => !v)}
        >
          <Icon name="palette" />
        </button>
        <input
          placeholder={
            imgMode ? 'Describe a picture to draw…' : 'Ask Red Peppa AI…'
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoFocus={window.innerWidth >= 880}
        />
        <button className="primary" type="submit" disabled={thinking || !text.trim()}>
          {imgMode ? 'Draw' : 'Send'}
        </button>
      </form>
    </div>
  )
}
