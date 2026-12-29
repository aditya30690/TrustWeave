import { useEffect, useRef, useState } from 'react';
import poster640 from '../assets/hero/avatar-poster-640.webp';
import poster400 from '../assets/hero/avatar-poster-400.webp';
import { AVATAR_ENV_URL, AVATAR_URL } from './avatarAsset.js';
import './AvatarHero.css';

// Landing visual: a real textured 3D human (Microsoft Rocketbox avatar, MIT) rendered with three.js; half natural,
// half "synthetic reconstruction" (see avatarScene.js). The poster is a still render of the same model: it shows
// while the 3D scene loads and stays as the fallback when WebGL is unavailable, Save-Data is on, or loading fails.
// It is an illustration, never a detection result.

// A cheap check only: creating a throw-away WebGL context here would block the very first render. If WebGL turns
// out to be unusable, mountAvatar reports it and the poster stays (onFail -> fallback).
function canRender3D() {
  if (typeof window === 'undefined') return false;
  if (navigator.connection?.saveData) return false;
  return typeof window.WebGLRenderingContext !== 'undefined';
}

export default function AvatarHero() {
  const stage = useRef(null);
  const [mode, setMode] = useState(() => (canRender3D() ? 'loading' : 'fallback'));
  const live = mode !== 'fallback';

  useEffect(() => {
    if (!live) return undefined;
    let dispose = () => {};
    let cancelled = false;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    // The poster is already on screen, so the 3D scene (three.js parsing, model decoding, shader compilation) waits
    // until the page has finished loading and the main thread is idle: opening the page stays smooth.
    const afterLoad = new Promise((resolve) => {
      if (document.readyState === 'complete') resolve();
      else window.addEventListener('load', resolve, { once: true });
    }).then(() => new Promise((resolve) => {
      if (window.requestIdleCallback) window.requestIdleCallback(resolve, { timeout: 1500 });
      else setTimeout(resolve, 200);
    }));
    afterLoad
      .then(() => (cancelled ? null : import('./avatarScene.js')))
      .then((module) => {
        if (!module) return;
        const { mountAvatar } = module;
        if (cancelled || !stage.current) return;
        dispose = mountAvatar(stage.current, {
          modelUrl: AVATAR_URL,
          envUrl: AVATAR_ENV_URL,
          reducedMotion,
          onReady: () => !cancelled && setMode('ready'),
          onFail: () => {
            if (cancelled) return;
            dispose();
            setMode('fallback');
          },
        });
      })
      .catch(() => !cancelled && setMode('fallback'));
    return () => {
      cancelled = true;
      dispose();
    };
  }, [live]);

  return (
    <figure className={`avatar-hero avatar-hero--${mode}`} aria-hidden="true">
      <div className="avatar-hero__stage" ref={stage}>
        <img
          className="avatar-hero__poster"
          src={poster640}
          srcSet={`${poster400} 400w, ${poster640} 640w`}
          sizes="(max-width: 1023px) 80vw, 36vw"
          width="640"
          height="800"
          alt=""
          decoding="async"
          fetchPriority="high"
        />
        <div className="avatar-hero__poster-tint" />
      </div>
      <figcaption className="avatar-hero__caption">
        <span><i className="avatar-hero__dot avatar-hero__dot--human" />Authentic human</span>
        <span><i className="avatar-hero__dot avatar-hero__dot--ai" />Synthetic reconstruction</span>
        <span className="avatar-hero__hint">Illustrative effect, not a detection result</span>
        {mode === 'ready' && <span className="avatar-hero__hint">Drag to rotate</span>}
      </figcaption>
    </figure>
  );
}
