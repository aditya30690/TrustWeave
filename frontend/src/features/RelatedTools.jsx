import { Link } from 'react-router-dom';
import { FEATURE_BY_KEY, HUB_PATH, categoryOf } from './catalog';
import { FeatureIcon } from './FeatureIcon.jsx';

// Footer navigation of a feature page: related tools, back to the hub, the dashboard.

export default function RelatedTools({ featureKey }) {
  const feature = FEATURE_BY_KEY[featureKey];
  if (!feature) return null;
  const related = (feature.related || []).map((key) => FEATURE_BY_KEY[key]).filter(Boolean);

  return (
    <section className="tw-related" aria-labelledby={`tw-related-${feature.key}`}>
      <div className="tw-related__head">
        <h2 id={`tw-related-${feature.key}`} className="tw-related__title">
          Related tools
        </h2>
        <div className="tw-related__nav">
          <Link className="tw-btn tw-btn--ghost" to={HUB_PATH}>
            <FeatureIcon name="arrowLeft" size={16} />
            All verification tools
          </Link>
          <Link className="tw-btn tw-btn--ghost" to="/dashboard">
            <FeatureIcon name="dashboard" size={16} />
            Dashboard
          </Link>
        </div>
      </div>
      <ul className="tw-related__list">
        {related.map((item) => (
          <li key={item.key}>
            <Link className={`tw-mini tw-accent--${categoryOf(item).accent}`} to={item.path}>
              <span className="tw-mini__icon" aria-hidden="true">
                <FeatureIcon name={item.icon} size={20} />
              </span>
              <span className="tw-mini__text">
                <span className="tw-mini__title">{item.title}</span>
                <span className="tw-mini__desc">{item.summary}</span>
              </span>
              <FeatureIcon name="chevronRight" size={16} className="tw-mini__go" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
