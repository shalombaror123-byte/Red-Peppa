import { useState } from 'react'
import Icon from './Icon'

// The Android app file lives in public/. Replace it there when a new APK is made.
const APK = '/red-peppa.apk'

const ua = navigator.userAgent
const isIphone = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isAndroid = /Android/.test(ua)
// Already using the app: the Android app, or the iPhone home-screen icon.
export const inApp = !!window.RedPeppaNative || navigator.standalone === true
const SEEN = 'rp-app-banner-closed'

function Steps() {
  if (isIphone) {
    return (
      <>
        <p>On iPhone, Red Peppa opens like an app from your home screen:</p>
        <ol>
          <li>Open this page in <strong>Safari</strong>.</li>
          <li>Tap <strong>Share</strong> (the square with an arrow).</li>
          <li>Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
          <li>Open Red Peppa from your home screen and allow notifications.</li>
        </ol>
      </>
    )
  }
  return (
    <>
      <a className="primary get-app-dl" href={APK} download="Red-Peppa.apk">
        Download for Android
      </a>
      <ol>
        <li>Open the downloaded file.</li>
        <li>If asked, allow installing apps from this source.</li>
        <li>Tap <strong>Install</strong>. A parent may need to approve it.</li>
      </ol>
      {!isAndroid && (
        <p className="muted">
          On a computer? Open this site on your phone to download it. iPhone: open it in
          Safari and tap Share, then Add to Home Screen.
        </p>
      )}
    </>
  )
}

/** Install instructions for this phone. */
export function GetAppDialog({ onClose }) {
  return (
    <div className="settings" role="dialog" aria-modal="true" aria-label="Get the app">
      <div className="settings-card get-app">
        <div className="settings-head">
          <h2>Get the Red Peppa app</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <Steps />
      </div>
    </div>
  )
}

/** "Try the mobile app" strip for phones using the website. */
export function AppBanner({ onOpen }) {
  const [closed, setClosed] = useState(() => localStorage.getItem(SEEN) === '1')
  if (inApp || closed || !(isAndroid || isIphone)) return null
  return (
    <div className="app-banner">
      <span className="logo-wrap"><img src="/pepper.png" alt="" /></span>
      <span className="app-banner-text">
        <strong>Try the mobile app</strong>
        <small>Faster, with notifications</small>
      </span>
      <button className="primary" onClick={onOpen}>Get it</button>
      <button
        className="icon-btn"
        aria-label="Hide"
        onClick={() => {
          localStorage.setItem(SEEN, '1')
          setClosed(true)
        }}
      >
        <Icon name="close" size={20} />
      </button>
    </div>
  )
}
