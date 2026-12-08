import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchHistory } from '../api/verification';

// Loads the logged-in user's saved fingerprints and comparison reports.
//
// status: 'loading' | 'ready' | 'empty' | 'loggedout' | 'error'
// refresh() reloads the list. While it reloads, a list that is already on
// screen stays visible instead of flashing back to "loading".
export function useSavedHistory() {
  const [state, setState] = useState({ status: 'loading', items: [], comparisonsAvailable: true, imageReportsAvailable: true });
  const controllerRef = useRef(null);

  const run = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    fetchHistory(controller.signal)
      .then(({ items, comparisonsAvailable, imageReportsAvailable }) =>
        setState({ status: items.length ? 'ready' : 'empty', items, comparisonsAvailable, imageReportsAvailable }),
      )
      .catch((error) => {
        if (error instanceof ApiError && error.kind === 'aborted') return;
        const loggedOut = error instanceof ApiError && error.status === 401;
        setState({
          status: loggedOut ? 'loggedout' : 'error',
          // Why it failed (server unreachable, database unavailable), so the page can say so instead of guessing.
          message: !loggedOut && error instanceof ApiError ? error.message : '',
          items: [],
          comparisonsAvailable: true,
          imageReportsAvailable: true,
        });
      });
  }, []);

  useEffect(() => {
    run();
    return () => controllerRef.current?.abort();
  }, [run]);

  const refresh = useCallback(() => {
    setState((current) =>
      current.status === 'ready'
        ? current
        : { status: 'loading', items: [], comparisonsAvailable: true, imageReportsAvailable: true },
    );
    run();
  }, [run]);

  return [state, refresh];
}
