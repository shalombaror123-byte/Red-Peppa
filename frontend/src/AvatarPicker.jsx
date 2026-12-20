import { useRef, useState } from 'react'
import { api } from './api'
import { compressImage } from './image'

// Preset avatars live in public/avatars/ — the backend accepts /avatars/*
// paths so choosing one is just a user update, no upload needed.
const PRESETS = [
  'fox', 'panda', 'frog', 'lion', 'unicorn', 'octopus', 'dino', 'penguin',
  'monkey', 'robot', 'alien', 'wolf', 'owl', 'koala', 'tiger', 'pepper',
]

export default function AvatarPicker({ me, onPicked, onDone }) {
  const fileRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)

  const save = async (avatar) => {
    setBusy(true)
    setErr(null)
    try {
      const updated = await api.updateUser(me.id, { avatar })
      onPicked(updated)
    } catch (e) {
      setErr(e.message)
      setBusy(false)
    }
  }

  const pickFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setErr(null)
    try {
      const dataUrl = await compressImage(file)
      const { id } = await api.uploadMedia(dataUrl, file.name)
      await save(`media:${id}`)
    } catch (e2) {
      setErr(e2.message)
      setBusy(false)
    }
  }

  return (
    <div className="msg-overlay" onClick={onDone}>
      <div className="seen-card avatar-pick" onClick={(e) => e.stopPropagation()}>
        <h3>Choose your picture</h3>
        <div className="avatar-grid">
          {PRESETS.map((p) => (
            <button
              key={p}
              className={
                'avatar-opt' + (me.avatar === `/avatars/${p}.png` ? ' picked' : '')
              }
              disabled={busy}
              onClick={() => save(`/avatars/${p}.png`)}
              title={p}
            >
              <img src={`/avatars/${p}.png`} alt={p} />
            </button>
          ))}
        </div>
        <button
          className="primary"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          {busy ? 'Saving…' : '📷 Upload your own'}
        </button>
        <button className="link" onClick={onDone}>
          cancel
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={pickFile}
        />
        {err && <div className="banner error">{err}</div>}
      </div>
    </div>
  )
}
