import { useInView } from '../hooks/useInView';
import './CloudTrustInfrastructure.css';

// Five-layer trust processing pipeline. This is a landing-page
// architecture visualization, not a live system — see the note rendered
// at the bottom of the component.
const LAYERS = [
  {
    index: '01',
    title: 'AI Analysis',
    tag: 'Authenticity signals',
    body: 'Detect manipulation and synthetic artifacts.',
  },
  {
    index: '02',
    title: 'Cryptographic Engine',
    tag: 'Integrity verification',
    body: 'Hashing, signatures and verification.',
  },
  {
    index: '03',
    title: 'Provenance Store',
    tag: 'Evidence history',
    body: 'Origin, timestamp and verification events.',
  },
  {
    index: '04',
    title: 'Trust Engine',
    tag: 'Risk-aware assessment',
    body: 'Combines measurable trust signals.',
  },
  {
    index: '05',
    title: 'Continuous Verification',
    tag: 'Trust updates',
    body: 'Re-evaluates evidence as content changes.',
    isFinal: true,
  },
];

const MICRO_SEQUENCE = ['AI', 'CRYPTO', 'PROVENANCE', 'TRUST', 'VERIFY'];

function Layer({ layer, index }) {
  return (
    <div
      className={`cloud-trust__layer ${layer.isFinal ? 'cloud-trust__layer--final' : ''}`}
      style={{ '--reveal-delay': `${0.15 + index * 0.12}s`, '--signal-delay': `${index * 0.8}s` }}
    >
      <span className="cloud-trust__layer-node" aria-hidden="true" />
      <div className="cloud-trust__layer-box">
        <div className="cloud-trust__layer-heading">
          <span className="cloud-trust__layer-index">{layer.index}</span>
          <h3 className="cloud-trust__layer-title">{layer.title}</h3>
        </div>
        <p className="cloud-trust__layer-body">{layer.body}</p>
        <span className="cloud-trust__layer-tag">{layer.tag}</span>
      </div>
    </div>
  );
}

function CloudTrustInfrastructure() {
  const [headlineRef, headlineInView] = useInView(0.4);
  const [pipelineRef, pipelineInView] = useInView(0.2);

  return (
    <section className="cloud-trust" id="cloud-trust-infrastructure" aria-labelledby="cloud-trust-heading">
      <div className="cloud-trust__inner">
        <p className="cloud-trust__eyebrow">Cloud Trust Infrastructure</p>

        <div
          ref={headlineRef}
          className={`cloud-trust__headline ${headlineInView ? 'cloud-trust__headline--visible' : ''}`}
        >
          <h2 id="cloud-trust-heading" className="cloud-trust__headline-text">
            <span>Trust Is Built</span>
            <span>Across Layers.</span>
          </h2>
        </div>

        <p className="cloud-trust__intro">
          TrustWeave connects AI analysis, cryptographic integrity, provenance, and risk into a continuous
          verification pipeline.
        </p>

        <div
          ref={pipelineRef}
          className={`cloud-trust__pipeline ${pipelineInView ? 'cloud-trust__pipeline--visible' : ''}`}
        >
          <p className="cloud-trust__entry" aria-hidden="true">
            Content / Verification Request
          </p>

          <div className="cloud-trust__track">
            <span className="cloud-trust__track-line" aria-hidden="true" />
            <span className="cloud-trust__track-signal" aria-hidden="true" />

            {LAYERS.map((layer, i) => (
              <Layer key={layer.index} layer={layer} index={i} />
            ))}
          </div>

          <div className="cloud-trust__micro" aria-hidden="true">
            {MICRO_SEQUENCE.map((label, i) => (
              <span key={label} className="cloud-trust__micro-step">
                {label}
                {i < MICRO_SEQUENCE.length - 1 && <span className="cloud-trust__micro-arrow">&rarr;</span>}
              </span>
            ))}
          </div>

          <p className="cloud-trust__note">
            Architecture concept — TrustWeave&apos;s cloud processing pipeline is designed for continuous
            verification and is not yet deployed.
          </p>
        </div>
      </div>
    </section>
  );
}

export default CloudTrustInfrastructure;