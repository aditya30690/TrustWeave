import { useTheme } from '../theme/theme';
import AppTopbar from './AppTopbar.jsx';
import FeatureIntro from './FeatureIntro.jsx';
import AmbientBackground from '../components/AmbientBackground.jsx';
import RelatedTools from './RelatedTools.jsx';
import '../pages/Verify.css'; // shared .verify tokens, panels and buttons used by every tool
import './features.css';

// Decorative background (flowing waves, particles, atmospheric light; follows the page's data-theme).
export function FrameBackground() {
  return <AmbientBackground />;
}

// Page frame shared by the Verification Hub and the dashboard-style pages.
export default function AppFrame({ current, className = '', children }) {
  const { theme } = useTheme();
  return (
    <div className={`verify tw-page ${className}`.trim()} data-theme={theme}>
      <FrameBackground />
      <div className="verify__shell tw-shell">
        <AppTopbar current={current} />
        {children}
      </div>
    </div>
  );
}

// A verification feature page: introduction, the tool itself, related tools.
export function FeaturePage({ featureKey, children }) {
  return (
    <AppFrame current="verify" className="tw-page--feature">
      <FeatureIntro featureKey={featureKey} />
      <main className="tw-workspace" id="workspace" aria-label="Workspace">
        {children}
      </main>
      <RelatedTools featureKey={featureKey} />
    </AppFrame>
  );
}
