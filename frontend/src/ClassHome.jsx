import Icon from './Icon'

/** Phone menu for everything that doesn't fit in the bottom bar. */
export default function ClassHome({ items, dots, onOpen }) {
  return (
    <div className="class-home">
      {items.map((t, i) => (
        <button key={t.id} className={`class-card tone-${i % 6}`} onClick={() => onOpen(t.id)}>
          <span className="class-ico"><Icon name={t.icon} size={26} /></span>
          <span className="class-text">
            <strong>{t.label}</strong>
            <small>{t.hint}</small>
          </span>
          {dots[t.id] && <span className="tab-dot" />}
        </button>
      ))}
    </div>
  )
}
