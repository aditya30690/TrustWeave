import { useInView } from '../hooks/useInView';
import './TrustEngine.css';

const SIGNALS = [
  {
    index: '01',
    title: 'AI Authenticity',
    body: 'Detect manipulation, synthetic artifacts, and authenticity inconsistencies.',
    anchor: { x: 18, y: 12 },
  },
  {
    index: '02',
    title: 'Cryptographic Integrity',
    body: 'Verify that the content has not changed since its registered fingerprint/signature was created.',
    anchor: { x: 18, y: 37 },
  },
  {
    index: '03',
    title: 'Digital Provenance',
    body: 'Trace origin, timestamps, verification history, and trust events.',
    anchor: { x: 18, y: 63 },
  },
  {
    index: '04',
    title: 'Risk Analysis',
    body: 'Evaluate conflicting or suspicious signals and determine the level of uncertainty.',
    anchor: { x: 18, y: 88 },
    isRisk: true,
  },
];

const ENGINE = { x: 54, y: 50 };
const SCORE = { x: 88, y: 50 };

function SignalPanel({ signal, index }) {
  return (
    <div
      className={`trust-engine__signal ${signal.isRisk ? 'trust-engine__signal--risk' : ''}`}
      style={{
        '--anchor-x': `${signal.anchor.x}%`,
        '--anchor-y': `${signal.anchor.y}%`,
        '--reveal-delay': `${0.15 + index * 0.1}s`,
      }}
    >
      <span className="trust-engine__signal-marker" aria-hidden="true" />
      <span className="trust-engine__signal-index">{signal.index}</span>
      <h3 className="trust-engine__signal-title">{signal.title}</h3>
      <p className="trust-engine__signal-body">{signal.body}</p>
    </div>
  );
}

function ConnectorLines() {
  const connectors = [
    ...SIGNALS.map((signal, i) => ({
      key: `signal-${signal.index}`,
      from: signal.anchor,
      to: ENGINE,
      delay: 0.1 + i * 0.1,
      risk: signal.isRisk,
    })),
    { key: 'engine-score', from: ENGINE, to: SCORE, delay: 0.65, risk: false },
  ];

  return (
    <svg className="trust-engine__connectors" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {connectors.map((line) => (
        <line
          key={line.key}
          x1={line.from.x}
          y1={line.from.y}
          x2={line.to.x}
          y2={line.to.y}
          pathLength="1"
          className={`trust-engine__connector-line ${line.risk ? 'trust-engine__connector-line--risk' : ''}`}
          style={{ transitionDelay: `${line.delay}s` }}
        />
      ))}
    </svg>
  );
}

function EngineNode() {
  return (
    <div
      className="trust-engine__engine"
      style={{ '--anchor-x': `${ENGINE.x}%`, '--anchor-y': `${ENGINE.y}%` }}
      aria-hidden="true"
    >
      <span className="trust-engine__engine-ring" />
      <span className="trust-engine__engine-label">Trust
        <br />
        Engine</span>
    </div>
  );
}

function ScorePanel() {
  return (
    <div
      className="trust-engine__score"
      style={{ '--anchor-x': `${SCORE.x}%`, '--anchor-y': `${SCORE.y}%`, '--reveal-delay': '0.8s' }}
    >
      <p className="trust-engine__score-eyebrow">Explainable Trust Score</p>
      <p className="trust-engine__score-flow">Evidence &rarr; Signals &rarr; Assessment</p>
      <p className="trust-engine__score-note">
        Generated once TrustWeave&apos;s scoring engine is connected — shown here as the architecture, not a live result.
      </p>
    </div>
  );
}

function TrustEngine() {
  const [headlineRef, headlineInView] = useInView(0.4);
  const [diagramRef, diagramInView] = useInView(0.15);

  return (
    <section className="trust-engine" id="trust-engine" aria-labelledby="trust-engine-heading">
      <div className="trust-engine__inner">
        <p className="trust-engine__eyebrow">The Trust Engine</p>

        <div
          ref={headlineRef}
          className={`trust-engine__headline ${headlineInView ? 'trust-engine__headline--visible' : ''}`}
        >
          <h2 id="trust-engine-heading" className="trust-engine__headline-text">
            <span>Trust Is Not a</span>
            <span>Single Signal.</span>
          </h2>
        </div>

        <p className="trust-engine__intro">
          TrustWeave combines independent evidence from authenticity analysis, cryptographic integrity,
          provenance, and risk signals to produce an explainable trust assessment.
        </p>

        <div
          ref={diagramRef}
          className={`trust-engine__diagram ${diagramInView ? 'trust-engine__diagram--visible' : ''}`}
        >
          <ConnectorLines />
          {SIGNALS.map((signal, i) => (
            <SignalPanel key={signal.index} signal={signal} index={i} />
          ))}
          <EngineNode />
          <ScorePanel />
        </div>
      </div>
    </section>
  );
}

export default TrustEngine;