// Small inline SVG icon set shared by the Verify page and its components.

export function Icon({ name, size = 18 }) {
  const paths = {
    upload: (
      <>
        <path d="M12 16V4M7 9l5-5 5 5" />
        <path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" />
      </>
    ),
    file: (
      <>
        <path d="M7 3h7l5 5v13H7z" />
        <path d="M14 3v5h5" />
      </>
    ),
    copy: (
      <>
        <rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M5 15V6a2 2 0 012-2h9" />
      </>
    ),
    check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    reset: (
      <>
        <path d="M4 5v5h5" />
        <path d="M5.5 15a7 7 0 106-9" />
      </>
    ),
    shield: (
      <>
        <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" />
        <path d="M9 12l2.2 2.2L15.5 10" />
      </>
    ),
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" />
      </>
    ),
    moon: <path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />,
    monitor: (
      <>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </>
    ),
    fingerprint: (
      <>
        <path d="M6 10a6 6 0 0112 0c0 3 .3 5-1 8" />
        <path d="M9 20c1.3-2 1.5-4 1.5-7a1.5 1.5 0 013 0c0 3 .3 5.2-.8 7.5" />
        <path d="M3.5 13c.3-1 .5-2 .5-3" />
        <path d="M20.5 13c-.2 1.5-.5 2.8-1 4" />
      </>
    ),
    alert: (
      <>
        <path d="M12 3.5l9.2 16H2.8L12 3.5z" />
        <path d="M12 10v4.5M12 17.5v.01" />
      </>
    ),
    image: (
      <>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
        <circle cx="9" cy="10" r="1.6" />
        <path d="M4 17l5-4.5 3.5 3 3-2.5 4.5 4" />
      </>
    ),
    info: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5M12 8v.01" />
      </>
    ),
  };
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}