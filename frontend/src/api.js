const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:8002/api').replace(/\/+$/, '')

// Resolve a message's media field to a displayable URL: "media:<id>" is an
// uploaded image served by the backend; anything else is used as-is (a
// pasted image/GIF link).
export const mediaUrl = (m) =>
  m.startsWith('media:') ? `${API_BASE}/media/${m.slice(6)}` : m

// Convert a base64url VAPID public key to the Uint8Array PushManager wants.
export function urlB64ToUint8(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4)
  const b64 = (base64 + pad).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}

const UID_KEY = 'class-app-user-id'
const TOKEN_KEY = 'rp-token'

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-user-id': localStorage.getItem(UID_KEY) || '',
      'x-token': localStorage.getItem(TOKEN_KEY) || '',
      ...(options.headers || {}),
    },
  })
  if (res.status === 401 && localStorage.getItem(TOKEN_KEY)) {
    // Session token missing/stale — force re-login so it gets refreshed.
    localStorage.removeItem(UID_KEY)
    localStorage.removeItem(TOKEN_KEY)
    location.reload()
  }
  if (!res.ok) {
    let detail = `Request failed (${res.status})`
    try {
      const body = await res.json()
      if (body.detail) detail = body.detail
    } catch {
      // keep default message
    }
    throw new Error(detail)
  }
  if (res.status === 204) return null
  return res.json()
}

export const api = {
  // users / directory
  getUsers: () => request('/users'),
  pollCheck: () => request('/poll'),
  ping: () => request('/ping', { method: 'POST' }),
  login: (name, password) =>
    request('/login', { method: 'POST', body: JSON.stringify({ name, password }) }),
  addUser: (user) => request('/users', { method: 'POST', body: JSON.stringify(user) }),
  updateUser: (id, update) =>
    request(`/users/${id}`, { method: 'PUT', body: JSON.stringify(update) }),
  deleteUser: (id) => request(`/users/${id}`, { method: 'DELETE' }),

  // chats
  getChatList: (userId) => request(`/chats/${userId}`),
  getGroupMessages: (me) => request(`/messages/group?me=${me}`),
  getDmMessages: (otherId, me) => request(`/messages/dm/${otherId}?me=${me}`),
  sendMessage: (msg) => request('/messages', { method: 'POST', body: JSON.stringify(msg) }),
  deleteMessage: (id) => request(`/messages/${id}`, { method: 'DELETE' }),
  editMessage: (id, body) =>
    request(`/messages/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  reactMessage: (id, body) =>
    request(`/messages/${id}/react`, { method: 'POST', body: JSON.stringify(body) }),
  starMessage: (id, user, on) =>
    request(`/messages/${id}/star`, { method: 'POST', body: JSON.stringify({ user, on }) }),
  pinMessage: (id, user, on) =>
    request(`/messages/${id}/pin`, { method: 'POST', body: JSON.stringify({ user, on }) }),
  getStarred: (userId) => request(`/messages/starred/${userId}`),
  getIce: () => request('/calls/ice'),
  startCall: (body) =>
    request('/calls', { method: 'POST', body: JSON.stringify(body) }),
  incomingCall: (userId) => request(`/calls/incoming/${userId}`),
  getCall: (id) => request(`/calls/${id}`),
  answerCall: (id, body) =>
    request(`/calls/${id}/answer`, { method: 'POST', body: JSON.stringify(body) }),
  callCandidate: (id, body) =>
    request(`/calls/${id}/candidate`, { method: 'POST', body: JSON.stringify(body) }),
  endCall: (id) => request(`/calls/${id}/end`, { method: 'POST' }),
  getCallLog: (userId) => request(`/calls/log/${userId}`),
  getPending: () => request('/admin/pending'),
  getAdminSettings: () => request('/admin/settings'),
  setSignupCode: (code) =>
    request('/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ signup_code: code }),
    }),
  decidePending: (id, action) =>
    request(`/admin/pending/${id}`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  gifSearch: (q) => request(`/gifs/search?q=${encodeURIComponent(q)}`),
  votePoll: (id, user, option) =>
    request(`/messages/${id}/vote`, {
      method: 'POST',
      body: JSON.stringify({ user, option }),
    }),
  searchMessages: (me, q) =>
    request(`/messages/search?me=${me}&q=${encodeURIComponent(q)}`),
  setChatPref: (uid, chat, key, on) =>
    request(`/users/${uid}/chat-pref`, {
      method: 'POST',
      body: JSON.stringify({ chat, key, on }),
    }),
  getErrors: () => request('/admin/errors'),
  getFeed: () => request('/feed'),
  postFeed: (body) =>
    request('/feed', { method: 'POST', body: JSON.stringify(body) }),
  likeFeed: (id, user) =>
    request(`/feed/${id}/like`, {
      method: 'POST',
      body: JSON.stringify({ user }),
    }),
  commentFeed: (id, user, text) =>
    request(`/feed/${id}/comment`, {
      method: 'POST',
      body: JSON.stringify({ user, text }),
    }),
  deleteFeed: (id) => request(`/feed/${id}`, { method: 'DELETE' }),
  pinFeed: (id) => request(`/feed/${id}/pin`, { method: 'POST' }),
  getAIHistory: (me) => request(`/ai/history?me=${me}`),
  clearAI: (me) => request(`/ai/history?me=${me}`, { method: 'DELETE' }),
  aiChat: (user, text) =>
    request('/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ user, text }),
    }),
  aiImage: (user, prompt) =>
    request('/ai/image', {
      method: 'POST',
      body: JSON.stringify({ user, prompt }),
    }),
  aiDraft: (user, prompt) =>
    request('/ai/draft', {
      method: 'POST',
      body: JSON.stringify({ user, prompt }),
    }),
  offer2Call: (id, body) =>
    request(`/calls/${id}/offer2`, { method: 'POST', body: JSON.stringify(body) }),
  answer2Call: (id, body) =>
    request(`/calls/${id}/answer2`, { method: 'POST', body: JSON.stringify(body) }),
  handCall: (id, body) =>
    request(`/calls/${id}/hand`, { method: 'POST', body: JSON.stringify(body) }),
  chatCall: (id, body) =>
    request(`/calls/${id}/chat`, { method: 'POST', body: JSON.stringify(body) }),
  sendTyping: (body) =>
    request('/typing', { method: 'POST', body: JSON.stringify(body) }),
  reportMessage: (body) =>
    request('/reports', { method: 'POST', body: JSON.stringify(body) }),
  getReports: (userId) => request(`/reports?me=${userId}`),
  resolveReport: (id, body) =>
    request(`/reports/${id}/resolve`, { method: 'POST', body: JSON.stringify(body) }),
  unbanUser: (id, body) =>
    request(`/users/${id}/unban`, { method: 'POST', body: JSON.stringify(body) }),
  getWarnings: (userId) => request(`/warnings/${userId}`),
  ackWarning: (id) => request(`/warnings/${id}/seen`, { method: 'POST' }),
  pushKey: () => request('/push/key'),
  pushSubscribe: (sub) =>
    request('/push/subscribe', { method: 'POST', body: JSON.stringify(sub) }),
  uploadMedia: (data, name = '') =>
    request('/media', {
      method: 'POST',
      body: JSON.stringify({ data, name }),
    }),

  // boards
  getNews: () => request('/news'),
  postNews: (post) => request('/news', { method: 'POST', body: JSON.stringify(post) }),
  getAnnouncements: () => request('/announcements'),
  postAnnouncement: (post) =>
    request('/announcements', { method: 'POST', body: JSON.stringify(post) }),
  getStudy: () => request('/study'),
  postStudy: (post) => request('/study', { method: 'POST', body: JSON.stringify(post) }),
  getJokes: () => request('/jokes'),
  postJoke: (post) => request('/jokes', { method: 'POST', body: JSON.stringify(post) }),
  getBirthdays: () => request('/birthdays'),
}
