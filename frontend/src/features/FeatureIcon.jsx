// Line icons for the verification hub, the feature pages and the dashboard (24 x 24, stroke = currentColor).

const PATHS = {
  fingerprint: (
    <>
      <path d="M12 11v3.5c0 2.2-.6 4.2-1.7 5.9" />
      <path d="M8.6 10.2a3.5 3.5 0 016.9.8v2.4c0 2.4-.5 4.6-1.4 6.5" />
      <path d="M5.4 8.4A7 7 0 0119 11v2c0 1.8-.2 3.5-.7 5.1" />
      <path d="M5 12.5v.5c0 1.6-.3 3.1-.9 4.4" />
      <path d="M7.7 4.6a8.9 8.9 0 019.6.3" />
    </>
  ),
  compare: (
    <>
      <rect x="3" y="4" width="7.5" height="10" rx="1.6" />
      <rect x="13.5" y="10" width="7.5" height="10" rx="1.6" />
      <path d="M14 4.5h4.5V8M18.2 4.8L14.5 8.5M10 19.5H5.5V16M5.8 19.2l3.7-3.7" />
    </>
  ),
  signature: (
    <>
      <path d="M4 20c2.5-.2 3.7-1.6 4.8-3.5 1-1.8 2-2.5 3.2-1.4 1 1 .3 2.3 1.7 2.6 1.1.2 2.1-.8 3.3-1.5" />
      <path d="M15.5 4.5l4 4L11 17l-4.5 1 1-4.5 8-9z" />
    </>
  ),
  provenance: (
    <>
      <circle cx="6" cy="5.5" r="2.2" />
      <circle cx="6" cy="18.5" r="2.2" />
      <circle cx="18" cy="12" r="2.2" />
      <path d="M6 7.7v8.6M8 6.6c4 .6 7 2.4 8.2 4M8 17.4c4-.6 7-2.4 8.2-4" />
    </>
  ),
  'ai-image': (
    <>
      <rect x="3" y="4.5" width="15" height="15" rx="2.4" />
      <path d="M3.5 16.5l4.2-4.2 3.3 3.3 2.2-2.2 4.3 4.3" />
      <circle cx="8" cy="9" r="1.4" />
      <path d="M19.5 2.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="6" width="13" height="12" rx="2.2" />
      <path d="M16 10.2l5-2.7v9l-5-2.7" />
      <path d="M7 9.5v5l4-2.5z" />
    </>
  ),
  voice: (
    <>
      <path d="M3 12h1.5M6.5 8.5v7M10 5v14M13.5 8v8M17 10v4M20.5 11.5v1" />
    </>
  ),
  photos: (
    <>
      <rect x="3" y="7" width="12" height="12" rx="2" />
      <path d="M9 5V4.8A1.8 1.8 0 0110.8 3H19a2 2 0 012 2v8.2a1.8 1.8 0 01-1.8 1.8H17" />
      <path d="M3.5 16.5l3.3-3.3 2.7 2.7 1.7-1.7 3.3 3.3" />
    </>
  ),
  payment: (
    <>
      <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
      <path d="M9 8h6M9 11.5h6M9 15h3.5" />
    </>
  ),
  risk: (
    <>
      <path d="M4 17a8 8 0 1116 0" />
      <path d="M12 17l4-5" />
      <circle cx="12" cy="17" r="1.3" />
      <path d="M6.3 12.2l1.2.7M12 9v1.4M17.7 12.2l-1.2.7" />
    </>
  ),
  email: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.2" />
      <path d="M3.8 6.5l8.2 6.2 8.2-6.2" />
    </>
  ),
  dashboard: (
    <>
      <rect x="3.5" y="3.5" width="7" height="8" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="5" rx="1.6" />
      <rect x="13.5" y="11.5" width="7" height="9" rx="1.6" />
      <rect x="3.5" y="14.5" width="7" height="6" rx="1.6" />
    </>
  ),
  hub: (
    <>
      <path d="M12 3l7 3v5c0 4.6-3 8-7 10-4-2-7-5.4-7-10V6l7-3z" />
      <path d="M9 12l2.2 2.2L15.5 10" />
    </>
  ),
  integrity: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V8a4 4 0 018 0v2.5" />
      <path d="M12 14.5v2.5" />
    </>
  ),
  ai: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="2.4" />
      <path d="M9.5 9.5h5v5h-5z" />
      <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
    </>
  ),
  analysis: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5L21 21" />
      <path d="M7.5 11.5l2 2 3.5-4" />
    </>
  ),
  arrowRight: <path d="M5 12h14M13 6l6 6-6 6" />,
  arrowLeft: <path d="M19 12H5M11 6l-6 6 6 6" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7 3v5c0 4.6-3 8-7 10-4-2-7-5.4-7-10V6l7-3z" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V8a4 4 0 018 0v2.5" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.6" />
      <path d="M4.8 20c0-3.7 3.2-6.2 7.2-6.2s7.2 2.5 7.2 6.2" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  alert: (
    <>
      <path d="M12 3.5l9.5 16.5h-19z" />
      <path d="M12 10v4.5M12 17.4v.1" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5M12 8v.1" />
    </>
  ),
  file: (
    <>
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 5v5h-5" />
      <path d="M19.3 10A7.5 7.5 0 106 17" />
    </>
  ),
  history: (
    <>
      <path d="M4 5v4.5h4.5" />
      <path d="M4.6 9A8 8 0 1112 20" />
      <path d="M12 8v4.5l3 1.8" />
    </>
  ),
  report: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M9 12h7M9 15.5h7M9 8.5h3" />
    </>
  ),
  sparkle: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  layers: (
    <>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
};

export function FeatureIcon({ name, size = 22, strokeWidth = 1.6, className }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name] || PATHS.file}
    </svg>
  );
}
