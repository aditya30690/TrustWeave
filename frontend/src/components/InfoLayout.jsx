import { useTheme } from '../theme/theme';
import AppTopbar from '../features/AppTopbar.jsx';
import { FrameBackground } from '../features/AppFrame.jsx';
import '../features/features.css';
import '../pages/Verify.css'; // shared page shell, colour tokens and nav
import '../pages/InfoPages.css';

// Page frame shared by the Provenance and Security pages. It reuses the
// Verify page shell so these pages match the rest of the app.
export default function InfoLayout({ current, eyebrow, title, lede, children }) {
  const { theme } = useTheme();

  return (
    <div className="verify" data-theme={theme}>
      <FrameBackground />
      <div className="verify__shell">
        <AppTopbar current={current === '/security' ? 'security' : undefined} />

        <section className="verify__hero">
          <p className="verify__eyebrow">{eyebrow}</p>
          <h1 className="verify__title">{title}</h1>
          <p className="verify__lede">{lede}</p>
        </section>

        <main className="info">{children}</main>
      </div>
    </div>
  );
}

// One row of an evidence / protection checklist.
export function StatusRow({ status, title, children }) {
  const tone = { available: 'ok', implemented: 'ok', unchecked: 'warn', unavailable: 'off', missing: 'off' }[status];
  const label = {
    available: 'Available',
    implemented: 'Implemented',
    unchecked: 'Not checked here',
    unavailable: 'Not available',
    missing: 'Not implemented',
  }[status];

  return (
    <li className="info__row">
      <span className={`info__tag info__tag--${tone}`}>{label}</span>
      <div>
        <p className="info__row-title">{title}</p>
        <p className="info__row-text">{children}</p>
      </div>
    </li>
  );
}
