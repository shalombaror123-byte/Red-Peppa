import Icon from './Icon'
import { COLORS, LOOKS } from './looks'

/** Pick how the app looks. Changes show right away. */
export default function Settings({ value, onChange, onClose }) {
  return (
    <div className="settings" role="dialog" aria-modal="true" aria-label="Look and colors">
      <div className="settings-card">
        <div className="settings-head">
          <h2>Look and colors</h2>
          <button className="icon-btn back-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="look-row">
          {LOOKS.map((l) => (
            <button
              key={l.id}
              className={value.look === l.id ? 'look-card on' : 'look-card'}
              aria-pressed={value.look === l.id}
              onClick={() => onChange({ ...value, look: l.id })}
            >
              <span className={`mini mini-${l.id}`} data-color={value.color} aria-hidden="true">
                <i className="mini-group" />
                <i className="mini-a" />
                <i className="mini-b" />
                <i className="mini-c" />
                <i className="mini-d" />
              </span>
              <strong>{l.name}</strong>
              <small>{l.hint}</small>
            </button>
          ))}
        </div>
        {value.look === 'tiles' && (
          <>
            <h3>Tile colors</h3>
            <div className="color-row">
              {COLORS.map((c) => (
                <button
                  key={c.id}
                  className={value.color === c.id ? 'color-pick on' : 'color-pick'}
                  aria-pressed={value.color === c.id}
                  onClick={() => onChange({ ...value, color: c.id })}
                >
                  <span className="dots" data-color={c.id} aria-hidden="true">
                    <i className="mini-group" />
                    <i className="mini-a" />
                    <i className="mini-b" />
                    <i className="mini-c" />
                  </span>
                  {c.name}
                </button>
              ))}
            </div>
          </>
        )}
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </div>
  )
}
