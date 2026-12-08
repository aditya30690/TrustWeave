import { useId } from 'react';

// TrustWeave brand mark: a shield (security) holding a woven "TW" path whose joints are nodes (connected evidence).
// Same geometry as the favicon and app icons (scripts/build_brand.py). `compact` drops the nodes and thickens the
// strokes for very small sizes (<= 20 px).
export default function BrandMark({ size = 28, compact = size <= 20, className = '', title }) {
  const gradient = `tw-brand-${useId().replace(/:/g, '')}`;
  return (
    <svg
      className={`tw-brandmark ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#10243a" />
          <stop offset="1" stopColor="#081220" />
        </linearGradient>
      </defs>
      <path
        d="M32 4 L53 11.5 V29 C53 43.5 44 53.5 32 60 C20 53.5 11 43.5 11 29 V11.5 Z"
        fill={`url(#${gradient})`}
        stroke="#2dd4bf"
        strokeWidth={compact ? 3.4 : 2.6}
        strokeLinejoin="round"
      />
      <g fill="none" stroke="#7ee8f5" strokeWidth={compact ? 4.2 : 3.2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M20.5 21 H43.5" />
        <path d="M32 21 V31" />
        <polyline points="21,26 26.2,42.5 32,31 37.8,42.5 43,26" />
      </g>
      {!compact && (
        <g fill="#e6fcff">
          <circle cx="32" cy="21" r="2.3" />
          <circle cx="26.2" cy="42.5" r="2.3" />
          <circle cx="32" cy="31" r="2.3" />
          <circle cx="37.8" cy="42.5" r="2.3" />
        </g>
      )}
    </svg>
  );
}
