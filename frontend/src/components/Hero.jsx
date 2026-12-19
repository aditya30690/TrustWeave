import { Link } from 'react-router-dom';
import AvatarHero from './AvatarHero.jsx';
import './Hero.css';

// The landing visual is a textured 3D human (AvatarHero): half natural, half synthetic reconstruction. A still render
// of the same model is shown while it loads and on devices without WebGL.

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

      <AvatarHero />

      <p className="hero__credit">
        Illustration, not a detection result · 3D model: Microsoft Rocketbox ·{' '}
        <a href="https://github.com/microsoft/Microsoft-Rocketbox" target="_blank" rel="noopener noreferrer">
          MIT License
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