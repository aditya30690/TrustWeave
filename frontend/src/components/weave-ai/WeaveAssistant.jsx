import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../auth/authContextValue.js';
import { useTheme } from '../../theme/theme';
import { sendWeaveMessage } from '../../api/weaveAi.js';
import './WeaveAI.css';

/*
 * Weave AI — floating TrustWeave assistant.
 *
 * Mounted once at the app root (inside its own error boundary). Hidden on the authentication pages. Messages go to
 * POST /api/weave-ai/chat through sendWeaveMessage() (Gemini runs on the backend, signed-in users only). Guests see a
 * short introduction and a sign-in prompt instead of the message box.
 *
 * Weave AI explains TrustWeave and its reports. It never produces verification results: those come only from the
 * detection engines on the verification pages.
 *
 * Conversations of a signed-in user are kept in this browser (localStorage, per user id) so they survive a reload;
 * "Clear" deletes the open conversation, and everything is dropped from memory on sign-out.
 */

const HIDDEN_ROUTES = ['/login', '/register', '/verify-email', '/forgot-password', '/reset-password'];

const MAX_MESSAGE_LENGTH = 1000;
const MAX_INPUT_HEIGHT = 120;

// Limits the backend enforces on one request. Older messages are left out of the request (not the screen).
const MAX_REQUEST_MESSAGES = 20;
const MAX_REQUEST_CHARS = 12000;
const MAX_PAGE_LENGTH = 200;

const SUGGESTIONS = [
  { icon: 'shield', text: 'How does TrustWeave work?' },
  { icon: 'image', text: 'How can I detect an AI-generated image?' },
  { icon: 'fingerprint', text: 'What is digital fingerprinting?' },
  { icon: 'wave', text: 'How does deepfake detection work?' },
  { icon: 'report', text: 'What does my verification result mean?' },
];

const ICON_PATHS = {
  shield: ['M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6l7-3z', 'M9 12l2 2 4-4'],
  image: ['M5 5h14a1 1 0 011 1v12a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z', 'M4 16l5-5 4 4 3-3 5 5'],
  fingerprint: ['M7 11a5 5 0 0110 0v2', 'M12 11v5', 'M9.5 20c.8-1.6 1-3.3 1-5v-3', 'M14.5 19.5c.4-1.3.5-2.8.5-4.5', 'M4.5 14c.3-3.5 1.4-6.5 4-8.3', 'M19.5 14c0-1.2-.2-2.4-.5-3.5'],
  wave: ['M3 12h2', 'M7 8v8', 'M11 5v14', 'M15 9v6', 'M19 11v2'],
  report: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M10 13h6', 'M10 17h4'],
  clock: ['M12 4a8 8 0 100 16 8 8 0 000-16z', 'M12 8v4l3 2'],
  alert: ['M12 4l9 16H3L12 4z', 'M12 10v4', 'M12 17.2v.01'],
  chevron: ['M9 6l6 6-6 6'],
  close: ['M6 6l12 12M18 6L6 18'],
  minimize: ['M6 12h12'],
  expand: ['M6 15l6-6 6 6'],
  send: ['M5 12h13', 'M13 6l6 6-6 6'],
  plus: ['M12 5v14', 'M5 12h14'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  copy: ['M9 9h10v11H9z', 'M5 15V4h10'],
  check: ['M5 12l5 5 9-10'],
  retry: ['M4 12a8 8 0 0114-5.3L20 9', 'M20 4v5h-5', 'M20 12a8 8 0 01-14 5.3L4 15', 'M4 20v-5h5'],
  stop: ['M7 7h10v10H7z'],
  lock: ['M6 11h12v9H6z', 'M8 11V8a4 4 0 018 0v3'],
};

function Icon({ name, size = 18 }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {(ICON_PATHS[name] || ICON_PATHS.send).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/* Weave AI mark: a calm aperture of woven threads around a soft core (pure SVG/CSS; nothing loaded). */
function WeaveOrb({ size, active = false }) {
  return (
    <span className={`weave-ai__orb${active ? ' weave-ai__orb--active' : ''}`} style={{ '--wa-orb': `${size}px` }} aria-hidden="true">
      <svg viewBox="0 0 48 48" focusable="false">
        <defs>
          <radialGradient id="wa-core" cx="50%" cy="45%" r="55%">
            <stop offset="0" stopColor="#e0fbff" />
            <stop offset="0.35" stopColor="#5eead4" />
            <stop offset="0.75" stopColor="#0ea5e9" />
            <stop offset="1" stopColor="#1e3a8a" />
          </radialGradient>
        </defs>
        <circle className="weave-ai__orb-ring" cx="24" cy="24" r="21" />
        <g className="weave-ai__orb-weave">
          <ellipse cx="24" cy="24" rx="17" ry="7" />
          <ellipse cx="24" cy="24" rx="17" ry="7" transform="rotate(60 24 24)" />
          <ellipse cx="24" cy="24" rx="17" ry="7" transform="rotate(120 24 24)" />
        </g>
        <circle className="weave-ai__orb-core" cx="24" cy="24" r="6.5" fill="url(#wa-core)" />
      </svg>
    </span>
  );
}

function isHiddenRoute(pathname) {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return HIDDEN_ROUTES.includes(clean.toLowerCase());
}

/* Chooses which messages to send: ends with the newest, keeps to the backend limits, starts with a user message. */
function buildRequestMessages(history) {
  const picked = [];
  let total = 0;
  for (let i = history.length - 1; i >= 0 && picked.length < MAX_REQUEST_MESSAGES; i -= 1) {
    total += history[i].content.length;
    if (total > MAX_REQUEST_CHARS) break;
    picked.unshift({ role: history[i].role, content: history[i].content });
  }
  while (picked.length > 1 && picked[0].role !== 'user') picked.shift();
  return picked;
}

/*
 * Safe Markdown subset for replies: headings, paragraphs, bullet and numbered lists, **bold**, *italic* and `code`.
 * Everything is rendered as React text nodes (escaped), never as HTML, so nothing in a reply can inject markup or
 * scripts. Links are shown as plain text on purpose.
 */
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,4}\s+(.*)$/;
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g;

function InlineText({ text }) {
  return text.split(INLINE).map((part, index) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) return <em key={index}>{part.slice(1, -1)}</em>;
    return part;
  });
}

function ReplyText({ text }) {
  const blocks = [];
  let current = null;
  text.split('\n').forEach((line) => {
    if (!line.trim() || /^\s*```/.test(line)) {
      current = null;
      return;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', items: [heading[1].replace(/\*\*/g, '')] });
      current = null;
      return;
    }
    const bullet = BULLET.exec(line);
    const numbered = !bullet && NUMBERED.exec(line);
    const type = bullet ? 'list' : numbered ? 'ordered' : 'text';
    const item = bullet ? bullet[1] : numbered ? numbered[2] : line.trim();
    if (current && current.type === type) {
      current.items.push(item);
    } else {
      current = { type, items: [item], start: numbered ? Number(numbered[1]) : 1 };
      blocks.push(current);
    }
  });

  return (
    <div className="weave-ai__reply">
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          return (
            <p key={index} className="weave-ai__reply-heading">
              <InlineText text={block.items[0]} />
            </p>
          );
        }
        if (block.type === 'list' || block.type === 'ordered') {
          const List = block.type === 'list' ? 'ul' : 'ol';
          return (
            <List key={index} className="weave-ai__list" start={block.type === 'ordered' ? block.start : undefined}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <InlineText text={item} />
                </li>
              ))}
            </List>
          );
        }
        return (
          <p key={index} className="weave-ai__text">
            {block.items.map((item, itemIndex) => (
              <Fragment key={itemIndex}>
                {itemIndex > 0 && <br />}
                <InlineText text={item} />
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

/* Copy-to-clipboard with a short "Copied" confirmation; falls back silently where the Clipboard API is blocked. */
function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button type="button" className="weave-ai__action" onClick={copy} aria-label={copied ? 'Copied' : 'Copy response'}>
      <Icon name={copied ? 'check' : 'copy'} size={14} />
      <span>{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

// ------------------------------------------------------------------------------------------------ saved history
const CHAT_STORAGE_PREFIX = 'trustweave:weave-ai:history:';
const MAX_SAVED_CONVERSATIONS = 30;
const MAX_SAVED_MESSAGES = 100;

function validMessage(message) {
  return message && ['user', 'assistant'].includes(message.role) && typeof message.content === 'string';
}

function loadConversations(userId) {
  if (!userId) return [];
  try {
    const saved = localStorage.getItem(`${CHAT_STORAGE_PREFIX}${userId}`);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed) || parsed.length === 0) return [];
    // Migrate the earlier single-conversation format.
    if (parsed[0]?.role) {
      const messages = parsed.filter(validMessage);
      return messages.length
        ? [{
            id: `conversation-${Date.now()}`,
            title: messages.find((message) => message.role === 'user')?.content.slice(0, 40) || 'Previous conversation',
            messages,
            updatedAt: Date.now(),
          }]
        : [];
    }
    return parsed
      .filter((item) => item && typeof item.id === 'string' && typeof item.title === 'string' && Array.isArray(item.messages))
      .map((item) => ({ ...item, messages: item.messages.filter(validMessage) }));
  } catch {
    return [];
  }
}

function saveConversations(userId, conversations) {
  if (!userId) return;
  try {
    const trimmed = conversations
      .slice(0, MAX_SAVED_CONVERSATIONS)
      .map((item) => ({ ...item, messages: item.messages.slice(-MAX_SAVED_MESSAGES) }));
    localStorage.setItem(`${CHAT_STORAGE_PREFIX}${userId}`, JSON.stringify(trimmed));
  } catch (error) {
    console.error('Unable to save Weave AI conversations:', error);
  }
}

// ------------------------------------------------------------------------------------------------ component
export default function WeaveAssistant() {
  const { isAuthenticated, user } = useAuth();
  const { theme } = useTheme();
  const { pathname } = useLocation();

  // 'closed' -> launcher only · 'open' -> panel · 'minimized' -> header bar only
  const [view, setView] = useState('closed');
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [activeConversationId, setActiveConversationId] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const userId = user?.id;

  const panelId = useId();
  const titleId = useId();
  const noteId = useId();
  const launcherRef = useRef(null);
  const barRef = useRef(null);
  const inputRef = useRef(null);
  const bodyRef = useRef(null);
  const previousView = useRef('closed');
  const sendingRef = useRef(false); // blocks a second send before React re-renders (duplicate-request guard)
  const abortRef = useRef(null);
  const nextId = useRef(0);
  const conversation = useRef(0); // changes on sign-out / new chat so late replies are ignored

  // Restore saved conversations for this user; always start on the welcome screen.
  useEffect(() => {
    if (!isAuthenticated || !userId) return;
    /* eslint-disable react-hooks/set-state-in-effect -- syncing with an external store (localStorage) on sign-in */
    setConversations(loadConversations(userId));
    setActiveConversationId(null);
    setMessages([]);
    setDraft('');
    setError(null);
    setShowHistory(false);
    /* eslint-enable react-hooks/set-state-in-effect */
    nextId.current = 0;
  }, [isAuthenticated, userId]);

  // Never carry a conversation, draft or open panel from one session to another.
  useEffect(() => {
    if (isAuthenticated) return;
    conversation.current += 1;
    abortRef.current?.abort();
    sendingRef.current = false;
    /* eslint-disable react-hooks/set-state-in-effect -- clearing state on sign-out */
    setDraft('');
    setMessages([]);
    setConversations([]);
    setActiveConversationId(null);
    setSending(false);
    setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [isAuthenticated]);

  // Cancel an in-flight request when the assistant unmounts.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Other pages (the dashboard's "Ask Weave AI" card) can open the assistant with a question typed in.
  // The question is only placed in the message box; the user reviews it and presses Send themselves.
  useEffect(() => {
    const onAsk = (event) => {
      const question = typeof event.detail?.question === 'string' ? event.detail.question.slice(0, MAX_MESSAGE_LENGTH) : '';
      if (!question) return;
      setShowHistory(false);
      setDraft(question);
      setView('open');
      // When the panel was already open the view effect does not run, so focus the box here as well.
      window.requestAnimationFrame(() => {
        const box = inputRef.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
    };
    window.addEventListener('trustweave:ask-weave', onAsk);
    return () => window.removeEventListener('trustweave:ask-weave', onAsk);
  }, []);

  // Keyboard focus follows the view.
  useEffect(() => {
    const before = previousView.current;
    previousView.current = view;
    if (before === view) return;
    if (view === 'open') inputRef.current?.focus();
    else if (view === 'minimized') barRef.current?.focus();
    else if (before !== 'closed') launcherRef.current?.focus();
  }, [view]);

  // Message box grows with its content.
  useEffect(() => {
    const box = inputRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, MAX_INPUT_HEIGHT)}px`;
  }, [draft, view]);

  // Keep the newest message in view.
  useEffect(() => {
    const body = bodyRef.current;
    if (body && (messages.length > 0 || sending || error)) body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' });
  }, [messages, sending, error, view]);

  if (isHiddenRoute(pathname)) return null;

  const firstName = isAuthenticated ? user?.name?.trim().split(/\s+/)[0] : '';

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && view !== 'closed') {
      event.stopPropagation();
      setView('closed');
    }
  };

  const fillDraft = (text) => {
    setDraft(text);
    inputRef.current?.focus();
  };

  const resetThread = () => {
    conversation.current += 1;
    setActiveConversationId(null);
    setMessages([]);
    setDraft('');
    setError(null);
    nextId.current = 0;
  };

  const openConversation = (selected) => {
    if (sendingRef.current) return;
    conversation.current += 1;
    setActiveConversationId(selected.id);
    setMessages(selected.messages);
    setDraft('');
    setError(null);
    nextId.current = selected.messages.reduce((maxId, message) => Math.max(maxId, Number(message.id) || 0), 0);
  };

  const startNewConversation = () => {
    if (sendingRef.current) return;
    resetThread();
    setShowHistory(false);
    inputRef.current?.focus();
  };

  // Deletes the open conversation from this browser (asks first).
  const clearConversation = () => {
    if (sendingRef.current || (messages.length === 0 && !activeConversationId)) return;
    if (!window.confirm('Delete this conversation from this browser?')) return;
    const remaining = conversations.filter((item) => item.id !== activeConversationId);
    setConversations(remaining);
    saveConversations(userId, remaining);
    resetThread();
  };

  const stopSending = () => abortRef.current?.abort();

  const sendMessage = async (override) => {
    const text = (override ?? draft).trim();
    if (!text || sendingRef.current || !isAuthenticated) return;

    const thisConversation = conversation.current;
    const thisConversationId = activeConversationId || `conversation-${Date.now()}`;
    if (!activeConversationId) setActiveConversationId(thisConversationId);

    nextId.current += 1;
    const userMessage = { id: nextId.current, role: 'user', content: text };
    const history = [...messages, userMessage];

    const controller = new AbortController();
    abortRef.current = controller;
    sendingRef.current = true;
    setMessages(history);
    setDraft('');
    setError(null);
    setSending(true);

    const result = await sendWeaveMessage(buildRequestMessages(history), pathname.slice(0, MAX_PAGE_LENGTH), controller.signal);

    if (abortRef.current === controller) abortRef.current = null;
    // Signed out / switched conversation while waiting: drop the answer.
    if (thisConversation !== conversation.current) return;

    sendingRef.current = false;
    setSending(false);

    if (result.ok) {
      nextId.current += 1;
      const completed = [...history, { id: nextId.current, role: 'assistant', content: result.reply }];
      setMessages(completed);
      setConversations((current) => {
        const existing = current.find((item) => item.id === thisConversationId);
        const updated = [
          { id: thisConversationId, title: existing?.title || text.slice(0, 40), messages: completed, updatedAt: Date.now() },
          ...current.filter((item) => item.id !== thisConversationId),
        ];
        saveConversations(userId, updated);
        return updated;
      });
    } else {
      // Take the unanswered message out again and put its text back in the box (retry or edit).
      setMessages((current) => current.filter((message) => message.id !== userMessage.id));
      setDraft(text);
      setError(result.aborted ? null : { message: result.message, text });
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    sendMessage();
  };

  // Enter sends; Shift+Enter adds a new line.
  const handleInputKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  };

  const canClear = isAuthenticated && !sending && (messages.length > 0 || Boolean(activeConversationId));

  return (
    <div className="weave-ai" data-theme={theme} data-view={view} onKeyDown={handleKeyDown}>
      {view === 'open' && (
        <section id={panelId} className="weave-ai__panel" role="dialog" aria-modal="false" aria-labelledby={titleId}>
          <header className="weave-ai__header">
            <WeaveOrb size={36} active={sending} />
            <div className="weave-ai__heading">
              <h2 id={titleId} className="weave-ai__title">
                Weave AI
              </h2>
              <p className="weave-ai__subtitle">
                <span className="weave-ai__status-dot" aria-hidden="true" />
                {sending ? 'Thinking…' : 'TrustWeave assistant'}
              </p>
            </div>
            <div className="weave-ai__controls">
              {isAuthenticated && (
                <>
                  <button type="button" className="weave-ai__icon-btn" onClick={startNewConversation} disabled={sending} title="New conversation" aria-label="New conversation">
                    <Icon name="plus" />
                  </button>
                  <button
                    type="button"
                    className={`weave-ai__icon-btn${showHistory ? ' is-on' : ''}`}
                    onClick={() => setShowHistory((current) => !current)}
                    title="Conversation history"
                    aria-label="Conversation history"
                    aria-expanded={showHistory}
                  >
                    <Icon name="clock" />
                  </button>
                  <button type="button" className="weave-ai__icon-btn" onClick={clearConversation} disabled={!canClear} title="Clear conversation" aria-label="Clear conversation">
                    <Icon name="trash" />
                  </button>
                </>
              )}
              <button type="button" className="weave-ai__icon-btn" onClick={() => setView('minimized')} title="Minimize" aria-label="Minimize Weave AI">
                <Icon name="minimize" />
              </button>
              <button type="button" className="weave-ai__icon-btn" onClick={() => setView('closed')} title="Close" aria-label="Close Weave AI">
                <Icon name="close" />
              </button>
            </div>
          </header>

          <div className="weave-ai__body" ref={bodyRef}>
            {showHistory && isAuthenticated && (
              <aside className="weave-ai__history" aria-label="Conversation history">
                <div className="weave-ai__history-header">
                  <h3>Conversations</h3>
                  <button type="button" className="weave-ai__icon-btn" onClick={() => setShowHistory(false)} aria-label="Close history">
                    <Icon name="close" size={16} />
                  </button>
                </div>
                <button type="button" className="weave-ai__history-new" onClick={startNewConversation} disabled={sending}>
                  <Icon name="plus" size={16} /> New conversation
                </button>
                {conversations.length === 0 ? (
                  <p className="weave-ai__history-empty">No saved conversations yet.</p>
                ) : (
                  <div className="weave-ai__history-list">
                    {conversations.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`weave-ai__history-item${item.id === activeConversationId ? ' is-active' : ''}`}
                        onClick={() => {
                          openConversation(item);
                          setShowHistory(false);
                        }}
                      >
                        {item.title}
                      </button>
                    ))}
                  </div>
                )}
              </aside>
            )}

            <div className="weave-ai__thread" role="log" aria-label="Conversation" aria-live="polite">
              <div className="weave-ai__msg">
                <WeaveOrb size={26} />
                <div className="weave-ai__bubble">
                  <p>
                    {firstName ? `Hi ${firstName}, I’m Weave AI.` : 'Hi, I’m Weave AI.'} I explain how TrustWeave’s
                    verification tools work and what their results mean.
                  </p>
                  <p>I don’t analyse files myself. Verification results always come from TrustWeave’s detection engines.</p>
                </div>
              </div>

              {messages.map((message) =>
                message.role === 'user' ? (
                  <div key={message.id} className="weave-ai__msg weave-ai__msg--user">
                    <div className="weave-ai__bubble weave-ai__bubble--user">
                      <span className="weave-ai__sr-only">You: </span>
                      <p className="weave-ai__text">{message.content}</p>
                    </div>
                  </div>
                ) : (
                  <div key={message.id} className="weave-ai__msg">
                    <WeaveOrb size={26} />
                    <div className="weave-ai__bubble-wrap">
                      <div className="weave-ai__bubble">
                        <span className="weave-ai__sr-only">Weave AI: </span>
                        <ReplyText text={message.content} />
                      </div>
                      <div className="weave-ai__actions">
                        <CopyButton text={message.content} />
                      </div>
                    </div>
                  </div>
                ),
              )}

              {sending && (
                <div className="weave-ai__msg" role="status">
                  <WeaveOrb size={26} active />
                  <div className="weave-ai__bubble weave-ai__bubble--typing">
                    <span className="weave-ai__sr-only">Weave AI is thinking…</span>
                    <span className="weave-ai__dots" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </span>
                  </div>
                </div>
              )}

              {error && (
                <div className="weave-ai__error" role="alert">
                  <span className="weave-ai__error-icon" aria-hidden="true">
                    <Icon name="alert" size={18} />
                  </span>
                  <div className="weave-ai__error-body">
                    <p className="weave-ai__error-title">Message not sent</p>
                    <p className="weave-ai__error-text">{error.message}</p>
                    <div className="weave-ai__error-actions">
                      <button type="button" className="weave-ai__action weave-ai__action--strong" onClick={() => sendMessage(error.text)}>
                        <Icon name="retry" size={14} />
                        <span>Retry</span>
                      </button>
                      <button type="button" className="weave-ai__action" onClick={() => setError(null)}>
                        <span>Dismiss</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {!isAuthenticated && (
                <div className="weave-ai__signin">
                  <span className="weave-ai__signin-icon" aria-hidden="true">
                    <Icon name="lock" size={18} />
                  </span>
                  <div>
                    <p className="weave-ai__signin-title">Sign in to chat with Weave AI</p>
                    <p className="weave-ai__signin-text">Weave AI is available to TrustWeave members, so every conversation stays tied to your account.</p>
                    <div className="weave-ai__signin-actions">
                      <Link to="/login" className="weave-ai__signin-primary" onClick={() => setView('closed')}>
                        Sign in
                      </Link>
                      <Link to="/register" className="weave-ai__signin-secondary" onClick={() => setView('closed')}>
                        Create account
                      </Link>
                    </div>
                  </div>
                </div>
              )}

              {isAuthenticated && messages.length === 0 && !sending && (
                <div className="weave-ai__suggest">
                  <p className="weave-ai__suggest-label" id={`${panelId}-suggest`}>
                    Suggested questions
                  </p>
                  <ul className="weave-ai__chips" aria-labelledby={`${panelId}-suggest`}>
                    {SUGGESTIONS.map(({ icon, text }) => (
                      <li key={text}>
                        <button type="button" className="weave-ai__chip" onClick={() => fillDraft(text)}>
                          <span className="weave-ai__chip-icon" aria-hidden="true">
                            <Icon name={icon} size={17} />
                          </span>
                          <span className="weave-ai__chip-text">{text}</span>
                          <span className="weave-ai__chip-arrow" aria-hidden="true">
                            <Icon name="chevron" size={16} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {isAuthenticated && (
            <form className="weave-ai__composer" onSubmit={handleSubmit}>
              <div className="weave-ai__field">
                <label htmlFor={`${panelId}-input`} className="weave-ai__sr-only">
                  Message Weave AI
                </label>
                <textarea
                  id={`${panelId}-input`}
                  ref={inputRef}
                  className="weave-ai__input"
                  rows={1}
                  value={draft}
                  maxLength={MAX_MESSAGE_LENGTH}
                  placeholder="Ask about TrustWeave…"
                  aria-describedby={noteId}
                  readOnly={sending}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={handleInputKeyDown}
                />
                {sending ? (
                  <button type="button" className="weave-ai__send weave-ai__send--stop" onClick={stopSending} aria-label="Stop waiting for the answer">
                    <Icon name="stop" />
                  </button>
                ) : (
                  <button type="submit" className="weave-ai__send" disabled={!draft.trim()} aria-label="Send message">
                    <Icon name="send" />
                  </button>
                )}
              </div>
              <p id={noteId} className="weave-ai__disclaimer">
                Enter to send · Shift+Enter for a new line. Weave AI can make mistakes and does not verify files;
                TrustWeave reports describe integrity and manipulation risk, not guaranteed authenticity.
              </p>
            </form>
          )}
        </section>
      )}

      {view === 'minimized' && (
        <button type="button" ref={barRef} className="weave-ai__bar" onClick={() => setView('open')} aria-label="Restore Weave AI">
          <WeaveOrb size={28} active={sending} />
          <span className="weave-ai__bar-text">Weave AI{sending ? ' · thinking…' : ''}</span>
          <span className="weave-ai__bar-icon">
            <Icon name="expand" />
          </span>
        </button>
      )}

      {view === 'closed' && (
        <button
          type="button"
          ref={launcherRef}
          className="weave-ai__launcher"
          onClick={() => setView('open')}
          aria-haspopup="dialog"
          aria-expanded="false"
          aria-label="Open Weave AI assistant"
        >
          <WeaveOrb size={40} active={sending} />
          <span className="weave-ai__launcher-text">Ask Weave AI</span>
        </button>
      )}
    </div>
  );
}
