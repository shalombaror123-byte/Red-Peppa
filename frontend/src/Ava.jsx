import { mediaUrl } from './api'

// Stable 0-5 number per name, so each classmate keeps one color everywhere.
export function toneOf(name) {
  let h = 0
  for (const ch of name || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h % 6
}

// First letter, or the whole emoji when a name starts with one.
export const initial = (name) => Array.from(name || '?')[0].toUpperCase()

/** A classmate's photo, or their first letter on their color. */
export default function Ava({ name, avatar, group = false, small = false, on = false }) {
  return (
    <span className={`ava-wrap tone-${toneOf(name)}`}>
      <span className={`avatar${group ? ' group' : ''}${small ? ' small' : ''}`}>
        {avatar ? (
          <img src={mediaUrl(avatar)} alt="" className="avatar-img" />
        ) : group ? (
          <img src="/pepper.png" alt="" className="avatar-img pepper" />
        ) : (
          initial(name)
        )}
      </span>
      {on && <i className="on-dot" title="Online" />}
    </span>
  )
}
