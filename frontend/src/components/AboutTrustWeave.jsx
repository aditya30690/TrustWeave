import { Link } from 'react-router-dom';
import { useInView } from '../hooks/useInView';
import './AboutTrustWeave.css';

// About Us. Deliberately factual: no invented customers, certifications, numbers or accuracy claims.

const PILLARS = [
  {
    key: 'mission',
    title: 'Our Mission',
    body: 'Empowering users to make informed decisions about the digital content they encounter.',
    icon: ['M12 3v3', 'M12 18v3', 'M3 12h3', 'M18 12h3', 'M12 8a4 4 0 100 8 4 4 0 000-8z'],
  },
  {
    key: 'technology',
    title: 'Our Technology',
    body: 'Combining AI detection, cryptographic integrity, digital signatures, provenance and forensic analysis.',
    icon: ['M5 7h14v10H5z', 'M9 7V4', 'M15 7V4', 'M9 20v-3', 'M15 20v-3', 'M9 11h6v2H9z'],
  },
  {
    key: 'why',
    title: 'Why TrustWeave',
    body: 'Providing multiple independent verification signals within one integrated platform.',
    icon: ['M4 6h7v5H4z', 'M13 6h7v5h-7z', 'M8.5 13h7v5h-7z', 'M7.5 11v2', 'M16.5 11v2'],
  },
  {
    key: 'responsible',
    title: 'Responsible AI',
    body: 'Presenting transparent results, model disagreements and limitations without claiming guaranteed authenticity.',
    icon: ['M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6l7-3z', 'M9 12l2 2 4-4'],
  },
];

const REVEAL = { threshold: 0.12 }; // stable object: useInView re-subscribes when its options change

function PillarIcon({ paths }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function AboutTrustWeave() {
  const [introRef, introVisible] = useInView(REVEAL);
  const [gridRef, gridVisible] = useInView(REVEAL);
  const [detailRef, detailVisible] = useInView(REVEAL);

  return (
    <section className="about" id="about" aria-labelledby="about-title">
      <div className="about__inner">
        <div ref={introRef} className={`about__intro${introVisible ? ' is-visible' : ''}`}>
          <p className="about__eyebrow">About TrustWeave</p>
          <h2 id="about-title" className="about__title">
            Building Trust in a <span>Digital World</span>
          </h2>
          <div className="about__lead">
            <p>
              TrustWeave is an AI-powered digital content authenticity verification platform designed to help
              individuals and organisations evaluate the reliability of digital information.
            </p>
            <p>
              By combining artificial intelligence, cryptographic verification and explainable forensic analysis,
              TrustWeave helps users identify potential manipulation across images, videos, audio and digital
              documents.
            </p>
            <p className="about__mission">
              Our mission is to make digital verification more accessible, transparent and understandable.
            </p>
          </div>
        </div>

        <ul ref={gridRef} className={`about__pillars${gridVisible ? ' is-visible' : ''}`}>
          {PILLARS.map((pillar, index) => (
            <li key={pillar.key} className="about__pillar" style={{ '--delay': `${index * 90}ms` }}>
              <span className="about__pillar-icon">
                <PillarIcon paths={pillar.icon} />
              </span>
              <h3 className="about__pillar-title">{pillar.title}</h3>
              <p className="about__pillar-body">{pillar.body}</p>
            </li>
          ))}
        </ul>

        <div ref={detailRef} className={`about__details${detailVisible ? ' is-visible' : ''}`}>
          <article className="about__detail">
            <h3>The problem</h3>
            <p>
              Generative AI makes convincing synthetic images, video and voices easy to produce, and edited files can
              look identical to their originals. A single visual check is no longer enough to decide whether content
              can be relied upon.
            </p>
          </article>
          <article className="about__detail">
            <h3>Purpose and vision</h3>
            <p>
              TrustWeave brings independent signals together in one place: AI analysis, file fingerprints, digital
              signatures and provenance records. Each signal is explained, so people can understand why a result looks
              the way it does instead of trusting a single score.
            </p>
          </article>
          <article className="about__detail">
            <h3>Academic background</h3>
            <p>
              TrustWeave is developed as an M.Tech research project on digital content authenticity. It applies
              published detection research and standard cryptography, and reports its results as evidence with stated
              limitations, never as a guarantee.
            </p>
          </article>
        </div>

        <div className="about__cta">
          <Link className="about__cta-primary" to="/verify">
            Explore the verification tools
            <span aria-hidden="true">&rarr;</span>
          </Link>
          <p className="about__cta-note">Results are indicators to support your judgement, not proof of authenticity.</p>
        </div>
      </div>
    </section>
  );
}

export default AboutTrustWeave;
