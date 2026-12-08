import { useEffect, useId, useMemo, useRef, useState } from 'react';

// Lightweight activity chart for the dashboard: stacked daily bars drawn as inline SVG (no chart library).
// Every bar is counted from the user's saved records (their created_at timestamps); nothing is estimated.
// The SVG is drawn at the container's real pixel width so labels keep their size on phones.

const ACTIVITY_SERIES = [
  { key: 'fingerprint', label: 'Fingerprints', color: 'var(--tw-s1)', match: (item) => item.kind === 'fingerprint' },
  { key: 'comparison', label: 'File comparisons', color: 'var(--tw-s2)', match: (item) => item.kind === 'comparison' },
  { key: 'image', label: 'Image reports', color: 'var(--tw-s3)', match: (item) => item.kind === 'image_report' },
];

const RANGES = [7, 30];
const HEIGHT = 176;
const PAD = { top: 10, right: 6, bottom: 24, left: 26 };
const GAP = 2; // surface gap between stacked segments

function dayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function buildDays(items, range) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = [];
  const index = new Map();
  for (let offset = range - 1; offset >= 0; offset -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    const day = { key: dayKey(date), date, counts: Object.fromEntries(ACTIVITY_SERIES.map((s) => [s.key, 0])), total: 0 };
    index.set(day.key, day);
    days.push(day);
  }
  for (const item of items) {
    if (!item.created_at) continue;
    const created = new Date(item.created_at);
    if (Number.isNaN(created.getTime())) continue;
    const day = index.get(dayKey(created));
    const series = ACTIVITY_SERIES.find((s) => s.match(item));
    if (!day || !series) continue;
    day.counts[series.key] += 1;
    day.total += 1;
  }
  return days;
}

function niceScale(max) {
  if (max <= 4) return { top: Math.max(max, 1), step: 1 };
  const step = Math.ceil(max / 4);
  return { top: step * 4, step };
}

// Rectangle with rounded top corners only (the bar's data end); the base stays square on the baseline.
function roundedTop(x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + radius}Q${x},${y} ${x + radius},${y}H${x + w - radius}Q${x + w},${y} ${x + w},${y + radius}V${y + h}Z`;
}

const shortDay = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const longDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

export default function ActivityChart({ items, status, unavailableText }) {
  const [range, setRange] = useState(7);
  const [active, setActive] = useState(null);
  const [width, setWidth] = useState(0);
  const boxRef = useRef(null);
  const titleId = useId();

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const measure = () => setWidth(Math.round(box.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const days = useMemo(() => buildDays(items, range), [items, range]);
  const totals = useMemo(
    () => Object.fromEntries(ACTIVITY_SERIES.map((s) => [s.key, days.reduce((sum, day) => sum + day.counts[s.key], 0)])),
    [days],
  );
  const rangeTotal = days.reduce((sum, day) => sum + day.total, 0);
  const ready = status === 'ready' || status === 'empty';

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const scale = niceScale(Math.max(0, ...days.map((d) => d.total)));
  const band = days.length ? plotW / days.length : 0;
  const barW = Math.max(3, Math.min(28, band * (range === 7 ? 0.5 : 0.62)));
  const y = (value) => PAD.top + plotH - (value / scale.top) * plotH;
  const ticks = [];
  for (let value = 0; value <= scale.top; value += scale.step) ticks.push(value);
  const showLabel = (i) => (range === 7 ? true : i % 5 === (days.length - 1) % 5);
  const activeDay = active !== null ? days[active] : null;

  const onKeyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') return setActive(null);
    if (event.key === 'Home') return setActive(0);
    if (event.key === 'End') return setActive(days.length - 1);
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    setActive((current) => Math.min(days.length - 1, Math.max(0, (current ?? days.length - 1) + (current === null ? 0 : step))));
  };

  return (
    <section className="tw-panel tw-chart" aria-labelledby={titleId}>
      <div className="tw-db__section-head">
        <h2 id={titleId} className="tw-db__title">
          Activity
        </h2>
        <div className="tw-seg" role="group" aria-label="Time range">
          {RANGES.map((value) => (
            <button
              key={value}
              type="button"
              className="tw-seg__btn"
              aria-pressed={range === value}
              onClick={() => {
                setRange(value);
                setActive(null);
              }}
            >
              {value} days
            </button>
          ))}
        </div>
      </div>

      <ul className="tw-legend" aria-label="Series">
        {ACTIVITY_SERIES.map((series) => (
          <li key={series.key}>
            <span className="tw-legend__swatch" style={{ background: series.color }} aria-hidden="true" />
            {series.label}
            <span className="tw-legend__value">{ready ? totals[series.key] : '—'}</span>
          </li>
        ))}
      </ul>

      <div className="tw-chart__box" ref={boxRef}>
        {!ready ? (
          <p className="tw-chart__empty">{unavailableText}</p>
        ) : rangeTotal === 0 ? (
          <p className="tw-chart__empty">
            No saved verifications in the last {range} days. Records you save while logged in are counted here by day.
          </p>
        ) : (
          width > 0 && (
            <>
              <svg
                className="tw-chart__svg"
                width={width}
                height={HEIGHT}
                viewBox={`0 0 ${width} ${HEIGHT}`}
                tabIndex={0}
                role="img"
                aria-label={`${rangeTotal} saved verifications in the last ${range} days. Use the left and right arrow keys to read each day.`}
                onKeyDown={onKeyDown}
                onBlur={() => setActive(null)}
                onMouseLeave={() => setActive(null)}
              >
                {ticks.map((value) => (
                  <g key={value}>
                    <line
                      className={value === 0 ? 'tw-chart__base' : 'tw-chart__grid'}
                      x1={PAD.left}
                      x2={width - PAD.right}
                      y1={y(value)}
                      y2={y(value)}
                    />
                    <text className="tw-chart__tick" x={PAD.left - 7} y={y(value)} dy="0.32em" textAnchor="end">
                      {value}
                    </text>
                  </g>
                ))}
                {days.map((day, i) => {
                  const x = PAD.left + band * i + (band - barW) / 2;
                  const present = ACTIVITY_SERIES.filter((s) => day.counts[s.key] > 0);
                  let cursor = y(0);
                  return (
                    <g key={day.key} className={active !== null && active !== i ? 'tw-chart__dim' : undefined}>
                      {present.map((series, n) => {
                        const full = (day.counts[series.key] / scale.top) * plotH;
                        const h = Math.max(1, full - (n > 0 ? GAP : 0));
                        const top = cursor - (n > 0 ? GAP : 0) - h;
                        cursor = top;
                        const isTop = n === present.length - 1;
                        return isTop ? (
                          <path key={series.key} d={roundedTop(x, top, barW, h, 4)} fill={series.color} />
                        ) : (
                          <rect key={series.key} x={x} y={top} width={barW} height={h} fill={series.color} />
                        );
                      })}
                      {showLabel(i) && (
                        <text className="tw-chart__tick" x={x + barW / 2} y={HEIGHT - 6} textAnchor="middle">
                          {range === 7 ? shortDay.format(day.date) : shortDate.format(day.date)}
                        </text>
                      )}
                      {/* hit target: the whole day column, larger than the bar */}
                      <rect
                        className="tw-chart__hit"
                        x={PAD.left + band * i}
                        y={PAD.top}
                        width={band}
                        height={plotH}
                        onMouseEnter={() => setActive(i)}
                      />
                    </g>
                  );
                })}
              </svg>
              {activeDay && (
                <div
                  className="tw-chart__tip"
                  role="status"
                  style={{
                    left: `${Math.min(Math.max(PAD.left + band * active + band / 2, 90), Math.max(width - 90, 90))}px`,
                  }}
                >
                  <p className="tw-chart__tip-date">{longDate.format(activeDay.date)}</p>
                  {ACTIVITY_SERIES.map((series) => (
                    <p key={series.key} className="tw-chart__tip-row">
                      <span className="tw-legend__swatch" style={{ background: series.color }} aria-hidden="true" />
                      {series.label}
                      <strong>{activeDay.counts[series.key]}</strong>
                    </p>
                  ))}
                </div>
              )}
            </>
          )
        )}
      </div>

      {ready && rangeTotal > 0 && (
        <table className="tw-sr-only">
          <caption>Saved verifications per day, last {range} days</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {ACTIVITY_SERIES.map((s) => (
                <th key={s.key} scope="col">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.key}>
                <th scope="row">{longDate.format(day.date)}</th>
                {ACTIVITY_SERIES.map((s) => (
                  <td key={s.key}>{day.counts[s.key]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="tw-db__note tw-chart__foot">
        Counted by day from your most recent saved records (up to 50 of each kind), in your local time zone.
      </p>
    </section>
  );
}
