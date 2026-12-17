import { useEffect, useState } from 'react'

// Captures the browser's beforeinstallprompt so we can show our own button.
// Returns null when the app can't be installed (iOS needs manual steps) or
// is already installed.
export default function InstallApp({ className = 'btn ghost' }) {
  const [evt, setEvt] = useState(null)
  const [installed, setInstalled] = useState(false)

  useEffect(() => {
    const onPrompt = (e) => {
      e.preventDefault()
      setEvt(e)
    }
    const onInstalled = () => setInstalled(true)
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  if (installed || !evt) return null

  return (
    <button
      className={className}
      onClick={async () => {
        evt.prompt()
        await evt.userChoice
        setEvt(null)
      }}
    >
      📲 Install app
    </button>
  )
}
