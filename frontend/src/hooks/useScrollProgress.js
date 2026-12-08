import { useEffect, useState } from 'react';

export function useScrollProgress() {
  const [scrollProgress, setScrollProgress] = useState(0);

  useEffect(() => {
    const updateScrollProgress = () => {
      const maxScroll =
        document.documentElement.scrollHeight -
        window.innerHeight;

      if (maxScroll <= 0) {
        setScrollProgress(0);
        return;
      }

      const progress =
        window.scrollY / maxScroll;

      setScrollProgress(
        Math.min(Math.max(progress, 0), 1)
      );
    };

    updateScrollProgress();

    window.addEventListener(
      'scroll',
      updateScrollProgress,
      { passive: true }
    );

    window.addEventListener(
      'resize',
      updateScrollProgress,
      { passive: true }
    );

    return () => {
      window.removeEventListener(
        'scroll',
        updateScrollProgress
      );

      window.removeEventListener(
        'resize',
        updateScrollProgress
      );
    };
  }, []);

  return scrollProgress;
}