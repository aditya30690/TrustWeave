import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/authContextValue.js';
import './ProfileMenu.css';
import { useSavedAvatar } from '../hooks/useSavedAvatar.js';

// Reusable profile menu for the top-right corner of any page.
//
// It reads the shared sign-in state from useAuth() and renders one of four things:
//   loading         a quiet placeholder circle, so the header does not jump when the answer arrives
//   anonymous       a "Log in" link to /login
//   error           a button that asks the server again (the sign-in state could not be checked)
//   authenticated   a circular avatar that opens the account menu
//
// Only things that exist today are active. Security goes to /security and Sign Out calls logout() from the shared
// auth state. My Profile, Settings and Help & Support have no page yet, so they are shown as "Soon" and do nothing.
// To turn one on later, give its entry in ITEMS a `to` path and remove `soon`.
//
// The avatar shows the user's photo only when the account data carries an `avatar_url` that is a web address. There is
// no upload here. Without a usable photo, a default user icon is shown.

const ITEMS = [
  { key: 'profile', label: 'My Profile', icon: 'user', to: '/profile' },
  { key: 'settings', label: 'Settings', icon: 'sliders', to: '/settings' },
  { key: 'security', label: 'Security', icon: 'shield', to: '/security' },
  { key: 'research', label: 'Research Lab', icon: 'sliders', to: '/research' },
  { key: 'help', label: 'Help & Support', icon: 'help', to: '/help' },
];

const GLYPHS = {
  user: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
      <circle cx="16" cy="7" r="2.2" />
      <circle cx="8" cy="17" r="2.2" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" />
      <path d="M9 12l2.2 2.2L15.5 10" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.6a2.5 2.5 0 114 2c-.9.6-1.6 1.1-1.6 2.2M12 17v.01" />
    </>
  ),
  logout: (
    <>
      <path d="M9 4H6a2 2 0 00-2 2v12a2 2 0 002 2h3" />
      <path d="M16 8l4 4-4 4M20 12H9" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3l10 18H2L12 3z" />
      <path d="M12 10v5M12 18v.01" />
    </>
  ),
};

function Glyph({ name, size = 18 }) {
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
      focusable="false"
    >
      {GLYPHS[name]}
    </svg>
  );
}

// Only web addresses are used as a photo (https, http, or a path on this site).
function photoOf(user) {
  const url = user && typeof user.avatar_url === 'string' ? user.avatar_url.trim() : '';
  return /^(https?:\/\/|\/(?!\/))/i.test(url) ? url : '';
}

function Avatar({ url, size }) {
  const [failedUrl, setFailedUrl] = useState(null); // a new photo address clears the failure by itself
  const failed = failedUrl !== null && failedUrl === url;
  return (
    <span className={`pm__avatar-face pm__avatar-face--${size}`} aria-hidden="true">
      {url && !failed ? <img src={url} alt="" onError={() => setFailedUrl(url)} /> : <Glyph name="user" size={size === 'lg' ? 26 : 20} />}
    </span>
  );
}

export default function ProfileMenu() {
  const { status, user, error, refresh, logout, loggingOut, logoutError } = useAuth();
  // The menu belongs to the account it was opened for: a change of who is signed in (or signing out) closes it
  // without an extra render pass, and it never reopens by itself for the next account.
  const accountKey = status === 'authenticated' && user ? String(user.id || user.email || 'user') : null;
  const [openFor, setOpenFor] = useState(null);
  const open = accountKey !== null && openFor === accountKey;
  const setOpen = useCallback((value) => setOpenFor(value ? accountKey : null), [accountKey]);
  // Shared, cached picture: fetched only while signed in, once for all menus on the page (see useSavedAvatar).
  const savedAvatar = useSavedAvatar(status === 'authenticated' && user ? String(user.id || user.email || '') || null : null);
  const navigate = useNavigate();
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const focusOnOpen = useRef(false);
  const menuId = useId();

  const close = useCallback((returnFocus = false) => {
    setOpenFor(null);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  // Close on a click or tap outside the menu.
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, close]);

  // Opened with the keyboard: move focus to the first working item.
  useEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false;
      menuRef.current?.querySelector('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
    }
  }, [open]);

  if (status === 'loading') {
    return <span className="pm pm__placeholder" role="status" aria-label="Checking sign-in status" />;
  }

  if (status === 'anonymous') {
  return null;
} 

  if (status === 'error' || !user) {
    return (
      <span className="pm">
        <button
          type="button"
          className="pm__avatar pm__avatar--alert"
          onClick={refresh}
          aria-label={`${error || 'Could not check your sign-in status.'} Select to try again.`}
          title="Could not check your sign-in status. Select to try again."
        >
          <Glyph name="alert" size={20} />
        </button>
      </span>
    );
  }

  const name = typeof user.name === 'string' && user.name.trim() ? user.name.trim() : 'Your account';
  const email = typeof user.email === 'string' ? user.email : '';
  const photo = savedAvatar || photoOf(user);

  const handleTriggerClick = (event) => {
    if (open) {
      close();
    } else {
      focusOnOpen.current = event.detail === 0; // detail 0 = opened with the keyboard
      setOpen(true);
    }
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusOnOpen.current = true;
      setOpen(true);
    } else if (event.key === 'Escape' && open) {
      close(true);
    }
  };

  const handleMenuKeyDown = (event) => {
    const items = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"])') || []);
    const focused = items.indexOf(document.activeElement);
    let next;

    if (event.key === 'ArrowDown') next = (focused + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (focused - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    } else if (event.key === 'Tab') {
      close();
      return;
    } else return;

    event.preventDefault();
    items[next]?.focus();
  };

  const signOut = async () => {
  if (loggingOut) return;

  const result = await logout();

  if (result.ok) {
    setOpen(false);
    navigate('/', { replace: true });
  }
};

  return (
    <div className="pm" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="pm__avatar"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Account menu for ${name}`}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
      >
        <Avatar url={photo} size="sm" />
      </button>

      {open && (
        <>
          <div className="pm__scrim" aria-hidden="true" onClick={() => close()} />
          <div className="pm__popover">
            <div className="pm__menu" id={menuId} ref={menuRef} role="menu" aria-label="Account" onKeyDown={handleMenuKeyDown}>
              <div className="pm__who" role="presentation">
                <Avatar url={photo} size="lg" />
                <div className="pm__who-text">
                  <p className="pm__name">{name}</p>
                  {email && (
                    <p className="pm__email" title={email}>
                      {email}
                    </p>
                  )}
                </div>
              </div>

              <div className="pm__group" role="presentation">
                {ITEMS.map((item) =>
                  item.to ? (
                    <Link key={item.key} className="pm__item" role="menuitem" tabIndex={-1} to={item.to} onClick={() => close()}>
                      <Glyph name={item.icon} />
                      <span>{item.label}</span>
                    </Link>
                  ) : (
                    <span key={item.key} className="pm__item pm__item--soon" role="menuitem" aria-disabled="true">
                      <Glyph name={item.icon} />
                      <span>{item.label}</span>
                      <span className="pm__soon">Soon</span>
                    </span>
                  ),
                )}
              </div>

              <div className="pm__group pm__group--last" role="presentation">
                <button
                  type="button"
                  className="pm__item pm__item--signout"
                  role="menuitem"
                  tabIndex={-1}
                  aria-disabled={loggingOut || undefined}
                  onClick={signOut}
                >
                  <Glyph name="logout" />
                  <span>{loggingOut ? 'Signing out…' : 'Sign Out'}</span>
                </button>
                {logoutError && (
                  <p className="pm__error" role="alert">
                    {logoutError}
                  </p>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
