import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { THEME_PREFERENCES, useTheme } from '../theme/theme';
import { useAuth } from '../auth/authContextValue.js';
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from '../api/auth';
import './Verify.css'; // shared page shell, tokens and buttons
import './Settings.css';
import { useSavedHistory } from '../hooks/useSavedHistory';
import { getAvatar } from '../utils/avatarStorage.js';
import {
  getDashboardPreferences,
  saveDashboardPreferences,
} from '../utils/dashboardPreferences.js';
import AppTopbar from '../features/AppTopbar.jsx';
import '../features/features.css';

// Settings (/settings): Appearance, Notifications, Privacy and Dashboard preferences.
//
// - My Profile holds personal information (name, email). The Security Center will hold passwords, passkeys, recovery
//   and active sessions, so none of those appear here.
// - The one working control is the colour theme: it calls the same setPreference() as the Dashboard theme menu.
// - Every other option is marked "Not available yet" and has no control, so nothing on this page pretends to work.
// - Who is signed in comes from the shared sign-in state (useAuth, filled by GET /api/auth/me).

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: 'appearance' },
  { id: 'notifications', label: 'Notifications', icon: 'bell' },
  { id: 'privacy', label: 'Privacy', icon: 'eye' },
  { id: 'dashboard', label: 'Dashboard', icon: 'grid' },
];

const THEME_OPTIONS = {
  light: { label: 'Light', icon: 'sun', hint: 'Bright surfaces' },
  dark: { label: 'Dark', icon: 'moon', hint: 'Easy on the eyes' },
  system: { label: 'System', icon: 'monitor', hint: 'Matches your device' },
};
const THEME_VALUES = (Array.isArray(THEME_PREFERENCES) ? THEME_PREFERENCES : Object.keys(THEME_OPTIONS)).filter(
  (value) => THEME_OPTIONS[value],
);

// Same rule as My Profile and the profile menu: only a web address is used as a photo (https, http, or a path on this
// site). The backend does not send avatar_url yet, so for now the default icon is what appears.
function photoOf(user) {
  const url = user && typeof user.avatar_url === 'string' ? user.avatar_url.trim() : '';
  return /^(https?:\/\/|\/(?!\/))/i.test(url) ? url : '';
}

const ICONS = {
  appearance: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
    </>
  ),
  bell: (
    <>
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9Z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="2" />
      <rect x="13" y="3" width="8" height="5" rx="2" />
      <rect x="13" y="10" width="8" height="11" rx="2" />
      <rect x="3" y="13" width="8" height="8" rx="2" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" />,
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  check: <path d="m5 12 5 5 9-10" />,
  user: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" />
    </>
  ),
};

function Icon({ name, size = 18 }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}

// The user's photo in the same circle, or the default user icon when there is no photo or it fails to load.
function IdentityAvatar({ url }) {
  const [failedUrl, setFailedUrl] = useState(null); // a new photo address clears the failure by itself
  const failed = failedUrl !== null && failedUrl === url;

  return (
    <span className="settings__avatar" aria-hidden="true">
      {url && !failed ? (
        <img
          src={url}
          alt=""
          onError={() => setFailedUrl(url)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }}
        />
      ) : (
        <Icon name="user" size={22} />
      )}
    </span>
  );
}

function Header() {
  return <AppTopbar />;
}

// A small status label: "ok" (working / always on), "off" (not available yet).
function Chip({ tone, children }) {
  return (
    <span className={`settings__chip settings__chip--${tone}`}>
      <span className="settings__chip-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

function Card({ id, icon, title, lede, children }) {
  return (
    <section className="settings__card" id={id} aria-labelledby={`${id}-title`}>
      <header className="settings__card-head">
        <span className="settings__tile" aria-hidden="true"><Icon name={icon} size={20} /></span>
        <div>
          <h2 className="settings__card-title" id={`${id}-title`}>{title}</h2>
          <p className="settings__card-lede">{lede}</p>
        </div>
      </header>
      {children}
    </section>
  );
}

function Row({ title, text, chip }) {
  return (
    <li className="settings__row">
      <div className="settings__row-text">
        <p className="settings__row-title">{title}</p>
        <p className="settings__row-desc">{text}</p>
      </div>
      {chip}
    </li>
  );
}

// Event-handler helper (kept outside the component so the clock is clearly not read during render).
const timeAfter = (ms) => Date.now() + ms;

export default function Settings() {
  const { theme, preference, setPreference } = useTheme();
  const { status, user, error, refresh } = useAuth();
  const [history, refreshHistory] = useSavedHistory();
  const [dashboardPreferences, setDashboardPreferences] = useState(
  getDashboardPreferences
);

useEffect(() => {
  const syncPreferences = () => {
    setDashboardPreferences(getDashboardPreferences());
  };

  window.addEventListener(
    'trustweave-dashboard-preferences-updated',
    syncPreferences
  );

  return () => {
    window.removeEventListener(
      'trustweave-dashboard-preferences-updated',
      syncPreferences
    );
  };
}, []);

  const authed = status === 'authenticated' && Boolean(user);
  const [active, setActive] = useState(SECTIONS[0].id);
  const [notificationPreferences, setNotificationPreferences] = useState({
  notify_verification_activity: false,
  notify_product_announcements: false,
  notify_weekly_summary: false,
});

const [notificationsLoading, setNotificationsLoading] = useState(true);
const [notificationsSaving, setNotificationsSaving] = useState(false);
const [notificationsMessage, setNotificationsMessage] = useState('');
const [savedAvatar, setSavedAvatar] = useState('');

useEffect(() => {
  if (!authed) return undefined; // nothing to load; the loading row is only shown to signed-in users

  let cancelled = false;

  async function loadNotificationPreferences() {
    setNotificationsLoading(true);
    setNotificationsMessage('');

    const result = await getNotificationPreferences();

    if (cancelled) return;

    if (result.ok) {
      setNotificationPreferences((current) => ({
        ...current,
        ...result.data,
      }));
    } else {
      setNotificationsMessage('Could not load notification preferences.');
    }

    setNotificationsLoading(false);
  }

  loadNotificationPreferences();

  return () => {
    cancelled = true;
  };
}, [authed]);

useEffect(() => {
  let active = true;
  let objectUrl = '';

  const loadAvatar = async () => {
    try {
      const file = await getAvatar();
      if (!active) return;

      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = file ? URL.createObjectURL(file) : '';
      setSavedAvatar(objectUrl);
    } catch (error) {
      console.error('Unable to load saved profile photo:', error);
    }
  };

  loadAvatar();
  window.addEventListener('trustweave-avatar-updated', loadAvatar);

  return () => {
    active = false;
    window.removeEventListener('trustweave-avatar-updated', loadAvatar);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };
}, []);
  const lockUntil = useRef(0); // after a click on a section link, scrolling must not change the highlight for a moment

  const name = user && typeof user.name === 'string' && user.name.trim() ? user.name.trim() : 'Your account';
  const email = user && typeof user.email === 'string' && user.email ? user.email : '';
  // Only shown when the backend sends it (a boolean on the user, if present).
  const verified = user && typeof user.is_email_verified === 'boolean' ? user.is_email_verified : null;

  const themeLabel = theme === 'light' ? 'Light' : theme === 'dark' ? 'Dark' : 'Not available';
  const canSetTheme = typeof setPreference === 'function';
  const handleDownloadData = () => {
  const exportData = {
    application: 'TrustWeave',
    exportDate: new Date().toISOString(),
    account: {
      name: user?.name ?? null,
      email: user?.email ?? null,
      emailVerified: user?.is_email_verified ?? null,
    },
    verificationHistory: history.items,
  };

  const blob = new Blob(
    [JSON.stringify(exportData, null, 2)],
    { type: 'application/json' }
  );

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = 'trustweave-my-data.json';
  document.body.appendChild(link);
  link.click();
  link.remove();

  URL.revokeObjectURL(url);
};

  const handleRecentLimitChange = (event) => {
    const updated = {
      ...dashboardPreferences,
      recentVerificationsLimit: Number(event.target.value),
    };

    setDashboardPreferences(updated);
    saveDashboardPreferences(updated);
  };

  const handleQuickActionToggle = (key) => {
    const current = dashboardPreferences.visibleQuickActions;

    const updated = {
      ...dashboardPreferences,
      visibleQuickActions: current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key],
    };

    setDashboardPreferences(updated);
    saveDashboardPreferences(updated);
  };
  const handleNotificationToggle = async (key, checked) => {
  const previous = notificationPreferences;

  const updated = {
    ...previous,
    [key]: checked,
  };

  setNotificationPreferences(updated);
  setNotificationsSaving(true);
  setNotificationsMessage('');

  const result = await updateNotificationPreferences(updated);

  if (result.ok) {
    setNotificationPreferences((current) => ({
      ...current,
      ...result.data,
    }));
    setNotificationsMessage('Notification preferences saved.');
  } else {
    setNotificationPreferences(previous);
    setNotificationsMessage('Could not save preferences. Please try again.');
  }

  setNotificationsSaving(false);
};

  // Highlight the section being read. Without IntersectionObserver the first section simply stays highlighted.
  useEffect(() => {
    if (!authed) return undefined;

    const lastId = SECTIONS[SECTIONS.length - 1].id;
    // At the very bottom the last cards cannot reach the top of the screen, so the last section counts as current.
    const atBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    const onScroll = () => {
      if (Date.now() < lockUntil.current) return;
      if (atBottom()) setActive(lastId);
    };
    window.addEventListener('scroll', onScroll, { passive: true });

    let observer = null;
    if (typeof IntersectionObserver !== 'undefined') {
      const inBand = new Map();
      observer = new IntersectionObserver(
        (entries) => {
          if (Date.now() < lockUntil.current) return;
          entries.forEach((entry) => inBand.set(entry.target.id, entry.isIntersecting));
          if (atBottom()) {
            setActive(lastId);
            return;
          }
          const current = SECTIONS.find((section) => inBand.get(section.id));
          if (current) setActive(current.id);
        },
        { rootMargin: '-20% 0px -60% 0px' },
      );
      SECTIONS.forEach((section) => {
        const element = document.getElementById(section.id);
        if (element) observer.observe(element);
      });
    }

    return () => {
      window.removeEventListener('scroll', onScroll);
      if (observer) observer.disconnect();
    };
  }, [authed]);

  // On a narrow screen the section links scroll sideways: keep the highlighted one in view.
  useEffect(() => {
    const link = document.querySelector('.settings__navlink.is-active');
    const nav = link && link.parentElement;
    if (nav && nav.scrollWidth > nav.clientWidth && typeof nav.scrollTo === 'function') {
      nav.scrollTo({ left: link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2, behavior: 'smooth' });
    }
  }, [active]);

  const goTo = (event, id) => {
    const element = document.getElementById(id);
    if (!element) return; // the plain #link still works
    event.preventDefault();
    setActive(id);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    lockUntil.current = timeAfter(reduce ? 150 : 1000);
    element.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <div className="verify settings-page" data-theme={theme}>
      <div className="verify__shell">
        <Header />

        <section className="verify__hero">
          <h1 className="verify__title">Settings</h1>
          <p className="verify__lede">
            Appearance, notifications, privacy and dashboard preferences. Options that are not built yet are marked as such.
          </p>
        </section>

        {status === 'loading' && (
          <p className="verify__message verify__message--info" role="status">Loading your settings…</p>
        )}

        {status === 'anonymous' && (
          <div className="verify__message verify__message--info" role="status">
            <p className="settings__state-title">Log in to see your settings</p>
            <p>Settings are private to your account.</p>
            <Link className="verify__btn verify__btn--primary" to="/login">Log in</Link>
          </div>
        )}

        {(status === 'error' || (status !== 'loading' && status !== 'anonymous' && !user)) && (
          <div className="verify__message verify__message--error" role="alert">
            <p className="settings__state-title">Your settings could not be loaded</p>
            <p>{error || 'The TrustWeave server did not answer. Check that the backend is running.'}</p>
            <button type="button" className="verify__btn" onClick={refresh}>Try again</button>
          </div>
        )}

        {authed && (
          <>
            {error && (
              <p className="verify__message verify__message--warn" role="status">
                Your details could not be refreshed just now, so the last known details are shown. {error}
              </p>
            )}

            <div className="settings__layout">
              <aside className="settings__side">
                <div className="settings__who">
                  <IdentityAvatar url={savedAvatar || photoOf(user)} />
                  <div className="settings__who-text">
                    <p className="settings__who-name">{name}</p>
                    {email && <p className="settings__who-email">{email}</p>}
                    {verified !== null && (
                      <Chip tone={verified ? 'ok' : 'off'}>{verified ? 'Email verified' : 'Email not verified'}</Chip>
                    )}
                  </div>
                  <Link className="settings__who-link" to="/profile">My Profile</Link>
                </div>

                <nav className="settings__nav" aria-label="Settings sections">
                  {SECTIONS.map((section) => (
                    <a
                      key={section.id}
                      className={`settings__navlink${active === section.id ? ' is-active' : ''}`}
                      href={`#${section.id}`}
                      aria-current={active === section.id ? 'true' : undefined}
                      onClick={(event) => goTo(event, section.id)}
                    >
                      <Icon name={section.icon} size={18} />
                      <span>{section.label}</span>
                    </a>
                  ))}
                </nav>

                <p className="settings__side-note">
                  Your name and email are on My Profile. Passkeys, two-factor authentication, recovery codes and active
                  sessions are in the <Link to="/security#sc-passkeys">Security Center</Link>.
                </p>
              </aside>

              <div className="settings__content">
                <Card id="appearance" icon="appearance" title="Appearance" lede="How TrustWeave looks on this device.">
                  <fieldset className="settings__themes" disabled={!canSetTheme}>
                    <legend className="settings__sr">Colour theme</legend>
                    {THEME_VALUES.map((value) => {
                      const option = THEME_OPTIONS[value];
                      return (
                        <label key={value} className="settings__theme">
                          <input
                            type="radio"
                            name="settings-theme"
                            value={value}
                            checked={preference === value}
                            onChange={() => setPreference(value)}
                          />
                          <span className={`settings__theme-body settings__theme-body--${value}`}>
                            <span className="settings__theme-preview" aria-hidden="true" />
                            <span className="settings__theme-name"><Icon name={option.icon} size={16} />{option.label}</span>
                            <span className="settings__theme-hint">{option.hint}</span>
                            <span className="settings__theme-check" aria-hidden="true"><Icon name="check" size={13} /></span>
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                  <ul className="settings__rows">
                    <Row
                      title="Showing now"
                      text="System follows the light or dark setting of your device."
                      chip={<Chip tone="ok">{themeLabel}</Chip>}
                    />
                  </ul>
                </Card>

                <Card id="notifications" icon="bell" title="Notifications" lede="What TrustWeave may email you about.">
                  <ul className="settings__rows">
                    <Row
                      title="Account emails"
                      text="Verification and password-reset links are always sent, so you can use your account."
                      chip={<Chip tone="ok">Always sent</Chip>}
                    />
                    {authed && notificationsLoading ? (
  <li className="settings__row">Loading notification preferences...</li>
) : (
  <>
    {[
      {
        key: 'notify_verification_activity',
        title: 'Verification activity',
        text: 'Receive emails about your verification activity.',
      },
      {
        key: 'notify_product_announcements',
        title: 'Product announcements',
        text: 'Receive updates about new TrustWeave features.',
      },
      {
        key: 'notify_weekly_summary',
        title: 'Weekly summary',
        text: 'Receive a weekly summary of your activity.',
      },
    ].map((item) => (
      <li className="settings__row" key={item.key}>
        <div className="settings__row-text">
          <p className="settings__row-title">{item.title}</p>
          <p className="settings__row-desc">{item.text}</p>
        </div>

        <input
          type="checkbox"
          checked={Boolean(notificationPreferences[item.key])}
          disabled={notificationsSaving}
          onChange={(event) =>
            handleNotificationToggle(item.key, event.target.checked)
          }
          aria-label={item.title}
        />
      </li>
    ))}
  </>
)}

{notificationsMessage && (
  <li className="settings__row" role="status">
    {notificationsMessage}
  </li>
)}
                  </ul>
                </Card>

               <Card
  id="privacy"
  icon="eye"
  title="Privacy"
  lede="Control the data kept for your account."
>
  <div className="settings__history">
    <div className="settings__row">
      <div className="settings__row-text">
        <p className="settings__row-title">Saved history</p>
        <p className="settings__row-desc">
          Your saved fingerprints and comparison reports.
        </p>
      </div>

      <button
        type="button"
        className="verify__btn verify__btn--small"
        onClick={refreshHistory}
        disabled={history.status === 'loading'}
      >
        {history.status === 'loading' ? 'Loading…' : 'Refresh'}
      </button>
    </div>

    {history.status === 'loading' && (
      <p role="status">Loading your saved records…</p>
    )}

    {history.status === 'loggedout' && (
      <p role="status">Please log in to view your saved history.</p>
    )}

    {history.status === 'error' && (
      <p role="alert">Could not load saved history. Please try again.</p>
    )}

    {history.status === 'empty' && (
      <p>No saved verification records yet. Your future saved records will appear here.</p>
    )}

    {history.status === 'ready' && (
      <>
        <p>
          {history.items.length} saved record
          {history.items.length === 1 ? '' : 's'}
        </p>

        <ul className="settings__rows">
          {history.items.map((item) => (
            <li className="settings__row" key={item.id}>
              <div className="settings__row-text">
                <p className="settings__row-title">{item.filename}</p>
                <p className="settings__row-desc">
                  {item.kind.replace('_', ' ')}
                  {' · '}
                  Record ID: {item.id}
                </p>
              </div>
              <Chip tone="ok">Saved</Chip>
            </li>
          ))}
        </ul>
      </>
    )}

    {!history.comparisonsAvailable && (
      <p>Some comparison reports could not be loaded.</p>
    )}

        {!history.imageReportsAvailable && (
      <p>Some image reports could not be loaded.</p>
    )}

    <div className="settings__row">
      <div className="settings__row-text">
        <p className="settings__row-title">Download my data</p>
        <p className="settings__row-desc">
          Download your account details and saved verification history as a JSON file.
        </p>
      </div>

      <button
        type="button"
        className="verify__btn verify__btn--small"
        onClick={handleDownloadData}
        disabled={history.status !== 'ready' && history.status !== 'empty'}
      >
        Download JSON
      </button>
    </div>
  </div>
</Card>

                <Card id="dashboard" icon="grid" title="Dashboard" lede="What the Dashboard shows you.">
                  <ul className="settings__rows">
                    <li className="settings__row">
  <div className="settings__row-text">
    <p className="settings__row-title">Recent verifications</p>
    <p className="settings__row-desc">
      Choose how many recent results the Dashboard lists.
    </p>
  </div>

  <select
    value={dashboardPreferences.recentVerificationsLimit}
    onChange={handleRecentLimitChange}
    aria-label="Number of recent verifications"
  >
    <option value={5}>5 items</option>
    <option value={10}>10 items</option>
    <option value={20}>20 items</option>
  </select>
</li>
                    <li className="settings__row">
  <div className="settings__row-text">
    <p className="settings__row-title">Quick actions</p>
    <p className="settings__row-desc">
      Choose which shortcuts appear on the Dashboard.
    </p>

    <div className="settings__quick-options">
      {[
        { key: 'verify', label: 'Verify Content' },
        { key: 'history', label: 'View History' },
        { key: 'provenance', label: 'Provenance' },
        { key: 'security', label: 'Security' },
      ].map((action) => (
        <label key={action.key}>
          <input
            type="checkbox"
            checked={dashboardPreferences.visibleQuickActions.includes(action.key)}
            onChange={() => handleQuickActionToggle(action.key)}
          />
          {action.label}
        </label>
      ))}
    </div>
  </div>
</li>
                  </ul>
                </Card>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
