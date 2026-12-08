import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  IMAGE_MIME_TYPES,
  MAX_IMAGE_BYTES,
  analyzeImage,
  compareImageFiles,
} from '../api/verification';
import { formatBytes } from '../utils/formatters';
import { useRequest } from '../hooks/useRequest.js';
import './ImageAnalysis.css';

// Server-side image analysis, used inside Smart Photo Comparison:
//   <ServerComparison>      two photos, ONE request to /api/image/compare (one history record)
//   <SingleImageAnalysis>   optional, one image, /api/image/analyze
// Nothing is uploaded until the user clicks a button. Neither component stores the image.

const MAX_LABEL = `${MAX_IMAGE_BYTES / (1024 * 1024)} MB`;
const NONE = '\u2014';

function validateImage(file) {
  if (!file) return '';
  if (!IMAGE_MIME_TYPES.includes(file.type)) return 'Use a JPEG, PNG, WebP or GIF image.';
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_IMAGE_BYTES) {
    return `Server analysis accepts images up to ${MAX_LABEL}. "${file.name}" is ${formatBytes(file.size)}.`;
  }
  return '';
}

const pct = (value) => (Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : NONE);
const yesNo = (value) => (value === true ? 'yes' : value === false ? 'no' : 'not present');

export function Progress({ progress }) {
  return (
    <div className="imgan__progress" role="status" aria-live="polite">
      <progress max="100" value={progress.phase === 'uploading' ? progress.percent : 100} />
      <span>
        {progress.phase === 'uploading'
          ? `Uploading\u2026 ${progress.percent}%`
          : 'Uploaded. The server is analysing the image(s)\u2026'}
      </span>
    </div>
  );
}

export function RequestError({ message }) {
  return (
    <p className="verify__message verify__message--error" role="alert">
      <strong>Request failed.</strong> {message}
    </p>
  );
}

function SaveStatus({ data }) {
  if (!data.save_message) return null;
  return (
    <p
      className={`verify__message ${data.saved_to_history ? 'verify__message--info' : 'imgan__notsaved'}`}
      role="status"
    >
      {data.save_message}{' '}
      {data.saved_to_history ? (
        <Link to="/dashboard#recent-verifications">View history</Link>
      ) : (
        data.save_status === 'not_logged_in' && <Link to="/login">Log in</Link>
      )}
    </p>
  );
}

function Limitations({ items }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="imgan__block">
      <h4 className="imgan__h">Limitations</h4>
      <ul className="imgan__list imgan__list--muted">
        {items.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

function AiPanel() {
  return (
    <div className="imgan__block">
      <h4 className="imgan__h">AI-generated image detection</h4>
      <p className="imgan__note">
        This analysis does not decide whether an image is AI-generated. For a model-based check, use the AI image
        analysis page. It gives scores and a cautious label, never proof.
      </p>
      <Link className="verify__btn verify__btn--small" to="/verify/ai-image">
        Open AI image analysis
      </Link>
    </div>
  );
}

function Hash({ value }) {
  return <code>{value}</code>;
}

// ------------------------------------------------------------------ one image

function MetadataBlock({ meta }) {
  const exifEntries = Object.entries(meta.exif_fields || {});
  const extras = [
    meta.gps_present && 'GPS location data is embedded (coordinates are not shown)',
    meta.icc_profile_present && 'Colour profile (ICC) embedded',
    meta.xmp_present && 'XMP metadata packet embedded',
    meta.c2pa_marker_present && 'Content Credentials (C2PA) marker detected, signature not verified',
  ].filter(Boolean);

  return (
    <div className="imgan__block">
      <h4 className="imgan__h">Embedded metadata</h4>
      <p className={`imgan__badge imgan__badge--${meta.status === 'found' ? 'info' : 'muted'}`}>
        {meta.status === 'found' ? 'Metadata found' : 'No embedded metadata found'}
      </p>
      <p className="imgan__note">{meta.note}</p>
      {exifEntries.length > 0 && (
        <dl className="imgan__facts">
          {exifEntries.map(([key, value]) => (
            <div className="imgan__row" key={key}>
              <dt>{key}</dt>
              <dd>{String(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {meta.exif_present && exifEntries.length === 0 && (
        <p className="imgan__note">EXIF data exists ({meta.exif_tag_count} tags) but none of the commonly useful fields are set.</p>
      )}
      {meta.png_text_keys.length > 0 && (
        <p className="imgan__note">
          Text fields present (names only; contents are not shown or saved): {meta.png_text_keys.join(', ')}.
        </p>
      )}
      {extras.length > 0 && (
        <ul className="imgan__list">
          {extras.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SingleResult({ data }) {
  return (
    <div className="imgan__result">
      <SaveStatus data={data} />
      <dl className="imgan__facts">
        <div className="imgan__row">
          <dt>File</dt>
          <dd>
            {data.filename} &middot; {data.format} &middot; {formatBytes(data.file_size_bytes)}
          </dd>
        </div>
        <div className="imgan__row">
          <dt>Size</dt>
          <dd>
            {data.width}&times;{data.height} px &middot; {data.megapixels} MP &middot; aspect ratio{' '}
            {data.aspect_ratio.toFixed(3)}
            {data.animated ? ` \u00b7 ${data.frames} frames` : ''}
          </dd>
        </div>
        <div className="imgan__row">
          <dt>SHA-256</dt>
          <dd>
            <Hash value={data.sha256} />
          </dd>
        </div>
      </dl>
      <MetadataBlock meta={data.metadata} />
      {data.observations.length > 0 && (
        <div className="imgan__block">
          <h4 className="imgan__h">Worth knowing</h4>
          <ul className="imgan__list">
            {data.observations.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      <AiPanel ai={data.ai_detection} />
      <Limitations items={data.limitations} />
    </div>
  );
}

export function SingleImageAnalysis() {
  const inputId = useId();
  const [file, setFile] = useState(null);
  const req = useRequest();
  const problem = validateImage(file);
  const busy = req.status === 'busy';

  return (
    <details className="verify__block imgan imgan__single">
      <summary className="imgan__summary">Analyse a single image (optional)</summary>
      <p className="imgan__note">
        Inspect one image&rsquo;s metadata without a second image. The image is uploaded to the TrustWeave server for
        analysis and is not stored. If you are logged in, a small summary (names, hashes, results, never the image or its
        text fields) is saved to your history.
      </p>
      <label className="verify__label" htmlFor={inputId}>
        Image
      </label>
      <input
        id={inputId}
        className="imgan__file"
        type="file"
        name="single_image"
        accept={IMAGE_MIME_TYPES.join(',')}
        disabled={busy}
        onChange={(event) => {
          setFile(event.target.files && event.target.files[0] ? event.target.files[0] : null);
          req.reset();
        }}
      />
      {file && !problem && (
        <p className="imgan__picked">
          {file.name} &middot; {formatBytes(file.size)}
        </p>
      )}
      {problem && (
        <p className="verify__message verify__message--error" role="alert">
          {problem}
        </p>
      )}
      <p className="imgan__hint">JPEG, PNG, WebP or GIF, up to {MAX_LABEL}.</p>
      <button
        type="button"
        className="verify__btn verify__btn--primary"
        disabled={!file || Boolean(problem) || busy}
        onClick={() => req.run((options) => analyzeImage(file, options))}
      >
        {busy ? 'Working\u2026' : 'Analyse image'}
      </button>
      {busy && <Progress progress={req.progress} />}
      {req.status === 'error' && <RequestError message={req.error} />}
      {req.status === 'done' && <SingleResult data={req.data} />}
    </details>
  );
}

// ----------------------------------------------------------------- two photos

const VERDICT_LABEL = {
  identical_bytes: 'Identical files',
  visually_very_similar: 'Visually very similar',
  visually_similar: 'Somewhat similar',
  different: 'Visually different',
};

// [label, value for one image]; a row is highlighted when A and B differ.
const FACT_ROWS = [
  ['File name', (i) => i.filename],
  ['Format', (i) => i.format],
  ['File size', (i) => `${formatBytes(i.file_size_bytes)} (${i.file_size_bytes.toLocaleString()} bytes)`],
  ['Dimensions', (i) => `${i.width} \u00d7 ${i.height} px`],
  ['Megapixels', (i) => `${i.megapixels} MP`],
  ['Aspect ratio', (i) => i.aspect_ratio.toFixed(3)],
  ['Metadata', (i) => (i.metadata.status === 'found' ? 'Found' : 'None found')],
  ['EXIF', (i) => (i.metadata.exif_present ? `Present (${i.metadata.exif_tag_count} tags)` : 'None')],
  ['GPS data', (i) => (i.metadata.gps_present ? 'Present (coordinates not shown)' : 'None')],
  ['ICC colour profile', (i) => yesNo(i.metadata.icc_profile_present)],
  ['XMP packet', (i) => yesNo(i.metadata.xmp_present)],
  ['Content Credentials marker', (i) => (i.metadata.c2pa_marker_present ? 'Detected (not verified)' : 'None')],
  ['Text field names', (i) => (i.metadata.png_text_keys.length ? i.metadata.png_text_keys.join(', ') : 'None')],
];

function CompareTable({ images }) {
  const [a, b] = images;
  const exifNames = [...new Set([...Object.keys(a.metadata.exif_fields), ...Object.keys(b.metadata.exif_fields)])].sort();
  const rows = [
    ...FACT_ROWS.map(([label, get]) => [label, get(a), get(b)]),
    ...exifNames.map((name) => [
      `EXIF ${name}`,
      a.metadata.exif_fields[name] === undefined ? NONE : String(a.metadata.exif_fields[name]),
      b.metadata.exif_fields[name] === undefined ? NONE : String(b.metadata.exif_fields[name]),
    ]),
  ];

  return (
    <div className="imgan__tablewrap">
      <table className="imgan__table">
        <caption className="imgan__caption">Photo A and Photo B side by side. Rows that differ are marked.</caption>
        <thead>
          <tr>
            <th scope="col">Property</th>
            <th scope="col">Photo A</th>
            <th scope="col">Photo B</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, valueA, valueB]) => {
            const differs = valueA !== valueB;
            return (
              <tr key={label} className={differs ? 'is-diff' : undefined}>
                <th scope="row">
                  {label}
                  {differs && <span className="imgan__sr"> (differs)</span>}
                </th>
                <td>{valueA}</td>
                <td>{valueB}</td>
              </tr>
            );
          })}
          <tr className={a.sha256 !== b.sha256 ? 'is-diff' : undefined}>
            <th scope="row">SHA-256</th>
            <td>
              <Hash value={a.sha256} />
            </td>
            <td>
              <Hash value={b.sha256} />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function ComparisonResult({ data }) {
  const [a, b] = data.images;
  const visual = data.visual;
  const differences = data.metadata_differences || [];

  return (
    <div className="imgan__result">
      <div className={`imgan__verdict imgan__verdict--${data.exact_match ? 'ok' : 'warn'}`} role="status">
        <p className="imgan__verdict-title">{data.exact_match ? 'Identical files' : 'Different files'}</p>
        <p>
          {data.exact_match
            ? 'The SHA-256 hashes match: both files contain exactly the same bytes.'
            : 'The SHA-256 hashes do not match, so these are not the same file. Different files can still look identical or very similar: re-saving, resizing or recompressing a photo changes its bytes without changing how it looks.'}
        </p>
        {!data.exact_match && <p>{data.explanation}</p>}
      </div>

      <SaveStatus data={data} />

      <div className="imgan__block">
        <h4 className="imgan__h">Side-by-side technical comparison</h4>
        <CompareTable images={data.images} />
      </div>

      <div className="imgan__block">
        <h4 className="imgan__h">Metadata differences</h4>
        {differences.length > 0 ? (
          <ul className="imgan__list">
            {differences.map((d) => (
              <li key={d.field}>
                <strong>{d.field}:</strong> Photo A {typeof d.a === 'boolean' ? yesNo(d.a) : d.a ?? 'not present'},
                Photo B {typeof d.b === 'boolean' ? yesNo(d.b) : d.b ?? 'not present'}
              </li>
            ))}
          </ul>
        ) : (
          <p className="imgan__note">
            No difference in the supported metadata fields. Both files may simply carry no metadata.
          </p>
        )}
        <p className="imgan__note">
          Missing metadata is not evidence of manipulation, and metadata that is present can be edited or forged.
        </p>
      </div>

      <div className="imgan__block">
        <h4 className="imgan__h">Visual similarity (rough estimate)</h4>
        {visual ? (
          <>
            <p className="imgan__badge imgan__badge--info">{VERDICT_LABEL[data.verdict] || data.verdict}</p>
            <dl className="imgan__facts">
              <div className="imgan__row">
                <dt>Method</dt>
                <dd>{visual.method}</dd>
              </div>
              <div className="imgan__row">
                <dt>Hash similarity</dt>
                <dd>{pct(visual.dhash_similarity)}</dd>
              </div>
              <div className="imgan__row">
                <dt>Structure correlation</dt>
                <dd>{Number.isFinite(visual.thumbnail_correlation) ? visual.thumbnail_correlation.toFixed(3) : NONE}</dd>
              </div>
              <div className="imgan__row">
                <dt>Aspect-ratio difference</dt>
                <dd>{pct(visual.aspect_ratio_difference)}</dd>
              </div>
            </dl>
            <p className="imgan__note">
              This is a separate estimate from the exact SHA-256 result above. Similar-looking files can still be
              different files.
            </p>
          </>
        ) : (
          <p className="imgan__note">Not needed: the files are byte-for-byte identical.</p>
        )}
      </div>

      {[a, b].map(
        (image, index) =>
          image.observations.length > 0 && (
            <div className="imgan__block" key={index}>
              <h4 className="imgan__h">Worth knowing about Photo {index === 0 ? 'A' : 'B'}</h4>
              <ul className="imgan__list">
                {image.observations.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ),
      )}

      <AiPanel ai={a.ai_detection} />
      <Limitations items={data.limitations} />
    </div>
  );
}

export function ServerComparison({ fileA, fileB }) {
  const req = useRequest();
  const { reset } = req;
  const problems = [validateImage(fileA), validateImage(fileB)].filter(Boolean);
  const busy = req.status === 'busy';
  const done = req.status === 'done';

  // A new or removed photo makes any earlier server result stale.
  useEffect(() => {
    reset();
  }, [fileA, fileB, reset]);

  return (
    <div className="verify__block imgan">
      <div className="verify__block-head">
        <h3 className="verify__sub">Server analysis</h3>
      </div>
      <p className="imgan__note">
        Optional. Click the button to upload both photos to the TrustWeave server for an exact SHA-256 comparison, a
        metadata inspection and a visual-similarity estimate. The photos are not stored. If you are logged in, one small
        summary (names, hashes, results) is saved to your history.
      </p>
      {problems.map((message) => (
        <p className="verify__message verify__message--warn" role="note" key={message}>
          {message} The comparison below still works in your browser.
        </p>
      ))}
      <button
        type="button"
        className="verify__btn verify__btn--primary"
        disabled={busy || done || problems.length > 0}
        onClick={() => req.run((options) => compareImageFiles(fileA, fileB, options))}
      >
        {busy ? 'Working\u2026' : done ? 'Analysis complete' : 'Run Server Analysis'}
      </button>
      {done && <p className="imgan__hint">Change a photo to run the analysis again.</p>}
      {busy && <Progress progress={req.progress} />}
      {req.status === 'error' && <RequestError message={req.error} />}
      {done && <ComparisonResult data={req.data} />}
    </div>
  );
}