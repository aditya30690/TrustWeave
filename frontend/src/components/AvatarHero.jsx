import { useEffect, useRef, useState } from 'react';
import poster640 from '../assets/hero/avatar-poster-640.webp';
import poster400 from '../assets/hero/avatar-poster-400.webp';
import { AVATAR_ENV_URL, AVATAR_URL } from './avatarAsset.js';
import './AvatarHero.css';

// Landing visual: a real textured 3D human (Microsoft Rocketbox avatar, MIT) rendered with three.js; half natural,
// half "synthetic reconstruction" (see avatarScene.js). The poster is a still render of the same model: it shows
// while the 3D scene loads and stays as the fallback when WebGL is unavailable, Save-Data is on, or loading fails.
// It is an illustration, never a detection result.

function canRender3D() {
  if (typeof window === 'undefined') return false;
  if (navigator.connection?.saveData) return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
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
    import('./avatarScene.js')
      .then(({ mountAvatar }) => {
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
