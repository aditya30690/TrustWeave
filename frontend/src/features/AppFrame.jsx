import { useTheme } from '../theme/theme';
import AppTopbar from './AppTopbar.jsx';
import FeatureIntro from './FeatureIntro.jsx';
import RelatedTools from './RelatedTools.jsx';
import '../pages/Verify.css'; // shared .verify tokens, panels and buttons used by every tool
import './features.css';

// Decorative background layers (colours from the --v-* theme tokens; static when reduced motion is preferred).
export function FrameBackground() {
  return (
    <div className="verify__bg" aria-hidden="true">
      <div className="verify__blob verify__blob--a" />
      <div className="verify__blob verify__blob--b" />
      <div className="verify__blob verify__blob--c" />
      <div className="verify__ambient" />
      <div className="verify__gridlines" />
    </div>
  );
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
