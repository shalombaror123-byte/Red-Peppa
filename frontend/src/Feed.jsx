import { useCallback, useRef, useState } from 'react'
import { api, mediaUrl } from './api'
import { useVersionPoll } from './poll'
import { compressImage } from './image'
import { fmtChatTime } from './time'
import Ava, { toneOf } from './Ava'
import Icon from './Icon'

/**
 * Social feed: text + photo posts with likes, comments, admin pins,
 * and share-to-chat. Refreshes on a light interval.
 */
export default function Feed({ me, users = [] }) {
  const [posts, setPosts] = useState(null)
  const [error, setError] = useState(null)
  const [text, setText] = useState('')
  const [media, setMedia] = useState('')
  const [mediaPreview, setMediaPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [commentsFor, setCommentsFor] = useState(null)
  const [commentText, setCommentText] = useState('')
  const [shareFor, setShareFor] = useState(null)
  const fileRef = useRef(null)

  const userMap = Object.fromEntries((users || []).map((u) => [u.id, u]))

  const refresh = useCallback(async () => {
    try {
      const d = await api.getFeed()
      setPosts(d.posts)
      setError(null)
    } catch (err) {
      setError(err.message)
    }
  }, [])

  useVersionPoll(refresh, 10000)

  const pickPhoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      const dataUrl = await compressImage(file)
      const { id } = await api.uploadMedia(dataUrl, file.name)
      setMedia(`media:${id}`)
      setMediaPreview(dataUrl)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const post = async () => {
    if (!text.trim() && !media) return
    setBusy(true)
    try {
      await api.postFeed({ author: me.id, text: text.trim(), media })
      setText('')
      setMedia('')
      setMediaPreview('')
      await refresh()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const like = async (p) => {
    try {
      await api.likeFeed(p.id, me.id)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const comment = async (p) => {
    const t = commentText.trim()
    if (!t) return
    setCommentText('')
    try {
      await api.commentFeed(p.id, me.id, t)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const remove = async (p) => {
    if (!window.confirm('Delete this post?')) return
    try {
      await api.deleteFeed(p.id)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const pin = async (p) => {
    try {
      await api.pinFeed(p.id)
      await refresh()
    } catch (err) {
      setError(err.message)
    }
  }

  const share = async (p, chat) => {
    setShareFor(null)
    const snippet = p.text ? `"${p.text.slice(0, 120)}"` : 'a photo'
    try {
      if (p.media) {
        await api.sendMessage({
          sender: me.id,
          to: chat.id,
          text: `📰 From the feed (${p.author_name}): ${snippet}`,
          kind: 'image',
          media: p.media,
        })
      } else {
        await api.sendMessage({
          sender: me.id,
          to: chat.id,
          text: `📰 From the feed (${p.author_name}): ${snippet}`,
          kind: 'text',
        })
      }
      window.alert('Shared to ' + chat.name)
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className="feed">
      <div className="feed-composer">
        <textarea
          placeholder="What’s happening in class?"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
        />
        {mediaPreview && (
          <div className="feed-preview">
            <img src={mediaPreview} alt="" />
            <button className="link" onClick={() => { setMedia(''); setMediaPreview('') }}>
              ✕ remove
            </button>
          </div>
        )}
        <div className="feed-composer-row">
          <button className="link" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Icon name="photo" size={22} /> Photo
          </button>
          <button className="primary" onClick={post} disabled={busy || (!text.trim() && !media)}>
            Post
          </button>
        </div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={pickPhoto} />
      </div>

      {error && <div className="banner error">{error}</div>}

      <div className="feed-list">
        {(posts || []).map((p) => {
          const liked = (p.likes || []).includes(me.id)
          const open = commentsFor === p.id
          const author = userMap[p.author]
          return (
            <div key={p.id} className={`feed-post tone-${toneOf(p.author_name)}${p.pinned ? ' pinned' : ''}`}>
              <div className="feed-head">
                <Ava name={p.author_name} avatar={author?.avatar} />
                <span className="feed-who">
                  <strong>{p.author_name}</strong>
                  <small className="muted">{fmtChatTime(p.ts)}</small>
                </span>
                {p.pinned && <span className="chat-flag pinned-tag"><Icon name="pin" size={16} /> Pinned</span>}
                <span className="feed-menu">
                  {me.admin && (
                    <button className="link" onClick={() => pin(p)}>
                      {p.pinned ? 'Unpin' : 'Pin'}
                    </button>
                  )}
                  {(p.author === me.id || me.admin) && (
                    <button className="link danger" onClick={() => remove(p)} aria-label="Delete post">
                      <Icon name="trash" size={20} />
                    </button>
                  )}
                </span>
              </div>
              {p.text && <div className="feed-text">{p.text}</div>}
              {p.media && (
                <img className="feed-img" src={mediaUrl(p.media)} alt="" loading="lazy" />
              )}
              <div className="feed-actions">
                <button
                  className={liked ? 'feed-act liked' : 'feed-act'}
                  aria-label="Like"
                  onClick={() => like(p)}
                >
                  <Icon name="heart" size={22} /> {(p.likes || []).length || ''}
                </button>
                <button
                  className="feed-act"
                  aria-label="Comments"
                  onClick={() => setCommentsFor(open ? null : p.id)}
                >
                  <Icon name="chat" size={22} /> {(p.comments || []).length || ''}
                </button>
                <button className="feed-act" onClick={() => setShareFor(shareFor === p.id ? null : p.id)}>
                  <Icon name="share" size={22} /> Share
                </button>
              </div>
              {shareFor === p.id && (
                <div className="share-menu">
                  <button onClick={() => share(p, { id: 'group', name: 'Class Group' })}>
                    Class Group
                  </button>
                  {(users || [])
                    .filter((u) => u.id !== me.id)
                    .map((u) => (
                      <button key={u.id} onClick={() => share(p, u)}>
                        {u.name}
                      </button>
                    ))}
                </div>
              )}
              {open && (
                <div className="comments">
                  {(p.comments || []).map((c) => (
                    <div key={c.id} className="comment">
                      <Ava name={c.name} avatar={userMap[c.user]?.avatar} />
                      <span className="comment-body">
                        <strong>{c.name}</strong> {c.text}
                        <small className="muted"> · {fmtChatTime(c.ts)}</small>
                      </span>
                    </div>
                  ))}
                  <div className="comment-form">
                    <input
                      placeholder="Write a comment…"
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && comment(p)}
                    />
                    <button className="link" onClick={() => comment(p)}>
                      Send
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
        {posts && posts.length === 0 && (
          <div className="feed-empty">
            <img src="/pepper.png" alt="" className="no-chat-logo" />
            <p className="muted">Nothing here yet — be the first to post!</p>
          </div>
        )}
        {!posts && !error && (
          <>
            {[0, 1, 2].map((i) => (
              <div key={i} className="feed-post skeleton">
                <span className="skel-line w60" />
                <span className="skel-line w80" />
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
