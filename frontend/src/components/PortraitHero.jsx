import portrait800 from '../assets/hero/hero-portrait-800.webp';
import portrait440 from '../assets/hero/hero-portrait-440.webp';
import './PortraitHero.css';

// Landing illustration: a real studio photograph (Pexels License) of one face. The left half is left untouched
// ("authentic human"); the right half carries a light synthetic treatment (cool colour cast, a sparse landmark mesh
// and a slow scan line) to suggest an AI reconstruction. It is an illustration, never a live detection result.
// Points use the photo's own pixel grid (440 x 550) so the mesh stays on the face at every screen size.

const P = {
  forehead: [220, 150], hairline: [268, 148], temple: [296, 214], brow: [285, 210], browIn: [242, 207],
  eyeIn: [240, 231], eye: [258, 231], eyeOut: [280, 227], cheekIn: [257, 262], cheek: [292, 270],
  noseTop: [225, 227], nose: [220, 267], nostril: [235, 270], mouth: [216, 297], mouthOut: [242, 297],
  jaw: [280, 317], chinSide: [250, 335], chin: [220, 345],
};

const EDGES = [
  ['forehead', 'hairline'], ['hairline', 'temple'], ['temple', 'brow'], ['brow', 'browIn'], ['browIn', 'forehead'],
  ['browIn', 'eyeIn'], ['eyeIn', 'eye'], ['eye', 'eyeOut'], ['eyeOut', 'brow'], ['eyeOut', 'cheek'],
  ['temple', 'cheek'], ['eye', 'cheekIn'], ['cheekIn', 'cheek'], ['noseTop', 'eyeIn'], ['noseTop', 'nose'],
  ['nose', 'nostril'], ['nostril', 'cheekIn'], ['nostril', 'mouthOut'], ['mouth', 'mouthOut'], ['mouthOut', 'cheek'],
  ['cheek', 'jaw'], ['mouthOut', 'jaw'], ['jaw', 'chinSide'], ['mouthOut', 'chinSide'], ['chinSide', 'chin'],
  ['mouth', 'chin'],
];

export default function PortraitHero() {
  return (
    <figure className="portrait-hero" aria-hidden="true">
      <div className="portrait-hero__frame">
        <img
          className="portrait-hero__photo"
          src={portrait800}
          srcSet={`${portrait440} 440w, ${portrait800} 800w`}
          sizes="(max-width: 1023px) 70vw, 34vw"
          width="800"
          height="1000"
          alt=""
          decoding="async"
          fetchPriority="high"
        />
        <div className="portrait-hero__synthetic" />
        <svg className="portrait-hero__mesh" viewBox="0 0 440 550" preserveAspectRatio="xMidYMid slice">
          <line className="portrait-hero__split" x1="220" y1="40" x2="220" y2="520" />
          {EDGES.map(([a, b]) => (
            <line key={`${a}-${b}`} x1={P[a][0]} y1={P[a][1]} x2={P[b][0]} y2={P[b][1]} />
          ))}
          {Object.entries(P).map(([name, [x, y]]) => (
            <circle key={name} cx={x} cy={y} r="1.8" />
          ))}
        </svg>
        <div className="portrait-hero__scan" />
      </div>
      <figcaption className="portrait-hero__caption">
        <span><i className="portrait-hero__dot portrait-hero__dot--human" />Authentic human</span>
        <span><i className="portrait-hero__dot portrait-hero__dot--ai" />Synthetic reconstruction</span>
      </figcaption>
    </figure>
  );
}
