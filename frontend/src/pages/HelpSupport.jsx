import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTheme } from '../theme/theme';
import './Verify.css'; // shared page shell, tokens and buttons
import './HelpSupport.css';
import AppTopbar from '../features/AppTopbar.jsx';
import '../features/features.css';

// Help & Support: the page layout only, with no backend yet.
//
// - The search box and the category cards work on the help topics listed below (in the browser, nothing is sent).
// - The answers only state what TrustWeave does today.
// - Contact Support, Report Technical Issue and the live status checks do not exist yet, so they are shown as
//   "Not available yet" / "Not checked" rather than as working links or green lights.

const CATEGORIES = [
  { id: 'getting-started', title: 'Getting Started', icon: 'rocket', text: 'Create an account and fingerprint your first file.' },
  { id: 'verification', title: 'Verification Help', icon: 'shield', text: 'Fingerprints, AI detection, reports and what results mean.' },
  { id: 'account', title: 'Account & Security', icon: 'lock', text: 'Passkeys, two-factor sign-in, sessions and password resets.' },
  { id: 'contact', title: 'Contact Support', icon: 'chat', text: 'Can’t find an answer? See how to reach us.' },
];

const TOPICS = [
  {
    id: 'fingerprint-file',
    category: 'getting-started',
    q: 'How do I fingerprint a file?',
    a: 'Open the Verify page and select a file. TrustWeave calculates its SHA-256 fingerprint. If you are logged in, the result is saved to your account so you can find it again later.',
  },
  {
    id: 'what-is-saved',
    category: 'getting-started',
    q: 'What does TrustWeave save to my account?',
    a: 'Only details about the file: its name, type, size, SHA-256 fingerprint and the time. The file itself is not kept. Your saved records are listed on the Dashboard.',
  },
  {
    id: 'identical-bytes',
    category: 'verification',
    q: 'What does “Identical bytes” mean?',
    a: 'The two files are exactly the same, byte for byte. It does not tell you who created the file or whether what it says is true.',
  },
  {
    id: 'prove-genuine',
    category: 'verification',
    q: 'Can TrustWeave prove a file is genuine?',
    a: 'No. A fingerprint comparison shows whether a file is unchanged compared with a record you saved. It cannot show who made the file or whether its content is true. Image similarity figures are estimates, not proof.',
  },
  {
    id: 'verification-email',
    category: 'account',
    q: 'I did not receive my verification email.',
    a: 'Check your spam folder first. You can ask for a new verification link. Only the newest link works, and each link expires after 30 minutes.',
  },
  {
    id: 'reset-link',
    category: 'account',
    q: 'I forgot my passphrase, or my reset link does not work.',
    a: 'On the Login page choose “Forgot passphrase?” and enter your email. Reset links expire after 15 minutes and can be used only once; only the newest link works. After a reset you are signed out everywhere and need to log in again.',
    link: { to: '/forgot-password', label: 'Reset my passphrase' },
  },
  {
    id: 'passkey-setup',
    category: 'account',
    q: 'How do I sign in with my fingerprint (passkey)?',
    a: '1. Log in with your email and passphrase. 2. Open Security (top bar or profile menu) and go to Passkeys. 3. Choose “Use this device (fingerprint, face or PIN)” and approve with Windows Hello, Touch ID, Face ID or your Android screen lock. 4. Sign out, then on the Login page choose “Sign in with Passkey” and touch the fingerprint sensor. New accounts also see “Set up a passkey on this device” on the Dashboard. Your fingerprint never leaves your device; TrustWeave stores only the passkey’s public key.',
    link: { to: '/security#sc-passkeys', label: 'Open Passkeys' },
  },
  {
    id: 'passkey-windows-hello',
    category: 'account',
    q: 'Windows only offers “iPhone, iPad or Android device” or “Security key”.',
    a: 'That means this laptop has no TrustWeave passkey for this website yet, or Windows Hello is not set up. Passkeys only work on the website where they were made, so one created on a local test copy (localhost) cannot be used here. Set up Windows Hello in Windows Settings → Accounts → Sign-in options (Fingerprint or PIN), log in with your passphrase, then add a passkey with “Use this device” on the Security page.',
    link: { to: '/security#sc-passkeys', label: 'Add a passkey' },
  },
  {
    id: 'passkey-remove',
    category: 'account',
    q: 'How do I remove a passkey?',
    a: 'Open Security → Passkeys and choose Remove next to the passkey. Your passphrase sign-in keeps working, and you can add a passkey again at any time.',
    link: { to: '/security#sc-passkeys', label: 'Manage passkeys' },
  },
  {
    id: 'two-factor',
    category: 'account',
    q: 'How do I turn on two-factor authentication?',
    a: 'Open Security → Two-factor authentication and choose to set it up. Scan the QR code with an authenticator app (for example Google Authenticator, Microsoft Authenticator or Authy) and enter the 6-digit code. You then get 10 recovery codes, shown only once: save them somewhere safe. Each recovery code works once if you lose your phone.',
    link: { to: '/security#sc-2fa', label: 'Open two-factor settings' },
  },
  {
    id: 'sessions',
    category: 'account',
    q: 'How do I see where I am signed in, or sign out other devices?',
    a: 'Open Security → Active sessions. You can sign out one session, all other sessions, or everywhere. Sessions end automatically after 7 days. Recent security activity (the last 50 events) is listed just below.',
    link: { to: '/security#sc-sessions', label: 'Open sessions' },
  },
  {
    id: 'profile-photo',
    category: 'account',
    q: 'How do I change my profile photo or passphrase?',
    a: 'Open My Profile from the profile menu. You can upload, change or remove your photo (up to 5 MB) and change your passphrase there. Changing the passphrase signs you out everywhere.',
    link: { to: '/profile', label: 'Open My Profile' },
  },
  {
    id: 'ai-detection',
    category: 'verification',
    q: 'How do the AI detection tools work?',
    a: 'AI Image Detection runs three models (Detectra-OpenFake, Smaug and UnivFD) that vote, and checks C2PA content credentials. AI Video Detection checks sampled frames with the same models, plus the optional DeepGuard model. VoiceGuard uses the AASIST model to label audio BONAFIDE or SPOOF. Scores and labels are indicators to weigh, not proof. A model can be briefly unavailable while the server is busy; try again later.',
    link: { to: '/verify', label: 'Open the Verification Hub' },
  },
  {
    id: 'reports',
    category: 'verification',
    q: 'Can I download a report?',
    a: 'Yes. Digital Provenance, Digital Signature, Risk Assessment and Smart Photo Comparison offer PDF reports, and Digital Signature also gives a JSON receipt. Your saved results are listed on the Dashboard.',
  },
  {
    id: 'try-later',
    category: 'account',
    q: 'Why am I asked to try logging in later?',
    a: 'After several failed login attempts, signing in is paused for a while (up to 15 minutes) to protect accounts. Wait, then try again, or reset your password if you have forgotten it.',
  },
  {
    id: 'change-name',
    category: 'account',
    q: 'How do I change my name?',
    a: 'Open My Profile and choose Edit Profile. Your email address is read-only.',
  },
];

const STATUS_ROWS = [
  { name: 'Verification service', text: 'File fingerprints and comparisons' },
  { name: 'Sign-in', text: 'Login and sessions' },
  { name: 'Email delivery', text: 'Verification and password-reset emails' },
];

const ICONS = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  rocket: (
    <>
      <path d="M5 15c-1 1-1.5 4-1.5 4s3-.5 4-1.5" />
      <path d="M14 4c3.5-.5 6 0 6 0s.5 2.5 0 6c-1 3-4 5.5-7 6.5L8 11.5C9 8 11 5 14 4Z" />
      <circle cx="15" cy="9" r="1.4" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6l-7-3Z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  chat: <path d="M4 5h16v11H9l-5 4Z" />,
  chevron: <path d="m7 10 5 5 5-5" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  bug: (
    <>
      <rect x="8" y="8" width="8" height="11" rx="4" />
      <path d="M9 8a3 3 0 0 1 6 0M4 13h4M16 13h4M5 19l3-2M19 19l-3-2M5 7l3 2M19 7l-3 2" />
    </>
  ),
  pulse: <path d="M3 12h4l2-6 4 12 2-6h6" />,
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

function Header() {
  return <AppTopbar />;
}

// A small status label: "ok" (working) or "off" (not available / not checked).
function Chip({ tone = 'off', children }) {
  return (
    <span className={`help__chip help__chip--${tone}`}>
      <span className="help__chip-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

function scrollToId(id) {
  const element = document.getElementById(id);
  if (!element) return;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

export default function HelpSupport() {
  const { theme } = useTheme();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(null);
  const searchInput = useRef(null);

  const needle = query.trim().toLowerCase();
  const topics = TOPICS.filter((topic) => {
    if (category && topic.category !== category) return false;
    return !needle || `${topic.q} ${topic.a}`.toLowerCase().includes(needle);
  });
  const activeCategory = CATEGORIES.find((item) => item.id === category) || null;

  const pickCategory = (id) => {
    if (id === 'contact') {
      scrollToId('need-more-help');
      return;
    }
    setCategory((current) => (current === id ? null : id));
    scrollToId('help-topics');
  };

  const clearAll = () => {
    setQuery('');
    setCategory(null);
    if (searchInput.current) searchInput.current.focus();
  };

  return (
    <div className="verify help-page" data-theme={theme}>
      <div className="verify__shell">
        <Header />

        <section className="verify__hero">
          <h1 className="verify__title">Help &amp; Support</h1>
          <p className="verify__lede">Answers about verifying files, your account and signing in.</p>
        </section>

        <div className="help__body">
          <form className="help__search" role="search" onSubmit={(event) => event.preventDefault()}>
            <label className="help__sr" htmlFor="help-search">Search help topics</label>
            <span className="help__search-icon"><Icon name="search" size={20} /></span>
            <input
              id="help-search"
              ref={searchInput}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search help topics"
              autoComplete="off"
              maxLength={100}
            />
            {query && (
              <button type="button" className="help__search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                <Icon name="close" size={16} />
              </button>
            )}
          </form>

          <div className="help__cats">
            {CATEGORIES.map((item) => {
              const count = TOPICS.filter((topic) => topic.category === item.id).length;
              const selected = category === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`help__cat${selected ? ' is-selected' : ''}`}
                  aria-pressed={item.id === 'contact' ? undefined : selected}
                  onClick={() => pickCategory(item.id)}
                >
                  <span className="help__tile"><Icon name={item.icon} size={22} /></span>
                  <span className="help__cat-title">{item.title}</span>
                  <span className="help__cat-text">{item.text}</span>
                  <span className="help__cat-meta">
                    {item.id === 'contact' ? 'Go to Need more help' : `${count} ${count === 1 ? 'topic' : 'topics'}`}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="help__main">
            <section className="help__card" id="help-topics" aria-labelledby="help-topics-title">
              <header className="help__card-head">
                <div>
                  <h2 className="help__card-title" id="help-topics-title">Popular Help Topics</h2>
                  <p className="help__card-lede" role="status" aria-live="polite">
                    {topics.length === TOPICS.length
                      ? 'Select a question to see the answer.'
                      : `${topics.length} ${topics.length === 1 ? 'topic' : 'topics'} found.`}
                  </p>
                </div>
                {activeCategory && (
                  <button type="button" className="help__filter" onClick={() => setCategory(null)}>
                    {activeCategory.title}
                    <Icon name="close" size={14} />
                    <span className="help__sr">Remove category filter</span>
                  </button>
                )}
              </header>

              {topics.length > 0 ? (
                <ul className="help__faq">
                  {topics.map((topic) => (
                    <li key={topic.id}>
                      <details className="help__q">
                        <summary>
                          <span>{topic.q}</span>
                          <Icon name="chevron" size={18} />
                        </summary>
                        <p>{topic.a}</p>
                        {topic.link && (
                          <p>
                            <Link to={topic.link.to}>{topic.link.label} &rarr;</Link>
                          </p>
                        )}
                      </details>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="help__empty">
                  <p>No help topics match{needle ? ` “${query.trim()}”` : ' this filter'}.</p>
                  <button type="button" className="verify__btn" onClick={clearAll}>Clear search</button>
                </div>
              )}
            </section>

            <aside className="help__card help__card--side" id="need-more-help" aria-labelledby="need-more-title">
              <header className="help__card-head">
                <div>
                  <h2 className="help__card-title" id="need-more-title">Need more help?</h2>
                  <p className="help__card-lede">Reach the TrustWeave team.</p>
                </div>
              </header>
              <ul className="help__actions">
                <li className="help__action" aria-disabled="true">
                  <span className="help__tile"><Icon name="chat" size={20} /></span>
                  <div className="help__action-text">
                    <p className="help__action-title">Contact Support</p>
                    <p className="help__action-desc">Ask a question about your account.</p>
                  </div>
                  <Chip>Not available yet</Chip>
                </li>
                <li className="help__action" aria-disabled="true">
                  <span className="help__tile"><Icon name="bug" size={20} /></span>
                  <div className="help__action-text">
                    <p className="help__action-title">Report Technical Issue</p>
                    <p className="help__action-desc">Tell us about something that is not working.</p>
                  </div>
                  <Chip>Not available yet</Chip>
                </li>
              </ul>
            </aside>
          </div>

          <section className="help__card" id="system-status" aria-labelledby="system-status-title">
            <header className="help__card-head">
              <div className="help__card-head-main">
                <span className="help__tile"><Icon name="pulse" size={20} /></span>
                <div>
                  <h2 className="help__card-title" id="system-status-title">System Status</h2>
                  <p className="help__card-lede">Live checks are not connected yet, so no service is shown as running.</p>
                </div>
              </div>
              <Chip>Not checked</Chip>
            </header>
            <ul className="help__status">
              {STATUS_ROWS.map((row) => (
                <li className="help__status-row" key={row.name}>
                  <div>
                    <p className="help__action-title">{row.name}</p>
                    <p className="help__action-desc">{row.text}</p>
                  </div>
                  <Chip>Not checked</Chip>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
