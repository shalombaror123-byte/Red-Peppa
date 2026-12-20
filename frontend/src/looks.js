// The looks people can pick in Settings. Colors live in looks.css.
export const LOOKS = [
  { id: 'fresh', name: 'Fresh', hint: 'White and clean' },
  { id: 'night', name: 'Night', hint: 'Dark and calm' },
  { id: 'tiles', name: 'Tiles', hint: 'Big tiles, your colors' },
]

export const COLORS = [
  { id: 'soft', name: 'Soft' },
  { id: 'ocean', name: 'Ocean' },
  { id: 'mint', name: 'Mint' },
  { id: 'grape', name: 'Grape' },
  { id: 'rose', name: 'Rose' },
  { id: 'midnight', name: 'Midnight' },
  { id: 'pepper', name: 'Pepper mix' },
]

const KEY = 'rp-look'
const BARS = { fresh: '#ffffff', night: '#15171a', tiles: '#ffffff', midnight: '#12151d' }

export function loadLook() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY))
    if (LOOKS.some((l) => l.id === s.look) && COLORS.some((c) => c.id === s.color)) return s
  } catch {
    // Nothing saved yet.
  }
  // Keep the light or dark choice people made before looks existed.
  const light = localStorage.getItem('class-app-theme') === 'light'
  return { look: light ? 'fresh' : 'night', color: 'soft' }
}

export function applyLook({ look, color }) {
  const dark = look === 'night' || (look === 'tiles' && color === 'midnight')
  const root = document.documentElement
  root.dataset.look = look
  root.dataset.color = color
  root.dataset.theme = dark ? 'dark' : 'light'
  localStorage.setItem(KEY, JSON.stringify({ look, color }))
  const bar = look === 'tiles' && color === 'midnight' ? BARS.midnight : BARS[look]
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = bar
  // The Android app colors the phone's own bars to match.
  if (window.RedPeppaNative?.setBars) window.RedPeppaNative.setBars(bar, !dark)
}
