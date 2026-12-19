import { CHART_METHODS_NOTE, CHART_METRICS, METHOD_COLORS } from '../api/research.js';

// Research Lab charts (plain SVG, no chart library). Two separate charts because the units differ: rates in % and
// time in ms (never one chart with two axes). Each bar has a hover tooltip; the exact numbers are in the table above.

const LABEL_W = 92;
const PLOT_W = 420;
const BAR_H = 8;
const BAR_GAP = 2;

function Legend({ rows }) {
  return (
    <ul className="rl-legend">
      {rows.map((r) => (
        <li key={r.key}><i style={{ background: METHOD_COLORS[r.key] }} />{r.label}</li>
      ))}
    </ul>
  );
}

function Grid({ height, ticks, format }) {
  return ticks.map((t) => {
    const x = LABEL_W + (t / ticks[ticks.length - 1]) * PLOT_W;
    return (
      <g key={t} className="rl-chart__grid">
        <line x1={x} x2={x} y1={0} y2={height - 16} />
        <text x={x} y={height - 4} textAnchor="middle">{format(t)}</text>
      </g>
    );
  });
}

function Bar({ x, y, width, color, title }) {
  if (width <= 0) return <rect x={x} y={y} width={1} height={BAR_H} fill={color}><title>{title}</title></rect>;
  return (
    <rect x={x} y={y} width={width} height={BAR_H} rx={Math.min(4, width / 2)} fill={color} className="rl-chart__bar">
      <title>{title}</title>
    </rect>
  );
}

/** Grouped horizontal bars: one group per metric, one bar per method (0-100 %). */
export function MetricComparisonChart({ rows }) {
  const group = rows.length * (BAR_H + BAR_GAP) + 14;
  const height = CHART_METRICS.length * group + 22;
  return (
    <figure className="rl-chart">
      <figcaption>Detection quality by method (higher is better, % of decided images)</figcaption>
      <Legend rows={rows} />
      <svg viewBox={`0 0 ${LABEL_W + PLOT_W + 12} ${height}`} role="img" aria-label="Bar chart comparing accuracy, precision, recall, F1 and specificity of each method. Exact values are in the table.">
        <Grid height={height} ticks={[0, 25, 50, 75, 100]} format={(t) => `${t}%`} />
        {CHART_METRICS.map(([key, label], gi) => {
          const top = gi * group + 4;
          return (
            <g key={key}>
              <text className="rl-chart__label" x={LABEL_W - 8} y={top + (rows.length * (BAR_H + BAR_GAP)) / 2 + 3} textAnchor="end">{label}</text>
              {rows.map((r, i) => {
                const value = r.raw[key];
                const y = top + i * (BAR_H + BAR_GAP);
                const title = `${r.label} · ${label}: ${value === null || value === undefined ? 'not computable (no decided samples)' : `${(value * 100).toFixed(1)}%`}`;
                return <Bar key={r.key} x={LABEL_W} y={y} width={value == null ? 0 : value * PLOT_W} color={METHOD_COLORS[r.key]} title={title} />;
              })}
            </g>
          );
        })}
      </svg>
      <p className="rl-chart__note">{CHART_METHODS_NOTE}</p>
    </figure>
  );
}

/** Mean inference time per image (ms). The vote's time is the sum of the three detectors. */
export function InferenceTimeChart({ rows }) {
  const values = rows.map((r) => r.raw.inference_ms?.mean ?? null);
  const max = Math.max(1, ...values.filter((v) => v !== null));
  const step = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / step) * step;
  const ticks = [0, top / 2, top];
  const height = rows.length * (BAR_H + 10) + 26;
  return (
    <figure className="rl-chart">
      <figcaption>Mean inference time per image (ms, lower is faster)</figcaption>
      <svg viewBox={`0 0 ${LABEL_W + PLOT_W + 12} ${height}`} role="img" aria-label="Bar chart of mean inference time per method. Exact values are in the table.">
        <Grid height={height} ticks={ticks} format={(t) => `${Math.round(t)}`} />
        {rows.map((r, i) => {
          const y = 4 + i * (BAR_H + 10);
          const v = values[i];
          return (
            <g key={r.key}>
              <text className="rl-chart__label" x={LABEL_W - 8} y={y + BAR_H - 1} textAnchor="end">{r.label.replace(' (production)', '')}</text>
              <Bar x={LABEL_W} y={y} width={v === null ? 0 : (v / top) * PLOT_W} color={METHOD_COLORS[r.key]}
                title={`${r.label} · mean ${v === null ? 'not measured' : `${v.toFixed(1)} ms`}`} />
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
