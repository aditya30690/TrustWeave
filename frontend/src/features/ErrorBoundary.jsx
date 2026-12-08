import { Component } from 'react';
import { Link } from 'react-router-dom';
import { isChunkLoadError, resetLazyPages } from './lazyPage.jsx';

// ---------------------------------------------------------------------------------------------------------------
// Error boundary with a recovery screen.
//
// It is an extra safety net, not a fix for bugs: it keeps one failing page from unmounting the whole app (which left
// a black screen that the browser's Back button could not leave). Give it a `resetKey` (the current path) so moving
// to another page with Back, Forward or a link clears the error and renders that page normally.
// ---------------------------------------------------------------------------------------------------------------

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.retry = this.retry.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // One clear log line with the real cause and the component stack, for debugging.
    console.error(`[TrustWeave] ${this.props.name || 'Page'} failed:`, error, info?.componentStack || '');
  }

  componentDidUpdate(previousProps) {
    if (this.state.error && previousProps.resetKey !== this.props.resetKey) {
      if (isChunkLoadError(this.state.error)) resetLazyPages();
      this.setState({ error: null });
    }
  }

  retry() {
    resetLazyPages();
    this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;

    const chunk = isChunkLoadError(error);
    return (
      <div className="tw-crash" role="alert" data-testid="error-boundary">
        <div className="tw-crash__card">
          <span className="tw-crash__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3l7 3v5c0 4.6-3 8-7 10-4-2-7-5.4-7-10V6l7-3z" />
              <path d="M12 8.5v4M12 15.5v.1" />
            </svg>
          </span>
          <h1 className="tw-crash__title">{chunk ? 'This page could not be loaded' : 'Something went wrong on this page'}</h1>
          <p className="tw-crash__text">
            {chunk
              ? 'Part of the page could not be downloaded. This can happen after a connection problem or after TrustWeave was updated. Your session and your saved records are safe.'
              : 'This page ran into an unexpected problem. Your session and your saved records are safe, and the rest of TrustWeave still works.'}
          </p>
          <div className="tw-crash__actions">
            <button type="button" className="tw-crash__btn tw-crash__btn--primary" onClick={this.retry}>
              Try again
            </button>
            <Link className="tw-crash__btn" to="/dashboard">
              Go to dashboard
            </Link>
            {chunk && (
              <button type="button" className="tw-crash__btn" onClick={() => window.location.reload()}>
                Reload page
              </button>
            )}
          </div>
          <details className="tw-crash__details">
            <summary>Technical details</summary>
            <code>{String(error?.message || error).slice(0, 400)}</code>
          </details>
        </div>
      </div>
    );
  }
}
