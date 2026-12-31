import { useEffect, useRef, useState } from 'react';

// Visible from the start when the reveal cannot or should not run: without IntersectionObserver (older browsers and
// some embedded web views) the content would otherwise stay hidden, and with reduced motion there is nothing to
// animate, so the content should not wait for a scroll.
function revealsImmediately() {
  if (typeof window === 'undefined') return false;
  if (typeof window.IntersectionObserver !== 'function') return true;
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

export function useInView(options = {}) {
  const ref = useRef(null);
  const [isInView, setIsInView] = useState(revealsImmediately);
  // Callers pass a new object literal on every render; keying the effect on its contents keeps one observer per
  // element instead of disconnecting and recreating it after every render.
  const optionsKey = JSON.stringify(options);

  useEffect(() => {
    const parsed = JSON.parse(optionsKey);
    const element = ref.current;

    if (!element || isInView) {
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsInView(true);
          observer.unobserve(element);
        }
      },
      {
        threshold: 0.15,
        ...parsed,
      }
    );

    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [optionsKey, isInView]);

  return [ref, isInView];
}
