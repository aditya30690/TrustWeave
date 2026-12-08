import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/verification';

// One request at a time: status, upload progress, a readable error, and cancel on unmount. A newer request cancels
// the previous one, and a late answer from a replaced request is ignored, so results never overwrite each other.
const INITIAL = { status: 'idle', progress: { phase: 'uploading', percent: 0 }, error: '', data: null };

export function useRequest() {
  const [state, setState] = useState(INITIAL);
  const controller = useRef(null);

  useEffect(() => () => controller.current?.abort(), []);

  const reset = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setState(INITIAL);
  }, []);

  const run = async (call) => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setState({ ...INITIAL, status: 'busy' });
    try {
      const data = await call({
        signal: current.signal,
        onProgress: (progress) => setState((s) => (s.status === 'busy' ? { ...s, progress } : s)),
      });
      if (controller.current !== current) return;
      setState({ ...INITIAL, status: 'done', data });
    } catch (err) {
      if ((err instanceof ApiError && err.kind === 'aborted') || controller.current !== current) return;
      setState({
        ...INITIAL,
        status: 'error',
        error: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.',
      });
    }
  };

  return { ...state, run, reset };
}
