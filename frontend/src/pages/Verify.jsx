import { useDeferredValue, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import AppFrame from '../features/AppFrame.jsx';
import { CATEGORIES, FEATURES, featuresIn } from '../features/catalog';
import { FeatureIcon } from '../features/FeatureIcon.jsx';

// Verification Hub (/verify). Every verification tool has its own page; this page helps people find the right one.
// The tools that used to be tabs here (fingerprint, compare, photo comparison, payment, voice) are unchanged and now
// live at /verify/fingerprint, /verify/compare, /verify/photo-comparison, /verify/payment and /verify/voice.

function matches(feature, query) {
  if (!query) return true;
  const haystack = [feature.title, feature.summary, feature.purpose, ...feature.tech].join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

function ToolCard({ feature, accent, index }) {
  return (
    <li className="tw-card-wrap" style={{ '--i': index }}>
      <Link className={`tw-card tw-accent--${accent}`} to={feature.path}>
        <span className="tw-card__glow" aria-hidden="true" />
        <span className="tw-card__top">
          <span className="tw-card__icon" aria-hidden="true">
            <FeatureIcon name={feature.icon} size={24} />
          </span>
          <span className="tw-card__go" aria-hidden="true">
            <FeatureIcon name="arrowRight" size={18} />
          </span>
        </span>
        <span className="tw-card__title">{feature.title}</span>
        <span className="tw-card__desc">{feature.summary}</span>
        <span className="tw-card__purpose">
          <span className="tw-card__purpose-label">Use it to</span> {feature.purpose.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase())}.
        </span>
        <span className="tw-card__chips" aria-label="Technology">
          {feature.tech.slice(0, 3).map((item) => (
            <span key={item} className="tw-card__chip">
              {item}
            </span>
          ))}
        </span>
        <span className="tw-card__action">
          {feature.action}
          <FeatureIcon name="chevronRight" size={16} />
        </span>
      </Link>
    </li>
  );
}

export default function Verify() {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query.trim());

  const sections = useMemo(
    () =>
      CATEGORIES.map((category) => ({
        category,
        features: featuresIn(category.key).filter((feature) => matches(feature, deferredQuery)),
      })),
    [deferredQuery],
  );
  const shown = sections.reduce((total, section) => total + section.features.length, 0);

  return (
    <AppFrame current="verify" className="tw-page--hub">
      <main className="tw-hub">
        <section className="tw-hub__hero" aria-labelledby="hub-title">
          <div className="tw-hub__hero-copy">
            <p className="tw-eyebrow">
              <FeatureIcon name="hub" size={15} />
              Verification Hub
            </p>
            <h1 id="hub-title" className="tw-hub__title">
              Every way to check digital content, <span className="tw-gradient-text">in one place</span>
            </h1>
            <p className="tw-hub__lede">
              Choose a tool to open its own page. Integrity tools prove whether a file has changed, AI detectors estimate
              whether media was generated, and analysis tools look for warning signs. Every result is evidence to weigh,
              not a final verdict.
            </p>
            <ul className="tw-hub__facts">
              <li>
                <strong>{FEATURES.length}</strong> verification tools
              </li>
              <li>
                <strong>{CATEGORIES.length}</strong> categories
              </li>
              <li>Results explain their own limits</li>
            </ul>
          </div>

          <div className="tw-hub__finder">
            <label className="tw-hub__search-label" htmlFor={searchId}>
              Find a tool
            </label>
            <div className="tw-hub__search">
              <FeatureIcon name="analysis" size={18} />
              <input
                id={searchId}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="e.g. signature, video, OCR, SHA-256"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <nav className="tw-hub__jump" aria-label="Categories">
              {CATEGORIES.map((category) => (
                <a key={category.key} className={`tw-hub__jump-link tw-accent--${category.accent}`} href={`#cat-${category.key}`}>
                  <FeatureIcon name={category.icon} size={16} />
                  {category.title}
                </a>
              ))}
            </nav>
            <p className="tw-hub__count" role="status" aria-live="polite">
              {deferredQuery ? `${shown} of ${FEATURES.length} tools match "${deferredQuery}"` : ''}
            </p>
          </div>
        </section>

        {shown === 0 && (
          <div className="tw-empty" role="status">
            <FeatureIcon name="info" size={22} />
            <p>No tool matches &ldquo;{deferredQuery}&rdquo;. Try another word, or clear the search.</p>
            <button type="button" className="tw-btn tw-btn--ghost" onClick={() => setQuery('')}>
              Clear search
            </button>
          </div>
        )}

        {sections.map(({ category, features }) =>
          features.length === 0 ? null : (
            <section
              key={category.key}
              id={`cat-${category.key}`}
              className={`tw-cat tw-accent--${category.accent}`}
              aria-labelledby={`cat-${category.key}-title`}
            >
              <div className="tw-cat__head">
                <span className="tw-cat__icon" aria-hidden="true">
                  <FeatureIcon name={category.icon} size={22} />
                </span>
                <div>
                  <h2 id={`cat-${category.key}-title`} className="tw-cat__title">
                    {category.title}
                  </h2>
                  <p className="tw-cat__summary">{category.summary}</p>
                </div>
                <span className="tw-cat__count">
                  {features.length} {features.length === 1 ? 'tool' : 'tools'}
                </span>
              </div>
              <ul className="tw-grid">
                {features.map((feature, index) => (
                  <ToolCard key={feature.key} feature={feature} accent={category.accent} index={index} />
                ))}
              </ul>
            </section>
          ),
        )}

        <aside className="tw-hub__note" aria-label="How to read results">
          <FeatureIcon name="info" size={20} />
          <p>
            Files are processed on your TrustWeave server, not sent to outside detection services. A matching fingerprint
            proves a file is unchanged; AI detectors and rule checks give estimates and warning signs. No single result
            proves that content is genuine, and a payment screenshot can never prove that money was transferred.
          </p>
        </aside>
      </main>
    </AppFrame>
  );
}
