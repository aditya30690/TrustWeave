import './AmbientBackground.css';

// Decorative app background (CSS + inline SVG, no images, no dependencies): layered atmospheric light, flowing
// digital wave ribbons made of fine parallel lines, and a few soft luminous particles. Colours follow the nearest
// [data-theme] ancestor (dark by default: the sign-in pages are dark-only). Motion is transform/opacity only, slow,
// and stops with prefers-reduced-motion. Phones draw fewer particles.

const W = 1440;
const H = 900;

// One wave line of a ribbon: lines spread apart and converge again, which reads as a flowing twisted band.
function wavePath(base, t, flip) {
  const s = flip ? -1 : 1;
  const y = (v) => Math.round((base + s * v) * 10) / 10;
  return `M -120 ${y(120 - t * 70)} C 280 ${y(-150 + t * 50)}, 680 ${y(170 - t * 40)}, 960 ${y(10 + t * 30)} `
    + `S 1300 ${y(-160 + t * 60)}, 1560 ${y(-30 + t * 80)}`;
}

const RIBBONS = [
  { key: 'a', base: 610, lines: 16, flip: false },
  { key: 'b', base: 300, lines: 10, flip: true },
];

// Deterministic "random" particle field (same on every load, no layout shift).
const PARTICLES = (() => {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: 26 }, (_, i) => ({
    i,
    x: Math.round(rnd() * W),
    y: Math.round(60 + rnd() * (H - 120)),
    r: Math.round((1.2 + rnd() * 1.6) * 10) / 10,
    delay: -Math.round(rnd() * 120) / 10,
    dur: Math.round(90 + rnd() * 80) / 10,
  }));
})();

export default function AmbientBackground({ contained = false }) {
  return (
    <div className={`tw-backdrop${contained ? ' tw-backdrop--contained' : ''}`} aria-hidden="true">
      <div className="tw-backdrop__light tw-backdrop__light--a" />
      <div className="tw-backdrop__light tw-backdrop__light--b" />
      <div className="tw-backdrop__light tw-backdrop__light--c" />
      <svg className="tw-backdrop__svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" focusable="false">
        <defs>
          <linearGradient id="tw-wave-a" x1="0" y1="0" x2={W} y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" className="tw-stop tw-stop--clear" />
            <stop offset="0.3" className="tw-stop tw-stop--wave1" />
            <stop offset="0.62" className="tw-stop tw-stop--wave2" />
            <stop offset="1" className="tw-stop tw-stop--clear" />
          </linearGradient>
          <linearGradient id="tw-wave-b" x1="0" y1="0" x2={W} y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" className="tw-stop tw-stop--clear" />
            <stop offset="0.4" className="tw-stop tw-stop--wave3" />
            <stop offset="0.8" className="tw-stop tw-stop--wave1" />
            <stop offset="1" className="tw-stop tw-stop--clear" />
          </linearGradient>
          <radialGradient id="tw-particle">
            <stop offset="0" className="tw-stop tw-stop--spark" />
            <stop offset="0.35" className="tw-stop tw-stop--spark-mid" />
            <stop offset="1" className="tw-stop tw-stop--clear" />
          </radialGradient>
        </defs>
        {RIBBONS.map((ribbon) => (
          <g key={ribbon.key} className={`tw-backdrop__ribbon tw-backdrop__ribbon--${ribbon.key}`} stroke={`url(#tw-wave-${ribbon.key})`}>
            {Array.from({ length: ribbon.lines }, (_, i) => (
              <path key={i} d={wavePath(ribbon.base, i / (ribbon.lines - 1), ribbon.flip)} />
            ))}
          </g>
        ))}
        <g className="tw-backdrop__particles">
          {PARTICLES.map((p) => (
            <circle
              key={p.i}
              cx={p.x}
              cy={p.y}
              r={p.r * 3}
              fill="url(#tw-particle)"
              style={{ animationDelay: `${p.delay}s`, animationDuration: `${p.dur}s` }}
            />
          ))}
        </g>
      </svg>
      <div className="tw-backdrop__vignette" />
    </div>
  );
}
