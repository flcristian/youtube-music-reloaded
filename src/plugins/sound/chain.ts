/**
 * The sound panel's audio: gain, low, mid, high, the graphic EQ, the DJ
 * filter, then a safety limiter (boosts never clip). It sits on the
 * master bus, so it applies to every song, crossfades included.
 */
import {
  onMasterBus,
  setMasterInsert,
} from '@/plugins/utils/renderer/master-bus';

import {
  BANDS,
  FILTER_DEAD_ZONE,
  flatSound,
  isFlat,
  type Sound,
} from './settings';

const BASS_HZ = 100;
const MID_HZ = 1000;
const MID_Q = 0.7;
const TREBLE_HZ = 8000;
/** One-octave bands. */
const BAND_Q = 1.41;
/** Filters, when off: let everything by. */
const OPEN_HIGH_PASS = 10;
const OPEN_LOW_PASS = 22_000;
/** DJ filter: how far each side sweeps (Hz), and its slight resonance. */
const LOW_PASS_FROM = 20_000;
const LOW_PASS_TO = 150;
const HIGH_PASS_FROM = 20;
const HIGH_PASS_TO = 5000;
const FILTER_Q = 1.2;
const LIMIT_THRESHOLD = -1;
const LIMIT_RATIO = 20;

const fromDb = (db: number) => 10 ** (db / 20);

/** From `from` to `to` (Hz) on a log scale, as `share` goes 0 to 1. */
const sweep = (from: number, to: number, share: number) =>
  Math.round(from * (to / from) ** share);

/** What the DJ filter does at this setting (-1 to 1). */
export const filterAt = (
  filter: number,
): { type: 'low-pass' | 'high-pass'; hz: number } | undefined => {
  if (Math.abs(filter) < FILTER_DEAD_ZONE) return undefined;
  return filter < 0
    ? { type: 'low-pass', hz: sweep(LOW_PASS_FROM, LOW_PASS_TO, -filter) }
    : { type: 'high-pass', hz: sweep(HIGH_PASS_FROM, HIGH_PASS_TO, filter) };
};

/**
 * The DJ filter setting (-1 to 1) that is this filter: the inverse of
 * `filterAt`.
 */
export const filterPosition = (type: 'low-pass' | 'high-pass', hz: number) => {
  const [from, to] =
    type === 'low-pass'
      ? [LOW_PASS_FROM, LOW_PASS_TO]
      : [HIGH_PASS_FROM, HIGH_PASS_TO];
  const share = Math.log(hz / from) / Math.log(to / from);
  const clamped = Math.min(1, Math.max(0, share));
  return type === 'low-pass' ? -clamped : clamped;
};

/** Whether this sound is heard, changing something. */
const isAudible = (sound: Sound | undefined): sound is Sound =>
  !!sound && !isFlat(sound);

/** Changing nothing. */
const FLAT = flatSound();

/** Stop where it is now (cancelling any glide), to go on from there. */
const hold = (param: AudioParam, now: number) => {
  const value = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(value, now);
};

interface Nodes {
  context: BaseAudioContext;
  preamp: GainNode;
  bass: BiquadFilterNode;
  mid: BiquadFilterNode;
  bands: BiquadFilterNode[];
  treble: BiquadFilterNode;
  highPass: BiquadFilterNode;
  lowPass: BiquadFilterNode;
  output: GainNode;
}

export class SoundChain {
  private nodes?: Nodes;
  /** The sound that's heard (`undefined`: none). */
  private sound?: Sound;
  private unlisten?: () => void;
  /** Whether it's on the master bus. */
  private inserted = false;
  /** When the fade in / out under way ends (audio clock), if one is. */
  private fadeEnd = 0;
  /** Takes it off the bus once a fade out ends. */
  private removeTimer?: ReturnType<typeof setTimeout>;

  start() {
    this.unlisten = onMasterBus((context) => {
      this.nodes = this.build(context);
      this.inserted = false;
      this.fadeEnd = 0;
      this.apply(0);
    });
  }

  stop() {
    this.unlisten?.();
    clearTimeout(this.removeTimer);
    setMasterInsert(undefined);
    this.inserted = false;
    this.nodes = undefined;
  }

  /**
   * Play this sound (`undefined`: none). With `fade` (seconds), glide
   * there that long: from flat when there was none, to flat (then off the
   * bus) when there's none, or from one sound to the other.
   */
  set(sound: Sound | undefined, fade = 0) {
    this.sound = sound;
    this.apply(fade);
  }

  private insert(insert: boolean) {
    const { nodes } = this;
    clearTimeout(this.removeTimer);
    this.inserted = insert && !!nodes;
    setMasterInsert(
      insert && nodes ? { input: nodes.preamp, output: nodes.output } : undefined,
    );
  }

  private apply(fade: number) {
    const { nodes, sound } = this;
    if (!nodes) return;
    const now = nodes.context.currentTime;
    // A change during a fade glides along with it, to its end.
    if (fade <= 0 && now < this.fadeEnd) fade = this.fadeEnd - now;
    const audible = isAudible(sound);
    if (fade <= 0) {
      this.fadeEnd = 0;
      // Off, or changing nothing: out of the way entirely.
      if (!audible) {
        this.insert(false);
        return;
      }
      // Quick, but without clicks.
      this.write(sound, (param, value) => {
        hold(param, now);
        param.setTargetAtTime(value, now, 0.02);
      });
      if (!this.inserted) this.insert(true);
      return;
    }
    if (!audible && !this.inserted) return;
    const end = now + fade;
    if (!this.inserted) {
      // Fading in: from flat.
      this.write(FLAT, (param, value) => {
        param.cancelScheduledValues(now);
        param.setValueAtTime(value, now);
      });
      this.insert(true);
    }
    // Gains in dB glide evenly; levels and frequencies on a log scale.
    this.write(audible ? sound : FLAT, (param, value, log) => {
      hold(param, now);
      if (log) param.exponentialRampToValueAtTime(value, end);
      else param.linearRampToValueAtTime(value, end);
    });
    this.fadeEnd = end;
    clearTimeout(this.removeTimer);
    if (!audible) {
      this.removeTimer = setTimeout(() => {
        if (!isAudible(this.sound)) {
          this.insert(false);
        }
      }, fade * 1000);
    }
  }

  /** Every parameter's value for this sound (`log`: a level or Hz). */
  private write(
    settings: Sound,
    to: (param: AudioParam, value: number, log: boolean) => void,
  ) {
    const nodes = this.nodes;
    if (!nodes) return;
    to(nodes.preamp.gain, fromDb(settings.preamp), true);
    to(nodes.bass.gain, settings.bass, false);
    to(nodes.mid.gain, settings.mid, false);
    to(nodes.treble.gain, settings.treble, false);
    nodes.bands.forEach((band, i) => to(band.gain, settings.bands[i] ?? 0, false));
    const filter = filterAt(settings.filter);
    to(
      nodes.highPass.frequency,
      filter?.type === 'high-pass' ? filter.hz : OPEN_HIGH_PASS,
      true,
    );
    to(
      nodes.lowPass.frequency,
      filter?.type === 'low-pass' ? filter.hz : OPEN_LOW_PASS,
      true,
    );
  }

  private build(context: BaseAudioContext): Nodes {
    const filter = (type: BiquadFilterType, frequency: number, q?: number) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = frequency;
      if (q !== undefined) node.Q.value = q;
      return node;
    };
    const preamp = context.createGain();
    const bass = filter('lowshelf', BASS_HZ);
    const mid = filter('peaking', MID_HZ, MID_Q);
    const bands = BANDS.map((hz) => filter('peaking', hz, BAND_Q));
    const treble = filter('highshelf', TREBLE_HZ);
    const highPass = filter('highpass', OPEN_HIGH_PASS, FILTER_Q);
    const lowPass = filter('lowpass', OPEN_LOW_PASS, FILTER_Q);
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = LIMIT_THRESHOLD;
    limiter.knee.value = 0;
    limiter.ratio.value = LIMIT_RATIO;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;
    // The compressor adds "makeup" gain; take it back out.
    const output = context.createGain();
    output.gain.value = fromDb(
      0.6 * (LIMIT_THRESHOLD - LIMIT_THRESHOLD / LIMIT_RATIO),
    );
    let last: AudioNode = preamp.connect(bass).connect(mid);
    for (const band of bands) last = last.connect(band);
    last.connect(treble).connect(highPass).connect(lowPass).connect(limiter);
    limiter.connect(output);
    return { context, preamp, bass, mid, bands, treble, highPass, lowPass, output };
  }
}
