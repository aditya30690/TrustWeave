import { lazy } from 'react';

// ---------------------------------------------------------------------------------------------------------------
// Lazy pages that can really be retried.
//
// React.lazy() remembers a failed import for ever, so a page whose code could not be downloaded once (network blip,
// dev-server restart, a new deployment that replaced the file) would stay broken until a full reload. lazyPage()
// retries the download once after a short pause, and resetLazyPages() lets the error screen's "Try again" button
// create fresh lazy components, so the page can be loaded again without reloading the whole site.
// ---------------------------------------------------------------------------------------------------------------

const resetters = new Set();

function withOneRetry(factory) {
  return () =>
    factory().catch(
      (error) =>
        new Promise((resolve, reject) => {
          window.setTimeout(() => factory().then(resolve, () => reject(error)), 600);
        }),
    );
}

export function lazyPage(factory) {
  let LazyComponent = lazy(withOneRetry(factory));
  resetters.add(() => {
    LazyComponent = lazy(withOneRetry(factory));
  });
  function LazyPage(props) {
    return <LazyComponent {...props} />;
  }
  return LazyPage;
}

export function resetLazyPages() {
  resetters.forEach((reset) => reset());
}

export function isChunkLoadError(error) {
  const text = `${error?.name || ''} ${error?.message || ''}`;
  return /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk|error loading dynamically/i.test(text);
}
