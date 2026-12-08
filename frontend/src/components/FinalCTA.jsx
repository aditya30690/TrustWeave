import { Link } from 'react-router-dom';
import { useInView } from '../hooks/useInView';
import './FinalCTA.css';

function FinalCTA() {
  const [contentRef, contentInView] = useInView(0.3);

  return (
    <section
      className="final-cta"
      id="verify-content"
      aria-labelledby="final-cta-heading"
    >
      <span className="final-cta__grid" aria-hidden="true" />

      <div
        ref={contentRef}
        className={`final-cta__inner ${
          contentInView ? 'final-cta__inner--visible' : ''
        }`}
      >
        <div className="final-cta__nodes" aria-hidden="true">
          <span
            className="final-cta__node"
            style={{ '--node-delay': '0s' }}
          />
          <span
            className="final-cta__node"
            style={{ '--node-delay': '0.6s' }}
          />
          <span
            className="final-cta__node"
            style={{ '--node-delay': '1.2s' }}
          />
        </div>

        <p className="final-cta__eyebrow">Ready to Verify?</p>

        <h2 id="final-cta-heading" className="final-cta__headline">
          Make Digital Trust Measurable.
        </h2>

        <p className="final-cta__body">
          Analyze content, verify integrity, trace provenance, and
          understand the evidence behind every trust assessment.
        </p>

        <div className="final-cta__actions">
          <Link
            className="final-cta__button final-cta__button--primary"
            to="/verify"
          >
            Verify Content <span aria-hidden="true">&rarr;</span>
          </Link>

          <a
            className="final-cta__button final-cta__button--secondary"
            href="#trust-engine"
          >
            Explore Trust Engine <span aria-hidden="true">&rarr;</span>
          </a>
        </div>
      </div>
    </section>
  );
}

export default FinalCTA;