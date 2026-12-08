import { Link } from 'react-router-dom';
import BrandMark from '../components/BrandMark.jsx';
import { useTheme } from '../theme/theme';
import { useAuth } from '../auth/authContextValue.js';
import ProfileMenu from '../components/ProfileMenu.jsx';
import ThemeMenu from './ThemeMenu.jsx';
import { FeatureIcon } from './FeatureIcon.jsx';

// Shared top bar for the dashboard, the Verification Hub and every feature page.
// `current` marks the active section: 'dashboard' | 'verify' | 'security'.

const NAV = [
  { key: 'dashboard', label: 'Dashboard', to: '/dashboard', icon: 'dashboard' },
  { key: 'verify', label: 'Verify', to: '/verify', icon: 'hub' },
  { key: 'security', label: 'Security', to: '/security', icon: 'lock' },
];

export default function AppTopbar({ current }) {
  const { preference, setPreference } = useTheme();
  const { status } = useAuth();

  return (
    <header className="tw-top">
      <Link className="tw-top__brand" to="/" aria-label="TrustWeave home">
        <BrandMark size={30} />
        <span className="tw-top__name">TrustWeave</span>
      </Link>

      <nav className="tw-top__nav" aria-label="Main">
        {NAV.map((item) => (
          <Link
            key={item.key}
            className={`tw-top__link${current === item.key ? ' is-current' : ''}`}
            to={item.to}
            aria-current={current === item.key ? 'page' : undefined}
          >
            <FeatureIcon name={item.icon} size={17} />
            <span>{item.label}</span>
          </Link>
        ))}
      </nav>

      <div className="tw-top__tools">
        <ThemeMenu preference={preference} onChange={setPreference} />
        {status === 'anonymous' ? (
          <Link className="tw-top__login" to="/login">
            Log in
          </Link>
        ) : (
          <ProfileMenu />
        )}
      </div>
    </header>
  );
}
