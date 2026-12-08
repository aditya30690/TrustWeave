import { Link } from 'react-router-dom';
import BrandMark from './BrandMark.jsx';
import './LandingFooter.css';

// Landing-page footer: brand, the main routes and an honest scope note. No invented claims.
function LandingFooter() {
  return (
    <footer className="landing-footer">
      <div className="landing-footer__inner">
        <div className="landing-footer__brand">
          <a className="landing-footer__logo" href="#top">
            <BrandMark size={28} />
            TRUSTWEAVE
          </a>
          <p>AI-assisted digital content authenticity verification, with cryptographic integrity and provenance.</p>
        </div>

        <nav className="landing-footer__nav" aria-label="Footer">
          <div>
            <h2>Platform</h2>
            <Link to="/verify">Verification tools</Link>
            <a href="#how-it-works">How it works</a>
            <a href="#trust-engine">Trust Engine</a>
          </div>
          <div>
            <h2>TrustWeave</h2>
            <a href="#about">About</a>
            <Link to="/login">Sign in</Link>
            <Link to="/register">Create account</Link>
          </div>
        </nav>
      </div>
      <div className="landing-footer__bottom">
        <p>Verification results are indicators that support your judgement; they are not a guarantee of authenticity.</p>
        <p>3D character: MakeHuman assets (CC0)</p>
      </div>
    </footer>
  );
}

export default LandingFooter;
