// One set of line icons for the whole app (24px grid, follows text color).
const PATHS = {
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  feed: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 9h8M8 13h8M8 17h4" /></>,
  call: <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z" />,
  video: <><rect x="3" y="6" width="12" height="12" rx="3" /><path d="M15 11l6-3.5v9L15 13" /></>,
  ai: <path d="M12 4l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />,
  grid: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></>,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />,
  flag: <path d="M6 21V4h11l-2 4 2 4H6" />,
  adduser: <><circle cx="10" cy="8" r="4" /><path d="M3 20a7 7 0 0 1 14 0M19 8v6M16 11h6" /></>,
  people: <><circle cx="9" cy="8" r="3.5" /><path d="M3 20a6 6 0 0 1 12 0M16 5a3.5 3.5 0 0 1 0 6.5M17.5 14.5A6 6 0 0 1 21 20" /></>,
  news: <path d="M4 10v4h3l8 4V6l-8 4zM18.5 9a4 4 0 0 1 0 6M8 14l1 6h2" />,
  book: <path d="M12 6C10 4.5 7 4 4 4.5V19c3-.5 6 0 8 1.500M12 6c2-1.500 5-2 8-1.500V19c-3-.5-6 0-8 1.500M12 6v14.500" />,
  smile: <><circle cx="12" cy="12" r="8.500" /><path d="M8.500 14.500a4.500 4.500 0 0 0 7 0M9 9.500v.5M15 9.500v.5" /></>,
  cake: <path d="M4 20h16v-8H4zM4 16c2 1.500 3.500-1.500 5.500 0s3.500 1.500 5.500 0 3 0 5 0M12 12V8M12 5v.5" />,
  search: <><circle cx="11" cy="11" r="6.500" /><path d="M16 16l4.500 4.500" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.500 11a6.500 6.500 0 0 0 13 0M12 17.500V21" /></>,
  send: <path d="M4 12l16-8-6 16-3-7z" />,
  heart: <path d="M12 20S4 15 4 9.200A4.200 4.200 0 0 1 12 7a4.200 4.200 0 0 1 8 2.200C20 15 12 20 12 20z" />,
  share: <path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6" />,
  photo: <><rect x="3.500" y="5" width="17" height="14" rx="3" /><circle cx="9" cy="10" r="1.600" /><path d="M4 17l5-4 3 2.500 4-4 4.500 4.500" /></>,
  clip: <path d="M19 11l-7.500 7.500a4.500 4.500 0 0 1-6.400-6.400L13 4.200a3 3 0 0 1 4.300 4.300l-7.800 7.800a1.500 1.500 0 0 1-2.200-2.200L14 7.500" />,
  poll: <path d="M5 20V10M12 20V4M19 20v-7" />,
  gif: <><rect x="3" y="6" width="18" height="12" rx="3" /><path d="M10 10.500H8a1.500 1.500 0 0 0 0 3h2V12M13 10.500v3M16 13.500v-3h2M16 12h1.500" /></>,
  pin: <path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7" />,
  mute: <path d="M4 10v4h3l6 4V6l-6 4zM17 10l4 4M21 10l-4 4" />,
  trash: <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />,
  more: <path d="M12 5.500v.1M12 12v.1M12 18.500v.1" strokeWidth="3" />,
  palette: <><path d="M12 4a8 8 0 1 0 0 16c1.500 0 2-1 1.500-2-.7-1.500.2-2.500 1.500-2.500h2a3 3 0 0 0 3-3C20 7.500 16.500 4 12 4z" /><path d="M8 11v.1M11 8v.1M15 8.500v.1" strokeWidth="2.600" /></>,
  box: <path d="M4 8h16v12H4zM3 4h18v4H3zM10 12h4" />,
  star: <path d="M12 4l2.5 5.2 5.700.8-4.100 4 1 5.700L12 17l-5.100 2.700 1-5.700-4.100-4 5.700-.8z" />,
  phone: <><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 17.5h2" /></>,
  check: <path d="M5 12.500l4.500 4.500L19 7.500" />,
}

export default function Icon({ name, size = 24, width = 2 }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  )
}
