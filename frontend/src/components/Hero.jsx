import { lazy, Suspense } from 'react';
import { Link } from 'react-router-dom';
import { ErrorBoundary } from '../features/ErrorBoundary.jsx';
import { HEAD_FALLBACK_URL } from './headModelAsset.js';
import './Hero.css';
import './TrustFabric.css';

// The 3D scene (three.js, React Three Fiber, the head model) is a separate chunk: the hero text and buttons render
// at once, and the scene appears as soon as its code has loaded. Visitors who asked their browser to save data get
// the static picture of the same character instead of downloading the 3D scene.
const TrustFabric = lazy(() => import('./TrustFabric'));

const SAVE_DATA = typeof navigator !== 'undefined' && Boolean(navigator.connection?.saveData);

const STATIC_SCENE = (
  <div className="trust-fabric" aria-hidden="true">
    <img className="trust-fabric__fallback" src={HEAD_FALLBACK_URL} alt="" decoding="async" />
  </div>
);

function HeroScene() {
  if (SAVE_DATA) return STATIC_SCENE;
  return (
    <ErrorBoundary name="Landing 3D scene loader" fallback={STATIC_SCENE}>
      <Suspense fallback={<div className="trust-fabric" aria-hidden="true" />}>
        <TrustFabric />
      </Suspense>
    </ErrorBoundary>
  );
}

function Hero() {
  return (
    <section className="hero" id="top">
      <HeroScene />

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

      {/* The 3D character is an illustration: one head, its left half shown as authentic and its right half
          rendered as a synthetic reconstruction. It is not a live detection result. */}
      <div className="hero__identity-labels" aria-hidden="true">
        <span className="hero__label hero__label--original">
          <span className="hero__label-dot hero__label-dot--original" />
          Left half · Authentic human
        </span>

        <span className="hero__label hero__label--deepfake">
          <span className="hero__label-dot hero__label-dot--deepfake" />
          Right half · Synthetic reconstruction
        </span>

        <span className="hero__label-note">Illustration · not a live detection result</span>
      </div>

      <p className="hero__credit">
        3D character: MakeHuman ·{' '}
        <a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener noreferrer">
          CC0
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