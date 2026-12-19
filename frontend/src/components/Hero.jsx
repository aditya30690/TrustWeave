import { Link } from 'react-router-dom';
import PortraitHero from './PortraitHero.jsx';
import './Hero.css';

// The landing visual is a real photograph with a light synthetic overlay (PortraitHero): photorealistic, about 30 kB,
// no WebGL, so it loads fast on phones and needs no separate low-power fallback.

function Hero() {
  return (
    <section className="hero" id="top">

      <div className="hero__scrim" />

      <div className="hero__content">
        <div className="hero__status">
          <span className="hero__status-dot" aria-hidden="true" />
          Trust Engine Online
        </div>

        <p className="hero__eyebrow">
          DIGITAL TRUST INFRASTRUCTURE
        </p>

        <h1 className="hero__title">
          Can You Trust
          <br />
          What You See?
        </h1>

        <p className="hero__description">
          TrustWeave combines AI-powered authenticity analysis,
          cryptographic integrity, and digital provenance to
          establish measurable trust in digital content.
        </p>

        <div className="hero__actions">
          <Link className="hero__primary" to="/verify">
            Verify Content
            <span className="hero__arrow" aria-hidden="true">&rarr;</span>
          </Link>

          <a className="hero__secondary" href="#how-it-works">
            Explore Trust
          </a>
        </div>
      </div>

      <PortraitHero />

      <p className="hero__credit">
        Illustration, not a detection result · Photo: Oliver Dohrn ·{' '}
        <a href="https://www.pexels.com/license/" target="_blank" rel="noopener noreferrer">
          Pexels License
        </a>
      </p>

      <div className="hero__scroll">
        <span>SCROLL TO EXPLORE</span>
        <span className="hero__scroll-line" />
      </div>
    </section>
  );
}

export default Hero;