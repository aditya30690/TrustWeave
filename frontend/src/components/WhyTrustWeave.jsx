import { useInView } from '../hooks/useInView';

import './WhyTrustWeave.css';

/* Four trust gaps TrustWeave addresses. */
const SIGNALS = [
  {
    index: '01',
    title: 'Manipulation',
    body: 'Synthetic or altered content can appear convincing before traditional verification catches it.',
    meta: 'SIGNAL · AI ANALYSIS',
    anchor: { x: 15, y: 20 },
  },
  {
    index: '02',
    title: 'Origin',
    body: 'Without provenance, the history and source of digital content may be unclear.',
    meta: 'SIGNAL · PROVENANCE',
    anchor: { x: 85, y: 20 },
  },
  {
    index: '03',
    title: 'Integrity',
    body: 'A file can remain visually identical while its underlying bytes have changed.',
    meta: 'SIGNAL · CRYPTOGRAPHY',
    anchor: { x: 15, y: 80 },
  },
  {
    index: '04',
    title: 'Reliability',
    body: 'Trust should be based on multiple measurable signals rather than a single indicator.',
    meta: 'SIGNAL · TRUST SCORE',
    anchor: { x: 85, y: 80 },
  },
];

const CENTER = { x: 50, y: 50 };

function SignalPanel({ signal, index }) {
  return (
    <div
      className="why__signal"
      style={{
        '--anchor-x': `${signal.anchor.x}%`,
        '--anchor-y': `${signal.anchor.y}%`,
        '--reveal-delay': `${0.3 + index * 0.12}s`,
      }}
    >
      <span className="why__signal-index">{signal.index}</span>

      <h3 className="why__signal-title">
        {signal.title}
      </h3>

      <p className="why__signal-body">
        {signal.body}
      </p>

      <div className="why__signal-meta">
        <span className="why__signal-bars" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>

        {signal.meta}
      </div>
    </div>
  );
}

/* Thin lines from the central Content node to each signal panel. */
function ConnectorLines() {
  return (
    <svg
      className="why__connectors"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {SIGNALS.map((signal, i) => (
        <line
          key={signal.index}
          x1={CENTER.x}
          y1={CENTER.y}
          x2={signal.anchor.x}
          y2={signal.anchor.y}
          pathLength="1"
          className="why__connector-line"
          style={{
            transitionDelay: `${0.15 + i * 0.1}s`,
          }}
        />
      ))}
    </svg>
  );
}

function WhyTrustWeave() {
  const [headlineRef, headlineInView] = useInView(0.4);
  const [diagramRef, diagramInView] = useInView(0.15);
  const [bridgeRef, bridgeInView] = useInView(0.5);

  return (
    <section
      className="why"
      id="why-trustweave"
      aria-labelledby="why-heading"
    >
      <div className="why__inner">
        <p className="why__eyebrow">
          Why Digital Trust Matters
        </p>

        <div
          ref={headlineRef}
          className={`why__headline ${
            headlineInView ? 'why__headline--visible' : ''
          }`}
        >
          <h2
            id="why-heading"
            className="why__headline-text"
          >
            <span>Digital Content</span>
            <span>Moves Faster</span>
            <span>Than Trust.</span>
          </h2>
        </div>

        <p className="why__intro">
          Modern digital content can be manipulated, copied,
          transformed, and redistributed faster than users and
          organizations can verify its authenticity, origin,
          integrity, and reliability.
        </p>

        <div
          ref={diagramRef}
          className={`why__diagram ${
            diagramInView ? 'why__diagram--visible' : ''
          }`}
        >
          <ConnectorLines />

          <div
            className="why__center"
            aria-hidden="true"
          >
            <span className="why__center-ring" />
            <span className="why__center-label">
              Content
            </span>
          </div>

          {SIGNALS.map((signal, i) => (
            <SignalPanel
              key={signal.index}
              signal={signal}
              index={i}
            />
          ))}
        </div>

        <div className="why__conclusion">
          <p className="why__conclusion-text">
            TrustWeave turns uncertainty into measurable evidence.
          </p>

          <span
            className="why__conclusion-arrow"
            aria-hidden="true"
          />

          <div
            ref={bridgeRef}
            className={`why__bridge ${
              bridgeInView ? 'why__bridge--visible' : ''
            }`}
            aria-hidden="true"
          >
            <div className="why__bridge-divider">
              <span className="why__bridge-divider-line" />

              <span className="why__bridge-node" />

              <p className="why__bridge-label">
                Trust Fabric &middot; Evidence Flow
              </p>

              <span className="why__bridge-node" />

              <span className="why__bridge-divider-line" />
            </div>

            <div className="why__bridge-sequence">
              <span
                className="why__bridge-stage"
                style={{ '--stage-delay': '0.05s' }}
              >
                Analyze
              </span>

              <span className="why__bridge-arrow">
                &rarr;
              </span>

              <span
                className="why__bridge-stage"
                style={{ '--stage-delay': '0.15s' }}
              >
                Verify
              </span>

              <span className="why__bridge-arrow">
                &rarr;
              </span>

              <span
                className="why__bridge-stage"
                style={{ '--stage-delay': '0.25s' }}
              >
                Trace
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default WhyTrustWeave;