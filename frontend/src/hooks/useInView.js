import { useEffect, useRef, useState } from 'react';

export function useInView(options = {}) {
  const ref = useRef(null);
  const [isInView, setIsInView] = useState(false);
  // Callers pass a new object literal on every render; keying the effect on its contents keeps one observer per
  // element instead of disconnecting and recreating it after every render.
  const optionsKey = JSON.stringify(options);

  useEffect(() => {
    const parsed = JSON.parse(optionsKey);
    const element = ref.current;

    if (!element) {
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
  }, [optionsKey]);

  return [ref, isInView];
}