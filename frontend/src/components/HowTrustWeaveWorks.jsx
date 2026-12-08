import { useInView } from '../hooks/useInView';
import './HowTrustWeaveWorks.css';

const STAGES = [
  {
    id: 'analyze',
    index: '01',
    title: 'Analyze',
    body: 'AI examines digital content for manipulation, synthetic artifacts, and authenticity signals.',
  },
  {
    id: 'verify',
    index: '02',
    title: 'Verify',
    body: 'Cryptographic hashing and digital signatures establish content integrity.',
  },
  {
    id: 'trace',
    index: '03',
    title: 'Trace',
    body: 'Digital provenance records capture origin, timestamp, verification history, and important trust events.',
  },
  {
    id: 'weave',
    index: '04',
    title: 'Weave',
    body: 'TrustWeave combines AI, cryptographic, provenance, and risk signals into one unified trust model.',
  },
  {
    id: 'trust-score',
    index: '05',
    title: 'Trust Score',
    body: 'The system produces an explainable trust score showing why content is considered more or less trustworthy.',
    isFinal: true,
  },
];

// One small abstract icon per stage — kept to simple stroke-based SVG
// paths rather than a shield/brain/stock icon set.
function StageIcon({ id }) {
  switch (id) {
    case 'analyze':
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <rect x="4" y="4" width="16" height="16" rx="1" stroke="currentColor" strokeWidth="1.2" />
          <line x1="4" y1="12" x2="20" y2="12" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    case 'verify':
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M4 12l3.5 3.5L20 6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'trace':
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <circle cx="5" cy="18" r="1.4" fill="currentColor" />
          <circle cx="12" cy="10" r="1.4" fill="currentColor" />
          <circle cx="19" cy="6" r="1.4" fill="currentColor" />
          <path d="M5 18L12 10L19 6" stroke="currentColor" strokeWidth="1" strokeDasharray="2 2" />
        </svg>
      );
    case 'weave':
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <line x1="4" y1="5" x2="20" y2="19" stroke="currentColor" strokeWidth="1.2" />
          <line x1="20" y1="5" x2="4" y2="19" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    case 'trust-score':
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" />
        </svg>
      );
  }
}

function Stage({ stage, position }) {
  return (
    <div
      className={`how__stage ${stage.isFinal ? 'how__stage--final' : ''}`}
      style={{ '--reveal-delay': `${position * 0.12}s` }}
    >
      <div className="how__stage-marker">
        <span className="how__stage-icon">
          <StageIcon id={stage.id} />
        </span>
      </div>
      <span className="how__stage-index">{stage.index}</span>
      <h3 className="how__stage-title">{stage.title}</h3>
      <p className="how__stage-body">{stage.body}</p>
    </div>
  );
}

function HowTrustWeaveWorks() {
  const [headlineRef, headlineInView] = useInView(0.4);
  const [pipelineRef, pipelineInView] = useInView(0.15);

  return (
    <section className="how" id="how-it-works" aria-labelledby="how-heading">
      <div className="how__inner">
        <p className="how__eyebrow">How TrustWeave Works</p>

        <div ref={headlineRef} className={`how__headline ${headlineInView ? 'how__headline--visible' : ''}`}>
          <h2 id="how-heading" className="how__headline-text">
            <span>From Content</span>
            <span>to Confidence.</span>
          </h2>
        </div>

        <p className="how__intro">
          TrustWeave does not rely on a single signal. It combines multiple measurable signals into one
          explainable trust assessment.
        </p>

        <div ref={pipelineRef} className={`how__pipeline ${pipelineInView ? 'how__pipeline--visible' : ''}`}>
          <span className="how__connector" aria-hidden="true" />
          {STAGES.map((stage, i) => (
            <Stage key={stage.id} stage={stage} position={i} />
          ))}
        </div>
      </div>
    </section>
  );
}

export default HowTrustWeaveWorks;