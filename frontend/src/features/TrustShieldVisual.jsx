import { useId } from 'react';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { FeatureIcon } from './FeatureIcon.jsx';

// Dashboard hero visual: a layered TrustWeave shield with a fingerprint core, a scanning beam, two tilted orbital rings
// with travelling nodes, and four connected verification badges (fingerprint, digital signature, AI scan, verified).
//
// Pure SVG + CSS: no WebGL, no images, no JavaScript animation loop. Animated properties are transform and opacity
// only (cheap for the browser to composite). The orbit nodes use SVG <animateMotion>, which is not rendered at all
// when the user prefers reduced motion or the device looks low-powered; the CSS animations stop in the same cases.

const BADGES = [
  { key: 'fingerprint', icon: 'fingerprint', x: 52, y: 70, label: 'SHA-256' },
  { key: 'signature', icon: 'signature', x: 308, y: 70, label: 'Ed25519' },
  { key: 'ai', icon: 'ai', x: 52, y: 262, label: 'AI scan' },
  { key: 'verified', icon: 'check', x: 308, y: 262, label: 'Verified' },
];

// Orbit paths (ellipses around the shield centre 180,168), written as two arcs so <animateMotion> can follow them.
const ORBIT_A = 'M 32 168 A 148 50 0 1 1 328 168 A 148 50 0 1 1 32 168';
const ORBIT_B = 'M 58 168 A 122 40 0 1 0 302 168 A 122 40 0 1 0 58 168';

function isLowPowerDevice() {
  if (typeof navigator === 'undefined') return false;
  const cores = navigator.hardwareConcurrency || 8;
  const memory = navigator.deviceMemory || 8;
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  return saveData || cores <= 2 || memory <= 2;
}

const LOW_POWER = isLowPowerDevice();

export default function TrustShieldVisual() {
  const reduced = usePrefersReducedMotion();
  const still = reduced || LOW_POWER;
  const raw = useId().replace(/:/g, '');
  const id = (name) => `ts-${raw}-${name}`;

  return (
    <div className={`tw-shield${still ? ' tw-shield--still' : ''}`} aria-hidden="true">
      <svg className="tw-shield__svg" viewBox="0 0 360 330" role="presentation" focusable="false">
        <defs>
          <linearGradient id={id('body')} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" className="tw-shield__stop-a" />
            <stop offset="0.55" className="tw-shield__stop-b" />
            <stop offset="1" className="tw-shield__stop-c" />
          </linearGradient>
          <linearGradient id={id('rim')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.85" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0.08" />
          </linearGradient>
          <linearGradient id={id('ring')} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" className="tw-shield__stop-a" stopOpacity="0" />
            <stop offset="0.5" className="tw-shield__stop-a" />
            <stop offset="1" className="tw-shield__stop-c" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={id('beam')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.55" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
          <radialGradient id={id('halo')} cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" className="tw-shield__stop-b" stopOpacity="0.38" />
            <stop offset="0.6" className="tw-shield__stop-c" stopOpacity="0.1" />
            <stop offset="1" className="tw-shield__stop-c" stopOpacity="0" />
          </radialGradient>
          <clipPath id={id('clip')}>
            <path d="M180 82 L246 108 V164 C246 208 218 238 180 256 C142 238 114 208 114 164 V108 Z" />
          </clipPath>
        </defs>

        {/* soft halo (static gradient, no blur filter) */}
        <circle className="tw-shield__halo" cx="180" cy="168" r="150" fill={`url(#${id('halo')})`} />

        {/* back half of the orbits, behind the shield */}
        <g className="tw-shield__orbits">
          <path className="tw-shield__orbit" d={ORBIT_A} stroke={`url(#${id('ring')})`} transform="rotate(-14 180 168)" />
          <path className="tw-shield__orbit tw-shield__orbit--dash" d={ORBIT_B} transform="rotate(16 180 168)" />
        </g>

        {/* connection lines from the shield to the badges */}
        <g className="tw-shield__links">
          {BADGES.map((badge) => (
            <line key={badge.key} x1="180" y1="168" x2={badge.x} y2={badge.y} />
          ))}
        </g>

        {/* the shield */}
        <g className="tw-shield__float">
          <path
            className="tw-shield__depth"
            d="M180 74 L254 103 V164 C254 213 223 246 180 266 C137 246 106 213 106 164 V103 Z"
          />
          <path
            d="M180 82 L246 108 V164 C246 208 218 238 180 256 C142 238 114 208 114 164 V108 Z"
            fill={`url(#${id('body')})`}
          />
          <path
            className="tw-shield__rim"
            d="M180 82 L246 108 V164 C246 208 218 238 180 256 C142 238 114 208 114 164 V108 Z"
            stroke={`url(#${id('rim')})`}
          />
          <path className="tw-shield__inner" d="M180 98 L232 118 V164 C232 199 210 223 180 238 C150 223 128 199 128 164 V118 Z" />

          {/* fingerprint core */}
          <g className="tw-shield__print" transform="translate(152 128) scale(2.35)">
            <path d="M12 11v3.5c0 2.2-.6 4.2-1.7 5.9" />
            <path d="M8.6 10.2a3.5 3.5 0 016.9.8v2.4c0 2.4-.5 4.6-1.4 6.5" />
            <path d="M5.4 8.4A7 7 0 0119 11v2c0 1.8-.2 3.5-.7 5.1" />
            <path d="M5 12.5v.5c0 1.6-.3 3.1-.9 4.4" />
            <path d="M7.7 4.6a8.9 8.9 0 019.6.3" />
          </g>

          {/* verified seal */}
          <g transform="translate(212 214)">
            <circle className="tw-shield__seal" r="17" />
            <path className="tw-shield__seal-check" d="M-7 0.5 l4.6 4.6 L8 -5.5" />
          </g>

          {/* scanning beam, clipped to the shield */}
          <g clipPath={`url(#${id('clip')})`}>
            <rect className="tw-shield__beam" x="110" y="76" width="140" height="26" fill={`url(#${id('beam')})`} />
          </g>
        </g>

        {/* travelling orbit nodes (front) */}
        <g className="tw-shield__nodes">
          {[
            { path: ORBIT_A, rotate: -14, dur: '16s', begin: '0s', r: 4.2, tone: 'a', at: [32, 168] },
            { path: ORBIT_A, rotate: -14, dur: '16s', begin: '-8s', r: 3.2, tone: 'c', at: [328, 168] },
            { path: ORBIT_B, rotate: 16, dur: '12s', begin: '-3s', r: 3.6, tone: 'b', at: [180, 208] },
          ].map((node, index) => (
            <g key={index} transform={`rotate(${node.rotate} 180 168)`}>
              <circle className={`tw-shield__node tw-shield__node--${node.tone}`} r={node.r} cx={still ? node.at[0] : 0} cy={still ? node.at[1] : 0}>
                {!still && <animateMotion dur={node.dur} begin={node.begin} repeatCount="indefinite" path={node.path} />}
              </circle>
            </g>
          ))}
        </g>

        {/* verification badges */}
        {BADGES.map((badge, index) => (
          <g key={badge.key} className="tw-shield__badge" style={{ '--d': `${index * 0.6}s` }} transform={`translate(${badge.x} ${badge.y})`}>
            <rect x="-22" y="-22" width="44" height="44" rx="13" className="tw-shield__badge-bg" />
            <g transform="translate(-11 -11)" className="tw-shield__badge-icon">
              <FeatureIcon name={badge.icon} size={22} strokeWidth={1.7} />
            </g>
            <text className="tw-shield__badge-label" y="38" textAnchor="middle">
              {badge.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
