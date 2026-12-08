import { useInView } from '../hooks/useInView';
import './DigitalProvenance.css';

// The evidence chain that feeds into the Trust Record. A vertical
// timeline rather than a radial diagram — keeps the section's height
// driven entirely by its content instead of a reserved empty box.
const CHAIN = [
  { index: '01', label: 'Content' },
  { index: '02', label: 'SHA-256 Fingerprint' },
  { index: '03', label: 'Digital Signature' },
  { index: '04', label: 'Provenance Record' },
  { index: '05', label: 'Verification History' },
];

// Clearly-labeled example values — never presented as a real record.
const RECORD_FIELDS = [
  { label: 'Content ID', value: 'content_8f21c4' },
  { label: 'Hash', value: '9f2a1e...c47bd3' },
  { label: 'Signature', value: 'ECDSA · sig_7d3f2a' },
  { label: 'Timestamp', value: '2026-09-14T10:32Z' },
  { label: 'Verification Event', value: 'Re-verified after edit' },
  { label: 'Status', value: 'Consistent', isStatus: true },
];

function ChainStage({ stage, index }) {
  return (
    <div className="provenance__stage" style={{ '--reveal-delay': `${index * 0.1}s` }}>
      <span className="provenance__stage-node" aria-hidden="true" />
      <span className="provenance__stage-index">{stage.index}</span>
      <span className="provenance__stage-label">{stage.label}</span>
    </div>
  );
}

function RecordField({ field, index }) {
  return (
    <div className="provenance__field" style={{ '--reveal-delay': `${0.3 + index * 0.08}s` }}>
      <span className="provenance__field-label">{field.label}</span>
      {field.isStatus ? (
        <span className="provenance__field-status">
          <span className="provenance__field-status-dot" aria-hidden="true" />
          {field.value}
        </span>
      ) : (
        <span className="provenance__field-value">{field.value}</span>
      )}
    </div>
  );
}

function DigitalProvenance() {
  const [headlineRef, headlineInView] = useInView(0.4);
  const [diagramRef, diagramInView] = useInView(0.15);

  return (
    <section className="provenance" id="digital-provenance" aria-labelledby="provenance-heading">
      <div className="provenance__inner">
        <p className="provenance__eyebrow">Digital Provenance</p>

        <div
          ref={headlineRef}
          className={`provenance__headline ${headlineInView ? 'provenance__headline--visible' : ''}`}
        >
          <h2 id="provenance-heading" className="provenance__headline-text">
            <span>Every Verification</span>
            <span>Leaves Evidence.</span>
          </h2>
        </div>

        <p className="provenance__intro">
          TrustWeave connects content identity, cryptographic integrity, verification events, and
          provenance history into a traceable record.
        </p>

        <div
          ref={diagramRef}
          className={`provenance__diagram ${diagramInView ? 'provenance__diagram--visible' : ''}`}
        >
          <div className="provenance__chain">
            <span className="provenance__chain-line" aria-hidden="true" />
            {CHAIN.map((stage, i) => (
              <ChainStage key={stage.index} stage={stage} index={i} />
            ))}
          </div>

          <div className="provenance__connector" aria-hidden="true">
            <span className="provenance__connector-line" />
            <span className="provenance__connector-arrow">&rarr;</span>
          </div>

          <div className="provenance__record">
            <div className="provenance__record-header">
              <span className="provenance__record-dot" aria-hidden="true" />
              <span className="provenance__record-title">Trust Record</span>
            </div>

            <div className="provenance__record-fields">
              {RECORD_FIELDS.map((field, i) => (
                <RecordField key={field.label} field={field} index={i} />
              ))}
            </div>

            <p className="provenance__record-note">
              Example record shown for illustration — TrustWeave&apos;s cryptographic and provenance
              backend is not yet implemented.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

export default DigitalProvenance;