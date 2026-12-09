/**
 * How the two songs' sound is shaped during a transition: a 3-band EQ
 * (like a DJ mixer's) and a high-pass / low-pass filter, per song.
 */
import {
  STOP_FILTER_BRAKE,
  STOP_FILTER_OUT,
  type TransitionStyle,
} from './settings';

export interface Shape {
  /** Band gains, in dB. */
  low: number;
  mid: number;
  high: number;
  /** Filter cut-offs, in Hz (at their extremes, they let everything by). */
  highPass: number;
  lowPass: number;
  /** Its own sound's level (0 to 1), after the EQ (and loop). */
  level: number;
  /** How much of it goes into the echo (0 to 1), its feedback, its delay. */
  echo: number;
  feedback: number;
  echoTime: number;
}

export const LOW_HZ = 200;
export const MID_HZ = 1000;
export const HIGH_HZ = 3500;
const OPEN_HIGH_PASS = 10;
const OPEN_LOW_PASS = 20_000;

export const FLAT: Shape = {
  low: 0,
  mid: 0,
  high: 0,
  highPass: OPEN_HIGH_PASS,
  lowPass: OPEN_LOW_PASS,
  level: 1,
  echo: 0,
  feedback: 0,
  echoTime: 0.5,
};

/** Tape stop + filter in: the outgoing song's voice range, in Hz. */
const VOICE_LOW = 300;
const VOICE_HIGH = 3500;
/** A band "killed" on a DJ mixer. */
const KILL = -30;
/** When the basslines are swapped (share of the transition). */
const SWAP = 0.5;

/** From `from` to `to` (Hz) on a log scale, as `share` goes 0 to 1. */
const sweep = (from: number, to: number, share: number) =>
  from * ((to / from) ** Math.min(1, Math.max(0, share)));

/** Echo out: the song stops this far in; its echoes ring on. */
const ECHO_CUT = 0.25;

/**
 * The outgoing song's shape, `progress` (0 to 1) into the transition.
 * `fade`: its fade-out level there (for styles that fade after the EQ).
 */
export const outgoingShape = (
  style: TransitionStyle,
  progress: number,
  beat: number,
  fade: number,
): Shape => {
  const swapped = progress >= SWAP;
  switch (style) {
    case 'filter':
    case 'filter-stop':
      // Thins out from the bottom up; its bass goes at the swap.
      return {
        ...FLAT,
        low: swapped ? KILL : 0,
        mid: -6 * progress,
        highPass: sweep(20, 1500, progress ** 1.2),
      };
    case 'bass-swap':
      return {
        ...FLAT,
        low: swapped ? KILL : 0,
        mid: -4 * progress,
        high: -4 * progress,
      };
    case 'echo-out': {
      // Feeds the echo, then stops on a beat: the echoes (a beat apart)
      // carry on, fading, thinning out.
      const playing = progress < ECHO_CUT;
      return {
        ...FLAT,
        level: playing ? 1 : 0,
        echo: playing ? 0.7 : 0,
        feedback: 0.55,
        echoTime: beat,
        highPass: sweep(20, 800, (progress - ECHO_CUT) / (1 - ECHO_CUT)),
      };
    }
    case 'stop-filter': {
      // Narrowed to the voice range (no bass, no highs) over its filter
      // out; it stays narrowed through the tape stop.
      const share = Math.min(
        1,
        (progress * (STOP_FILTER_OUT + STOP_FILTER_BRAKE)) / STOP_FILTER_OUT,
      );
      return {
        ...FLAT,
        low: KILL * share,
        highPass: sweep(20, VOICE_LOW, share),
        lowPass: sweep(OPEN_LOW_PASS, VOICE_HIGH, share),
      };
    }
    case 'fireworks':
      // Its bass goes under the boom; it sinks behind the fireworks.
      return {
        ...FLAT,
        low: KILL * Math.min(1, progress * 8),
        lowPass: sweep(OPEN_LOW_PASS, 2500, progress),
      };
    case 'loop-out':
      // The loop fades out, thinning out in its second half.
      return {
        ...FLAT,
        level: fade,
        highPass: sweep(20, 600, (progress - 0.5) * 2),
      };
    default:
      return FLAT;
  }
};

/** The incoming song's shape, `progress` (0 to 1) into the transition. */
export const incomingShape = (
  style: TransitionStyle,
  progress: number,
): Shape => {
  const swapped = progress >= SWAP;
  switch (style) {
    case 'filter':
    case 'filter-stop':
    case 'stop-filter':
      // Muffled at first, opening up; its bass comes in at the swap.
      return {
        ...FLAT,
        low: swapped ? 0 : KILL,
        lowPass: sweep(400, OPEN_LOW_PASS, progress ** 0.8),
      };
    case 'bass-swap':
      return {
        ...FLAT,
        low: swapped ? 0 : KILL,
        mid: -4 * (1 - progress),
      };
    default:
      return FLAT;
  }
};

/**
 * When the incoming song takes over in a `length`-second transition
 * (seconds in): where its bass comes in, the outgoing song stops (echo
 * out) or starts braking (tape stop). None: no clear moment.
 */
export const takeoverAt = (style: TransitionStyle, length: number) => {
  switch (style) {
    case 'filter':
    case 'filter-stop':
    case 'bass-swap':
    case 'fade':
      return SWAP * length;
    case 'echo-out':
      return ECHO_CUT * length;
    case 'tape-stop':
      return 0;
    default:
      return undefined;
  }
};
