// Behaviour of the landing-page face: irregular blinks (sometimes double or partial), gaze shifts with small
// fixational movements, eyelids that follow the gaze down, breathing, slow idle head motion, restrained cursor
// following and rare, subtle micro-expressions (brow raise, brow furrow, a hint of a smile).
//
// Pure maths, no three.js: step() returns the head pose (radians, scene units) and the morph weights. The weights
// only change while something is happening, so the CPU morph update (cpuMorph.js) idles most of the time.

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (v) => v * v * (3 - 2 * v);
const between = (min, max) => min + Math.random() * (max - min);
// exponential approach that is independent of the frame rate
const approach = (from, to, rate, dt) => from + (to - from) * (1 - Math.exp(-rate * dt));

const EXPRESSIONS = ['brow_raise', 'brow_furrow', 'smile_hint'];
const EXPRESSION_PEAK = { brow_raise: [0.35, 0.75], brow_furrow: [0.3, 0.6], smile_hint: [0.35, 0.8] };

export function createFaceAnimator() {
  const state = {
    started: null,
    // blinking
    nextBlink: between(1.2, 3),
    blinkStart: -10,
    blinkDepth: 1,
    blinkSecond: false, // a quick second blink follows
    // gaze (-1..1 in each axis; +x = toward the viewer's right, +y = up)
    gaze: { x: 0, y: 0 },
    gazeTarget: { x: 0, y: 0 },
    nextSaccade: between(0.8, 2),
    // head
    head: { x: 0, y: 0 },
    // micro-expressions
    expression: null, // { name, start, attack, hold, release, peak }
    nextExpression: between(4, 8),
    weights: Object.fromEntries(EXPRESSIONS.map((name) => [name, 0])),
  };

  function blinkAmount(t) {
    const s = t - state.blinkStart;
    if (s < 0) return 0;
    const close = 0.075;
    const hold = 0.035;
    const open = 0.16;
    let v = 0;
    if (s < close) v = smooth(s / close);
    else if (s < close + hold) v = 1;
    else if (s < close + hold + open) v = 1 - smooth((s - close - hold) / open);
    return v * state.blinkDepth;
  }

  function updateBlink(t) {
    if (t < state.nextBlink) return;
    state.blinkStart = t;
    if (state.blinkSecond) {
      state.blinkSecond = false;
      state.nextBlink = t + between(2.2, 6.5);
      return;
    }
    const roll = Math.random();
    state.blinkDepth = roll < 0.12 ? between(0.55, 0.75) : 1; // occasional partial blink
    state.blinkSecond = roll > 0.86; // occasional double blink
    // irregular rhythm: mostly 2-5 s, sometimes a long stare
    state.nextBlink = state.blinkSecond ? t + between(0.32, 0.45) : t + (Math.random() < 0.2 ? between(5.5, 8) : between(2, 5));
  }

  function updateGaze(t, dt, pointer) {
    if (pointer) {
      // look at the cursor (restrained), with tiny fixational movements
      state.gazeTarget.x = Math.max(-0.75, Math.min(0.75, pointer.x * 0.9));
      state.gazeTarget.y = Math.max(-0.6, Math.min(0.5, -pointer.y * 0.7));
    } else if (t >= state.nextSaccade) {
      // idle: mostly near the viewer, sometimes a glance aside or down, then back
      const roll = Math.random();
      if (roll < 0.5) {
        state.gazeTarget = { x: between(-0.12, 0.12), y: between(-0.08, 0.1) };
      } else if (roll < 0.8) {
        state.gazeTarget = { x: between(-0.55, 0.55), y: between(-0.2, 0.2) };
      } else {
        state.gazeTarget = { x: between(-0.3, 0.3), y: between(-0.5, -0.25) }; // a thoughtful look down
      }
      state.nextSaccade = t + between(0.7, 3.2);
      // a large gaze change often comes with a blink
      if (Math.abs(state.gazeTarget.x - state.gaze.x) > 0.4 && Math.random() < 0.45 && t - state.blinkStart > 0.6) {
        state.nextBlink = t;
      }
    }
    // saccades are fast (~ 40 ms), never linear drifts
    state.gaze.x = approach(state.gaze.x, state.gazeTarget.x, 26, dt);
    state.gaze.y = approach(state.gaze.y, state.gazeTarget.y, 26, dt);
  }

  function updateExpression(t) {
    if (!state.expression && t >= state.nextExpression) {
      const name = EXPRESSIONS[Math.floor(Math.random() * EXPRESSIONS.length)];
      const [lo, hi] = EXPRESSION_PEAK[name];
      state.expression = { name, start: t, attack: between(0.5, 0.9), hold: between(0.8, 2.4), release: between(0.9, 1.6), peak: between(lo, hi) };
    }
    const e = state.expression;
    EXPRESSIONS.forEach((name) => {
      state.weights[name] = 0;
    });
    if (!e) return;
    const s = t - e.start;
    let v;
    if (s < e.attack) v = smooth(s / e.attack);
    else if (s < e.attack + e.hold) v = 1;
    else v = 1 - smooth(clamp01((s - e.attack - e.hold) / e.release));
    state.weights[e.name] = v * e.peak;
    if (s >= e.attack + e.hold + e.release) {
      state.weights[e.name] = 0;
      state.expression = null;
      state.nextExpression = t + between(5, 12);
    }
  }

  /**
   * @param t        seconds since start
   * @param dt       seconds since the previous frame (clamped by the caller)
   * @param pointer  { x, y } in -1..1 screen coordinates (y down) while the user moves the cursor, else null
   * @param flags    { blink, look, motion, expression } switches
   */
  function step(t, dt, pointer, flags) {
    if (state.started === null) state.started = t;
    const time = t - state.started;

    if (flags.blink) updateBlink(time);
    if (flags.look) updateGaze(time, dt, pointer);
    else {
      state.gaze.x = approach(state.gaze.x, 0, 8, dt);
      state.gaze.y = approach(state.gaze.y, 0, 8, dt);
    }
    if (flags.expression) updateExpression(time);
    else EXPRESSIONS.forEach((name) => {
      state.weights[name] = 0;
    });

    // head: slow layered idle motion plus a restrained turn toward the gaze/cursor
    let targetX = 0.01; // a very slight downward look into the camera
    let targetY = 0;
    let roll = 0;
    let lift = 0;
    if (flags.motion) {
      targetY = Math.sin(time * 0.13) * 0.045 + Math.sin(time * 0.31 + 1.3) * 0.015 + state.gaze.x * 0.06;
      targetX = Math.sin(time * 0.11 + 0.7) * 0.018 - state.gaze.y * 0.035;
      roll = Math.sin(time * 0.09 + 2.1) * 0.012;
      if (pointer) {
        targetY += pointer.x * 0.09;
        targetX += pointer.y * 0.05;
      }
      // breathing (~ 15 breaths a minute): a gentle rise with a matching slight nod
      const breath = Math.sin(time * 1.57);
      lift = breath * 0.006;
      targetX += breath * 0.004;
    }
    state.head.x = approach(state.head.x, targetX, 2.2, dt);
    state.head.y = approach(state.head.y, targetY, 2.2, dt);

    // eye morphs; the upper lids follow a downward gaze a little (as real lids do)
    const gx = state.gaze.x;
    const gy = state.gaze.y;
    const lidFollow = Math.max(0, -gy) * 0.2;
    const blink = Math.max(blinkAmount(time), lidFollow);
    const morphs = {
      blink_left: blink,
      blink_right: blink,
      // same mapping and ranges as the previous, verified version (look_right = toward the viewer's right)
      look_right: Math.max(0, gx) * 0.6,
      look_left: Math.max(0, -gx) * 0.6,
      look_up: Math.max(0, gy) * 0.45,
      look_down: Math.max(0, -gy) * 0.45,
      ...state.weights,
    };
    return { head: { x: state.head.x, y: state.head.y, z: roll, lift }, morphs };
  }

  return { step };
}
