import { useInView } from '../hooks/useInView';
import './ScrollStory.css';

const STEPS = [
  {
    number: '01',
    title: 'Analyze',
    text: 'AI examines digital content for signals of authenticity and manipulation.',
  },
  {
    number: '02',
    title: 'Verify',
    text: 'Cryptographic fingerprints establish whether content has been altered.',
  },
  {
    number: '03',
    title: 'Trace',
    text: 'Digital provenance records reveal where content originated and how it changed.',
  },
  {
    number: '04',
    title: 'Weave',
    text: 'Multiple trust signals are combined into a unified trust model.',
  },
  {
    number: '05',
    title: 'Trust Score',
    text: 'An explainable score communicates the confidence and risk associated with the content.',
  },
];

function StoryStep({ step }) {
  const [ref, isInView] = useInView();

  return (
    <article
      ref={ref}
      className={`story-step ${isInView ? 'story-step--visible' : ''}`}
    >
      <span className="story-step__number">{step.number}</span>

      <div className="story-step__content">
        <h2>{step.title}</h2>
        <p>{step.text}</p>
      </div>
    </article>
  );
}

function ScrollStory() {
  return (
    <section className="scroll-story" id="trust-story">
      <div className="scroll-story__intro">
        <p className="scroll-story__eyebrow">
          FROM CONTENT TO CONFIDENCE
        </p>

        <h2 className="scroll-story__title">
          Digital content moves
          <br />
          faster than trust.
        </h2>
      </div>

      <div className="scroll-story__steps">
        {STEPS.map((step) => (
          <StoryStep key={step.number} step={step} />
        ))}
      </div>
    </section>
  );
}

export default ScrollStory;
