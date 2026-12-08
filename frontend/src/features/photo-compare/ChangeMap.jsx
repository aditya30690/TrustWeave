import { useId } from 'react';
import PcIcon from './PcIcon.jsx';
import {
  CHANGE_RGB,
  HEAT_RANGE,
  MAP_MODES,
  THRESHOLD_MAX,
  THRESHOLD_MIN,
  heatColour,
  sensitivityLabel,
} from './diffEngine.js';

const rgb = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const HEAT_GRADIENT = `linear-gradient(90deg, ${[0, 0.15, 0.35, 0.6, 1].map((t) => `${rgb(heatColour(t * HEAT_RANGE))} ${t * 100}%`).join(', ')})`;

function Legend({ mode, threshold }) {
  if (mode === 'heatmap') {
    return (
      <div className="pc-legend pc-legend--heat">
        <span className="pc-legend__bar" style={{ background: HEAT_GRADIENT }} aria-hidden="true" />
        <span className="pc-legend__ends">
          <span>No difference</span>
          <span>Strong difference ({HEAT_RANGE}+ of 255)</span>
        </span>
        <p>Colour shows how much each pixel differs, independent of the sensitivity threshold.</p>
      </div>
    );
  }
  const items =
    mode === 'mask'
      ? [
          ['#ffffff', `White: differs by more than ${threshold} of 255`],
          ['#000000', 'Black: within the threshold'],
        ]
      : mode === 'overlay'
        ? [[rgb(CHANGE_RGB), `Tinted: differs by more than ${threshold} of 255 (stronger tint = larger difference)`], ['transparent', 'Untinted: Image A as it is']]
        : [
            [rgb(CHANGE_RGB), `Differs by more than ${threshold} of 255`],
            ['#5a5f66', 'Within the threshold (dimmed Image A for context)'],
          ];
  return (
    <ul className="pc-legend" aria-label="Legend">
      {items.map(([colour, text]) => (
        <li key={text}>
          <span className="pc-swatch" style={{ background: colour }} aria-hidden="true" />
          {text}
        </li>
      ))}
    </ul>
  );
}

export default function ChangeMap({ mapUrl, mode, onMode, threshold, onThreshold, aspect, regions, onInspect, onDownload, stats }) {
  const sliderId = useId();
  return (
    <div className="pc-map">
      <div className="pc-toolbar">
        <div className="pc-seg" role="group" aria-label="Visualisation">
          {MAP_MODES.map((m) => (
            <button key={m.key} type="button" className="pc-seg__btn" aria-pressed={mode === m.key} onClick={() => onMode(m.key)}>
              {m.label}
            </button>
          ))}
        </div>
        <button type="button" className="pc-btn pc-btn--quiet" onClick={onDownload} disabled={!mapUrl}>
          <PcIcon name="download" size={16} />
          Download map
        </button>
      </div>

      <div className="pc-map__frame" style={{ '--ar': aspect }}>
        {mapUrl ? <img src={mapUrl} alt={`Change map, ${MAP_MODES.find((m) => m.key === mode)?.label}`} draggable={false} /> : <div className="pc-map__placeholder" />}
        {regions.map((r) => (
          <button
            key={r.id}
            type="button"
            className="pc-region"
            style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
            onClick={() => onInspect(r)}
            aria-label={`Inspect change area ${r.id} (${r.label}) in the zoom view`}
          >
            <span>{r.id}</span>
          </button>
        ))}
      </div>

      <div className="pc-range pc-range--sensitivity">
        <label htmlFor={sliderId}>
          Sensitivity <strong>{sensitivityLabel(threshold)}</strong>
        </label>
        <input
          id={sliderId}
          type="range"
          min={THRESHOLD_MIN}
          max={THRESHOLD_MAX}
          step="1"
          value={THRESHOLD_MAX + THRESHOLD_MIN - threshold}
          onChange={(e) => onThreshold(THRESHOLD_MAX + THRESHOLD_MIN - Number(e.target.value))}
          aria-valuetext={`${sensitivityLabel(threshold)} sensitivity, threshold ${threshold} of 255`}
        />
        <output htmlFor={sliderId}>threshold {threshold}/255</output>
      </div>

      <Legend mode={mode} threshold={threshold} />

      {regions.length > 0 && (
        <div className="pc-regions">
          <p className="pc-regions__title">Areas with the most change</p>
          <ul>
            {regions.map((r) => (
              <li key={r.id}>
                <button type="button" className="pc-chip" onClick={() => onInspect(r)}>
                  <span className="pc-chip__num">{r.id}</span>
                  {r.label} · {(r.share * 100).toFixed(0)}% of changed pixels
                  <PcIcon name="zoomIn" size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="pc-hint">
        {stats.changed.toLocaleString()} of {stats.total.toLocaleString()} compared pixels differ by more than the threshold.
        Lighting, resizing, compression, cropping and camera movement also create differences, so highlighted pixels are
        not by themselves evidence of editing or AI.
      </p>
    </div>
  );
}
