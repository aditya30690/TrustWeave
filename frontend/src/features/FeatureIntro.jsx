import { Link } from 'react-router-dom';
import { FEATURE_BY_KEY, HUB_PATH, categoryOf } from './catalog';
import { FeatureIcon } from './FeatureIcon.jsx';

// Breadcrumb, introduction and "How it works" at the top of every verification feature page.

export function Breadcrumbs({ feature }) {
  return (
    <nav className="tw-crumbs" aria-label="Breadcrumb">
      <ol>
        <li>
          <Link to="/dashboard">Dashboard</Link>
        </li>
        <li>
          <Link to={HUB_PATH}>Verification Hub</Link>
        </li>
        <li aria-current="page">{feature.title}</li>
      </ol>
    </nav>
  );
}

export default function FeatureIntro({ featureKey }) {
  const feature = FEATURE_BY_KEY[featureKey];
  if (!feature) return null;
  const category = categoryOf(feature);

  return (
    <div className={`tw-feature tw-accent--${category.accent}`}>
      <div className="tw-feature__bar">
        <Breadcrumbs feature={feature} />
        <Link className="tw-back" to={HUB_PATH}>
          <FeatureIcon name="arrowLeft" size={16} />
          Verification Hub
        </Link>
      </div>

      <section className="tw-intro" aria-labelledby={`tw-intro-${feature.key}`}>
        <div className="tw-intro__main">
          <p className="tw-eyebrow">
            <FeatureIcon name={category.icon} size={15} />
            {category.title}
          </p>
          <div className="tw-intro__head">
            <span className="tw-intro__icon" aria-hidden="true">
              <FeatureIcon name={feature.icon} size={28} />
            </span>
            <div>
              <h1 id={`tw-intro-${feature.key}`} className="tw-intro__title">
                {feature.title}
              </h1>
              <p className="tw-intro__purpose">{feature.purpose}</p>
            </div>
          </div>
          <ul className="tw-intro__lines">
            {feature.intro.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <ul className="tw-chips" aria-label="Technology used">
            {feature.tech.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>

        <aside className="tw-steps" aria-label="How it works">
          <h2 className="tw-steps__title">How it works</h2>
          <ol>
            {feature.steps.map((step, index) => (
              <li key={step.title}>
                <span className="tw-steps__num" aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <p className="tw-steps__name">{step.title}</p>
                  <p className="tw-steps__text">{step.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </aside>
      </section>
    </div>
  );
}
