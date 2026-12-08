import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { THEME_PREFERENCES } from '../theme/theme';
import { Icon } from '../components/Icon';

// Moved here unchanged from the Verify page so every verification page can use the same theme selector.

const THEME_LABELS = {
  light: { label: 'Light', icon: 'sun' },
  dark: { label: 'Dark', icon: 'moon' },
  system: { label: 'System', icon: 'monitor' },
};

// Compact theme selector: one icon button that opens a small Light / Dark / System menu.
// - Mouse: opens on hover (a click then keeps it open). Touch and keyboard: open on tap / Enter / Space / arrow keys.
// - Closes after a choice, on Escape, on Tab, and on any click or tap outside it.
export default function ThemeMenu({ preference, onChange }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const itemRefs = useRef({});
  const hoverOpened = useRef(false);
  const focusOnOpen = useRef(false);
  const leaveTimer = useRef(0);
  const menuId = useId();

  const close = useCallback((returnFocus = false) => {
    window.clearTimeout(leaveTimer.current);
    hoverOpened.current = false;
    setOpen(false);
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

  // When opened by click or keyboard, move focus to the selected option.
  useEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false;
      itemRefs.current[preference]?.focus();
    }
  }, [open, preference]);

  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  const openWithFocus = () => {
    if (open) {
      itemRefs.current[preference]?.focus();
    } else {
      focusOnOpen.current = true;
      setOpen(true);
    }
  };

  const handlePointerEnter = (event) => {
    if (event.pointerType !== 'mouse') return; // touch has no hover
    window.clearTimeout(leaveTimer.current);
    if (!open) {
      hoverOpened.current = true;
      setOpen(true);
    }
  };

  const handlePointerLeave = (event) => {
    if (event.pointerType !== 'mouse' || !hoverOpened.current) return;
    leaveTimer.current = window.setTimeout(() => close(), 150);
  };

  const handleTriggerClick = () => {
    if (hoverOpened.current) {
      hoverOpened.current = false; // a click on a hover-opened menu keeps it open
      return;
    }
    if (open) close();
    else openWithFocus();
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openWithFocus();
    } else if (event.key === 'Escape' && open) {
      close(true);
    }
  };

  const handleMenuKeyDown = (event) => {
    const count = THEME_PREFERENCES.length;
    const focused = THEME_PREFERENCES.findIndex((value) => itemRefs.current[value] === document.activeElement);
    let next;

    if (event.key === 'ArrowDown') next = (focused + 1) % count;
    else if (event.key === 'ArrowUp') next = (focused - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    } else if (event.key === 'Tab') {
      close();
      return;
    } else return;

    event.preventDefault();
    itemRefs.current[THEME_PREFERENCES[next]]?.focus();
  };

  const choose = (value) => {
    onChange(value);
    close(true);
  };

  const current = THEME_LABELS[preference];

  return (
    <div
      className="verify__menu-wrap"
      ref={rootRef}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <button
        ref={triggerRef}
        type="button"
        className="verify__menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Colour theme: ${current.label}`}
        title={`Colour theme: ${current.label}`}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
      >
        <Icon name={current.icon} size={18} />
      </button>

      {open && (
        <div className="verify__popover">
          <div className="verify__menu" id={menuId} role="menu" aria-label="Colour theme" onKeyDown={handleMenuKeyDown}>
            {THEME_PREFERENCES.map((value) => {
              const option = THEME_LABELS[value];
              const checked = preference === value;
              return (
                <button
                  key={value}
                  ref={(node) => {
                    itemRefs.current[value] = node;
                  }}
                  type="button"
                  role="menuitemradio"
                  aria-checked={checked}
                  tabIndex={-1}
                  className="verify__menu-item"
                  onClick={() => choose(value)}
                >
                  <Icon name={option.icon} size={16} />
                  <span>{option.label}</span>
                  {checked && (
                    <span className="verify__menu-check">
                      <Icon name="check" size={14} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
