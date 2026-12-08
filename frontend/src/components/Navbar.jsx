import { useEffect, useState } from 'react';
import { useAuth } from '../auth/authContextValue.js';

import { Link } from 'react-router-dom';
import ProfileMenu from './ProfileMenu.jsx';
import BrandMark from './BrandMark.jsx';
import './Navbar.css';

// Each entry scrolls to a section that exists on the landing page.
// IDs must match the <section id="..."> in each component.
const NAV_LINKS = [
  { label: 'Platform', href: '#cloud-trust-infrastructure' },
  { label: 'How It Works', href: '#how-it-works' },
  { label: 'Trust Engine', href: '#trust-engine' },
  { label: 'About', href: '#about' },
];

function Navbar() {
  const { isAuthenticated, isLoading } = useAuth();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => setIsScrolled(window.scrollY > 24);
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const closeMenu = () => setIsMenuOpen(false);

  return (
    <header className={`navbar ${isScrolled ? 'navbar--scrolled' : ''}`}>
      <div className="navbar__inner">
        <a className="navbar__brand" href="#top">
          <BrandMark size={26} />
          TRUSTWEAVE
        </a>

        <nav
          className={`navbar__links ${isMenuOpen ? 'navbar__links--open' : ''}`}
          aria-label="Primary"
        >
          {NAV_LINKS.map((link) => (
            <a key={link.label} className="navbar__link" href={link.href} onClick={closeMenu}>
              {link.label}
            </a>
          ))}
          <Link className="navbar__cta" to="/verify" onClick={closeMenu}>
            Verify Content
          </Link>

          <span className="navbar__divider" aria-hidden="true" />

          <div className="navbar__auth">
  {!isLoading && !isAuthenticated ? (
    <>
      <Link className="navbar__login" to="/login" onClick={closeMenu}>
        Login
      </Link>
      <Link className="navbar__signup" to="/register" onClick={closeMenu}>
        Get Started <span className="navbar__signup-arrow" aria-hidden="true">&rarr;</span>
      </Link>
    </>
  ) : null}
</div>
        </nav>

        {isAuthenticated && (
          <div className="navbar__account">
            <ProfileMenu />
          </div>
        )}

        <button
          className={`navbar__toggle ${isMenuOpen ? 'navbar__toggle--open' : ''}`}
          aria-label={isMenuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={isMenuOpen}
          onClick={() => setIsMenuOpen((open) => !open)}
        >
          <span />
          <span />
          <span />
        </button>
      </div>
    </header>
  );
}

export default Navbar;