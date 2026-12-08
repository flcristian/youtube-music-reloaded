/**
 * Auto DJ (the sound): while it's on, songs are mixed by the crossfade
 * plugin (best parts, best-matching next song, its transitions), and here:
 * - the low and high end are balanced per song: the music is measured as
 *   it plays, and a song light on bass (or dull, or harsh) is corrected
 *   towards a typical club mix;
 * - now and then, going into a new phrase, a DJ move (filters, a bass cut,
 *   an echo throw, a reverb wash), shaped by the music: a big change at the
 *   phrase start gets a longer, deeper build and a punchy return; a small
 *   one a short, light move that eases back.
 * It sits on the master bus before the sound panel's own sound, and ends
 * in a limiter (its boosts never clip).
 */
import { t } from '@/i18n';
import {
  clockTime,
  getDjFeatures,
  logAutoDj,
} from '@/plugins/utils/renderer/dj-registry';
import {
  masterInput,
  onMasterBus,
  setMasterInsert,
} from '@/plugins/utils/renderer/master-bus';
import {
  BAR,
  marksBetween,
  PHRASE,
  type Tempo,
  tempoCache,
} from '@/plugins/waveform-seekbar/tempo';

import { AUTO_DJ_MOVES, type Move, type SoundSettings } from './settings';

import type { MusicPlayer } from '@/types/music-player';

export type { Move } from './settings';

const BASS_HZ = 100;
const TREBLE_HZ = 8000;
/** The bass cut move: everything under this goes. */
const KILL_HZ = 250;
/** Gentle: little resonance, so sweeps stay smooth. */
const FILTER_Q = 0.9;
const LIMIT_THRESHOLD = -1;
const LIMIT_RATIO = 20;

/**
 * Measured bands (Hz), and where a typical club mix has them (dB per
 * octave, against the mids).
 */
const LOW: [number, number] = [40, 160];
const MID: [number, number] = [250, 2000];
const HIGH: [number, number] = [4000, 14_000];
const TARGET_LOW = 5;
const TARGET_HIGH = -9;
/**
 * Most it boosts / cuts, in dB (the bass boost counts what the sound
 * panel's heard side already adds to the lows).
 */
const MAX_BASS_BOOST = 5;
const MAX_TREBLE_BOOST = 4;
const MAX_CUT = 6;
/** Only this share of the gap to the target is made up (never overdone). */
const CORRECTION = 0.7;
/**
 * The song's energy is averaged over about this long (s), so its loud parts
 * count most; passages this much (dB) under its loud level (breakdowns,
 * intros) aren't measured at all.
 */
const MEASURE_SECONDS = 15;
const GATE = 10;
/** How fast (dB/s) the loud level remembered falls back. */
const LOUD_DECAY = 0.5;
/** Seconds of music measured before it corrects anything. */
const MIN_MEASURED = 6;
const EQ_GLIDE = 3;
/** Quieter than this (dB) is silence: not measured. */
const SILENCE = -75;
/** Measured this long (s) on a song, its correction is logged. */
const SETTLED = 12;

const TICK = 500;
/** No move this soon (s) into a song's part, or this close to its end. */
const MOVE_AFTER_START = 20;
const MOVE_BEFORE_END = 12;
/** Played time drifting this far (s) from the plan: the move is called off. */
const DRIFT = 0.4;
/** How long (s) the sound takes back to neutral when it is. */
const RELEASE = 0.6;
/** Fading the whole thing out when turned off. */
const ENGAGE = 1;

/** The reverb: a made-up room this long (s). */
const REVERB_SECONDS = 2.8;

type Kind = 'highPass' | 'lowPass' | 'kill' | 'echo' | 'reverb';

/**
 * Each move: what it moves, how far (light to deep: Hz for the filters, dB
 * for the bass cut, send level for echo / reverb), the builds it may take
 * into the phrase start (beats), how long it takes back after it (beats:
 * punchy on a big change, smooth on a small one), how long the echo /
 * reverb rings on (beats), and how often it's picked.
 */
interface MoveShape {
  kind: Kind;
  light: number;
  deep: number;
  builds: number[];
  punchy: number;
  smooth: number;
  ring?: number;
  weight: number;
}

const SHAPES: Record<Move, MoveShape> = {
  'low-pass-dip': {
    kind: 'lowPass',
    light: 1400,
    deep: 450,
    builds: [4, 8, 8, 16],
    punchy: 2,
    smooth: 8,
    weight: 2,
  },
  'low-pass-sweep': {
    kind: 'lowPass',
    light: 900,
    deep: 250,
    builds: [8, 16, 16, 32],
    punchy: 4,
    smooth: 16,
    weight: 2,
  },
  'high-pass-build': {
    kind: 'highPass',
    light: 300,
    deep: 1100,
    builds: [8, 16, 16, 32],
    punchy: 0.5,
    smooth: 8,
    weight: 1,
  },
  'bass-cut': {
    kind: 'kill',
    light: -14,
    deep: -28,
    builds: [2, 4, 4, 8],
    punchy: 0.1,
    smooth: 2,
    weight: 1,
  },
  'echo-throw': {
    kind: 'echo',
    light: 0.45,
    deep: 0.85,
    builds: [1, 2, 2, 4],
    punchy: 0.1,
    smooth: 1,
    ring: 8,
    weight: 1,
  },
  'reverb-wash': {
    kind: 'reverb',
    light: 0.3,
    deep: 0.75,
    builds: [4, 8, 8, 16],
    punchy: 0.1,
    smooth: 2,
    ring: 4,
    weight: 1,
  },
};

/** Where each rests: filters open, no cut, no send. */
const REST: Record<Kind, number> = {
  highPass: 30,
  lowPass: 20_000,
  kill: 0,
  echo: 0,
  reverb: 0,
};
const LOG_KINDS = new Set<Kind>(['highPass', 'lowPass']);

/** How a move goes this time, worked out from the music. */
export interface MovePlan {
  move: Move;
  /** Beats: building, and coming back. */
  build: number;
  back: number;
  /** 0 (light) to 1 (deep). */
  depth: number;
  /** How big the change at the phrase start is (0 to 1). */
  impact: number;
}

/** What the sound side is doing, for the Auto DJ view. */
export interface AutoDjSoundStatus {
  on: boolean;
  eq: boolean;
  /** The low / high end correction now, in dB. */
  bass: number;
  treble: number;
  /** Measured, against the mids (dB per octave), and the targets. */
  lowVsMid?: number;
  highVsMid?: number;
  targetLow: number;
  targetHigh: number;
  /** The move coming up or under way (song seconds), and how it goes. */
  move?: MovePlan & { from: number; at: number; end: number };
  /** A move asked for, waiting for its phrase. */
  cued?: Move;
  /** Where the playing song is in its phrase. */
  phrase?: {
    bpm: number;
    /** Song time the phrase started (if clear), and the beat in it (0–31). */
    start?: number;
    beat?: number;
    beatLength: number;
    /** No clear phrases: every 8 bars from clear bar starts. */
    guessed?: boolean;
  };
}

const logKey = (name: string) => `plugins.sound.auto-dj.log.${name}`;
export const moveName = (move: Move) =>
  t(`plugins.sound.auto-dj.moves.${move}`);

/** Beats as words: "2 bars", "1 beat", "instantly". */
export const beatsText = (beats: number) => {
  const unit = (name: string, count: number) =>
    t(`plugins.sound.auto-dj.units.${count === 1 ? name : `${name}s`}`, {
      count: String(Number.isInteger(count) ? count : count.toFixed(1)),
    });
  if (beats >= 4 && beats % 4 === 0) return unit('bar', beats / 4);
  if (beats >= 1) return unit('beat', Math.round(beats * 2) / 2);
  return t('plugins.sound.auto-dj.units.instant');
};

export const depthText = (depth: number) =>
  t(
    `plugins.sound.auto-dj.depth.${
      depth < 0.34 ? 'light' : depth < 0.67 ? 'medium' : 'deep'
    }`,
  );

/** Slow at both ends. */
const ease = (share: number) => 0.5 - (0.5 * Math.cos(Math.PI * share));
const CURVE_POINTS = 96;

/**
 * Glide `param` from `from` to `to`, easing in and out (on a log scale for
 * frequencies, so it sounds even).
 */
const glide = (
  param: AudioParam,
  from: number,
  to: number,
  start: number,
  seconds: number,
  log: boolean,
) => {
  const values = new Float32Array(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const share = ease(i / (CURVE_POINTS - 1));
    values[i] = log
      ? from * ((to / from) ** share)
      : from + ((to - from) * share);
  }
  param.setValueCurveAtTime(values, start, Math.max(0.02, seconds));
};

interface Nodes {
  context: BaseAudioContext;
  analyser: AnalyserNode;
  input: GainNode;
  bass: BiquadFilterNode;
  treble: BiquadFilterNode;
  kill: BiquadFilterNode;
  highPass: BiquadFilterNode;
  lowPass: BiquadFilterNode;
  echoSend: GainNode;
  echoDelay: DelayNode;
  echoFeedback: GainNode;
  reverbSend: GainNode;
  output: GainNode;
}

interface Planned extends MovePlan {
  videoId: string;
  /** Song times: it starts building, the phrase start, it's over. */
  from: number;
  at: number;
  end: number;
  /** Song time and audio clock when it was planned (to spot a seek). */
  songTime: number;
  clock: number;
  rate: number;
}

const fromDb = (db: number) => 10 ** (db / 10);
const toDb = (power: number) => 10 * Math.log10(Math.max(power, 1e-20));
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const between = (from: number, to: number, share: number, log: boolean) =>
  log ? from * ((to / from) ** share) : from + ((to - from) * share);

/**
 * Stop where it is now (cancelling any glide, even one under way), to go
 * on from there.
 */
const hold = (param: AudioParam, now: number) => {
  if (typeof param.cancelAndHoldAtTime === 'function') {
    param.cancelAndHoldAtTime(now);
    return;
  }
  const value = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(value, now);
};

/** Index of the first beat at or after `time`. */
const beatIndex = (beats: Float32Array, time: number) => {
  let low = 0;
  let high = beats.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (beats[middle] < time) low = middle + 1;
    else high = middle;
  }
  return low;
};

const averageOf = (values: Float32Array, from: number, to: number) => {
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, from); i < Math.min(values.length, to); i++) {
    sum += values[i];
    count++;
  }
  return count ? sum / count : 0;
};

/** A song's average section change (to compare one phrase start with). */
const sectionMeans = new WeakMap<Tempo, number>();
const sectionMean = (tempo: Tempo) => {
  let mean = sectionMeans.get(tempo);
  if (mean === undefined) {
    mean = averageOf(tempo.sectionChange, 0, tempo.sectionChange.length);
    sectionMeans.set(tempo, mean);
  }
  return mean;
};

/**
 * How big the change is at the phrase start at song time `at` (0 to 1):
 * how much the sound changes there, against the song's usual, and whether
 * the beat comes in harder after it.
 */
const impactAt = (tempo: Tempo, at: number) => {
  const index = beatIndex(tempo.beats, at - 0.05);
  const change =
    (tempo.sectionChange[index] ?? 0) / (sectionMean(tempo) || 1e-9);
  const before = averageOf(tempo.kick, index - 8, index);
  const after = averageOf(tempo.kick, index, index + 8);
  const rise = Math.log2((after + 1e-6) / (before + 1e-6));
  return clamp(((change - 0.8) / 1.6) + clamp(rise / 2, -0.3, 0.5), 0, 1);
};

/** A song's tempo (whichever of its versions' ids it's known under). */
const tempoFor = (videoId: string) =>
  getDjFeatures()?.tempoOf(videoId) ?? tempoCache.get(videoId) ?? undefined;

/**
 * Phrase starts between `from` and `to` (song seconds). Where the song's
 * phrases are unclear: clear bar starts, every 8 bars; failing those, every
 * 32 beats (`guessed`).
 */
const phraseStarts = (tempo: Tempo, from: number, to: number) => {
  const marks = marksBetween(tempo, from, to, PHRASE);
  if (marks.length) return { marks, guessed: false };
  const every8Bars = (mark: number) =>
    Math.floor(beatIndex(tempo.beats, mark - 0.01) / BAR) % (PHRASE / BAR) ===
    0;
  const bars = marksBetween(tempo, from, to, BAR).filter(every8Bars);
  if (bars.length) return { marks: bars, guessed: true };
  // Not even clear bars: the beat grid, every 32 beats.
  const beats = marksBetween(tempo, from, to, 1).filter(
    (mark) => beatIndex(tempo.beats, mark - 0.01) % PHRASE === 0,
  );
  return { marks: beats, guessed: true };
};

const jitter = (amount: number) => (Math.random() * 2 - 1) * amount;

/** How this move goes into this phrase start. */
const planMove = (move: Move, tempo: Tempo, at: number): MovePlan => {
  const shape = SHAPES[move];
  const impact = impactAt(tempo, at);
  // Long builds drag in slow songs: their longest option is left out.
  const options = tempo.bpm < 100 ? shape.builds.slice(0, -1) : shape.builds;
  const index = Math.round(
    clamp((impact * (options.length - 1)) + jitter(0.7), 0, options.length - 1),
  );
  const depth = clamp(impact + jitter(0.2), 0, 1);
  const raw =
    between(shape.smooth, shape.punchy, clamp(impact + jitter(0.15), 0, 1), true) *
    (1 + jitter(0.2));
  // Whole beats (quarter beats when it's that quick).
  const back = raw >= 1 ? Math.round(raw) : Math.max(0.1, Math.round(raw * 4) / 4);
  return { move, build: options[index], back, depth, impact };
};

export class AutoDjSound {
  private nodes?: Nodes;
  private unlisten?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private removeTimer?: ReturnType<typeof setTimeout>;
  private api?: MusicPlayer;
  private on = false;
  private spectrum?: Float32Array<ArrayBuffer>;
  /** Averaged band energy (per octave), once measured. */
  private low?: number;
  private mid?: number;
  private high?: number;
  /** The song's loud level (dB, mids), for the gate. */
  private loud = -Infinity;
  /** What the sound panel's heard side adds to the lows (dB, ≥ 0). */
  private userLows = 0;
  private planned?: Planned;
  /** A move asked for, done at the next phrase it fits. */
  private cued?: Move;
  /** Song time before which no new move starts. */
  private quietUntil = 0;
  private lastVideo?: string;
  /** Seconds measured on the playing song (its correction logged once). */
  private measured = 0;
  private moves: Move[] = [...AUTO_DJ_MOVES];
  private amount = 0.45;
  private eq = true;

  start() {
    this.unlisten = onMasterBus((context) => {
      this.nodes = this.build(context);
      if (this.on) this.engage();
    });
  }

  stop() {
    this.set(false);
    this.unlisten?.();
    clearTimeout(this.removeTimer);
    setMasterInsert(undefined, 'auto-dj');
    if (this.nodes) {
      try {
        masterInput(this.nodes.context).disconnect(this.nodes.analyser);
      } catch {}
    }
    this.nodes = undefined;
  }

  /** Its options: the moves it may do, how often, and the auto EQ. */
  configure(settings: SoundSettings) {
    this.moves = settings.autoDjMoves;
    this.amount = settings.autoDjAmount;
    const eq = settings.autoDjEq;
    if (eq === this.eq) return;
    this.eq = eq;
    const nodes = this.nodes;
    if (!eq && nodes) {
      const now = nodes.context.currentTime;
      nodes.bass.gain.setTargetAtTime(0, now, EQ_GLIDE / 3);
      nodes.treble.gain.setTargetAtTime(0, now, EQ_GLIDE / 3);
    }
  }

  /**
   * How much the sound panel's heard side lifts the lows (dB): Auto DJ's
   * bass boost leaves room for it.
   */
  setUserLows(db: number) {
    this.userLows = Math.max(0, db);
  }

  setApi(api: MusicPlayer) {
    this.api = api;
  }

  /** Do this move at the next phrase it fits (again: never mind). */
  cue(move: Move) {
    this.cued = this.cued === move ? undefined : move;
  }

  /** Turn Auto DJ on / off (songs and sound). */
  set(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    if (on) {
      this.timer = setInterval(() => this.tick(), TICK);
      this.engage();
      this.tick();
    } else {
      clearInterval(this.timer);
      this.timer = undefined;
      this.cued = undefined;
      getDjFeatures()?.setAutoDj(false);
      this.disengage();
    }
  }

  private engage() {
    const nodes = this.nodes;
    if (!nodes) return;
    clearTimeout(this.removeTimer);
    // Neutral when it goes in, so nothing changes until it measures.
    setMasterInsert({ input: nodes.input, output: nodes.output }, 'auto-dj');
    this.low = this.mid = this.high = undefined;
    this.loud = -Infinity;
    this.measured = 0;
  }

  /** Everything back to neutral, then off the bus. */
  private disengage() {
    const nodes = this.nodes;
    this.planned = undefined;
    if (!nodes) return;
    const now = nodes.context.currentTime;
    for (const [param, value] of this.neutral(nodes, true)) {
      hold(param, now);
      param.setTargetAtTime(value, now, ENGAGE / 4);
    }
    clearTimeout(this.removeTimer);
    // After the echoes and reverb have rung out.
    this.removeTimer = setTimeout(() => {
      if (!this.on) setMasterInsert(undefined, 'auto-dj');
    }, (REVERB_SECONDS + ENGAGE) * 1000);
  }

  private neutral(nodes: Nodes, eq: boolean): [AudioParam, number][] {
    return [
      ...(eq
        ? ([
            [nodes.bass.gain, 0],
            [nodes.treble.gain, 0],
          ] as [AudioParam, number][])
        : []),
      [nodes.kill.gain, REST.kill],
      [nodes.highPass.frequency, REST.highPass],
      [nodes.lowPass.frequency, REST.lowPass],
      [nodes.echoSend.gain, REST.echo],
      [nodes.reverbSend.gain, REST.reverb],
    ];
  }

  private tick() {
    if (!this.on) return;
    // The songs: the crossfade plugin (once it's up; again if restarted).
    const features = getDjFeatures();
    if (features && !features.autoDjRunning()) features.setAutoDj(true);
    const nodes = this.nodes;
    const api = this.api;
    if (!nodes || !api) return;
    const video = document.querySelector('video');
    const playing = !!video && !video.paused;
    if (playing) this.measure(nodes);
    this.watchMove(nodes, api, playing);
  }

  /** Measure the music, and glide the low / high end towards the target. */
  private measure(nodes: Nodes) {
    const { analyser, context } = nodes;
    const bins = analyser.frequencyBinCount;
    this.spectrum ??= new Float32Array(new ArrayBuffer(bins * 4));
    analyser.getFloatFrequencyData(this.spectrum);
    const spectrum = this.spectrum;
    const hzPerBin = context.sampleRate / 2 / bins;
    const band = ([from, to]: [number, number]) => {
      let power = 0;
      const first = Math.max(1, Math.round(from / hzPerBin));
      const last = Math.min(bins - 1, Math.round(to / hzPerBin));
      for (let i = first; i <= last; i++) power += fromDb(spectrum[i]);
      return toDb(power / Math.log2(to / from));
    };
    const mid = band(MID);
    if (mid < SILENCE) return;
    const step = TICK / 1000;
    this.loud = Math.max(mid, this.loud - (LOUD_DECAY * step));
    // A breakdown or a quiet intro says little about the song's balance.
    if (mid < this.loud - GATE) return;
    const share = step / MEASURE_SECONDS;
    const average = (old: number | undefined, value: number) =>
      old === undefined ? value : old + ((value - old) * share);
    // Energy, not dB: the loud moments weigh the most.
    this.low = average(this.low, fromDb(band(LOW)));
    this.mid = average(this.mid, fromDb(mid));
    this.high = average(this.high, fromDb(band(HIGH)));
    const before = this.measured;
    this.measured += step;
    if (this.measured < MIN_MEASURED || !this.eq) return;
    const lowVsMid = toDb(this.low) - toDb(this.mid);
    const highVsMid = toDb(this.high) - toDb(this.mid);
    const bass = clamp(
      CORRECTION * (TARGET_LOW - lowVsMid),
      -MAX_CUT,
      Math.max(0, MAX_BASS_BOOST - this.userLows),
    );
    const treble = clamp(
      CORRECTION * (TARGET_HIGH - highVsMid),
      -MAX_CUT,
      MAX_TREBLE_BOOST,
    );
    const now = context.currentTime;
    nodes.bass.gain.setTargetAtTime(bass, now, EQ_GLIDE);
    nodes.treble.gain.setTargetAtTime(treble, now, EQ_GLIDE);
    if (before < SETTLED && this.measured >= SETTLED) {
      const db = (value: number) =>
        `${value >= 0 ? '+' : ''}${value.toFixed(1)} dB`;
      logAutoDj(
        t(logKey('balance'), {
          title: this.api?.getVideoData()?.title ?? '',
          bass: db(bass),
          treble: db(treble),
        }),
      );
    }
  }

  /** What it's doing now, for the Auto DJ view. */
  status(): AutoDjSoundStatus {
    const nodes = this.nodes;
    const planned = this.planned;
    return {
      on: this.on,
      eq: this.eq,
      bass: nodes?.bass.gain.value ?? 0,
      treble: nodes?.treble.gain.value ?? 0,
      lowVsMid:
        this.low !== undefined && this.mid !== undefined
          ? toDb(this.low) - toDb(this.mid)
          : undefined,
      highVsMid:
        this.high !== undefined && this.mid !== undefined
          ? toDb(this.high) - toDb(this.mid)
          : undefined,
      targetLow: TARGET_LOW,
      targetHigh: TARGET_HIGH,
      move: planned
        ? {
            move: planned.move,
            build: planned.build,
            back: planned.back,
            depth: planned.depth,
            impact: planned.impact,
            from: planned.from,
            at: planned.at,
            end: planned.end,
          }
        : undefined,
      cued: this.cued,
      phrase: this.phrase(),
    };
  }

  /** Where the playing song is in its phrase (its tempo, if known). */
  private phrase(): AutoDjSoundStatus['phrase'] {
    const api = this.api;
    const videoId = api?.getVideoData()?.video_id;
    const tempo = videoId ? tempoFor(videoId) : undefined;
    if (!api || !tempo) return undefined;
    const time = api.getCurrentTime();
    const beatLength = 60 / tempo.bpm;
    const { marks, guessed } = phraseStarts(
      tempo,
      time - (PHRASE * beatLength) - 1,
      time + 0.02,
    );
    const start = marks.at(-1);
    if (start === undefined) return { bpm: tempo.bpm, beatLength };
    const beat =
      beatIndex(tempo.beats, time + 0.02) - beatIndex(tempo.beats, start) - 1;
    return {
      bpm: tempo.bpm,
      start,
      beat: clamp(beat, 0, PHRASE - 1),
      beatLength,
      guessed,
    };
  }

  /** The music as it comes in (before any EQ), for a spectrum. */
  get analyser() {
    return this.nodes?.analyser;
  }

  /**
   * What Auto DJ does to the sound now, in dB, at these frequencies (its
   * EQ and the moves' filters together).
   */
  response(frequencies: Float32Array<ArrayBuffer>) {
    const nodes = this.nodes;
    const total = new Float32Array(frequencies.length);
    if (!nodes || !this.on) return total;
    const magnitude = new Float32Array(frequencies.length);
    const phase = new Float32Array(frequencies.length);
    for (const node of [
      nodes.bass,
      nodes.treble,
      nodes.kill,
      nodes.highPass,
      nodes.lowPass,
    ]) {
      node.getFrequencyResponse(frequencies, magnitude, phase);
      for (let i = 0; i < total.length; i++) {
        total[i] += 20 * Math.log10(Math.max(magnitude[i], 1e-6));
      }
    }
    return total;
  }

  /** How loud the echo / reverb sends are now (0 to 1), for the view. */
  sends() {
    const nodes = this.nodes;
    return {
      echo: nodes?.echoSend.gain.value ?? 0,
      reverb: nodes?.reverbSend.gain.value ?? 0,
    };
  }

  /** A move it may do now, picked by weight (a cued one first). */
  private pickMove(): Move | undefined {
    if (this.cued) return this.cued;
    const moves = this.moves;
    const total = moves.reduce((sum, move) => sum + SHAPES[move].weight, 0);
    let roll = Math.random() * total;
    for (const move of moves) {
      roll -= SHAPES[move].weight;
      if (roll < 0) return move;
    }
    return undefined;
  }

  /** Plan a move into the next phrase, or call off one gone wrong. */
  private watchMove(nodes: Nodes, api: MusicPlayer, playing: boolean) {
    const videoId = api.getVideoData()?.video_id;
    const time = api.getCurrentTime();
    if (videoId !== this.lastVideo) {
      // A new song: re-measure it from scratch, and let it settle first.
      this.lastVideo = videoId;
      this.low = this.mid = this.high = undefined;
      this.loud = -Infinity;
      this.measured = 0;
      this.quietUntil = 0;
    }
    const planned = this.planned;
    if (planned) {
      const done = planned.videoId === videoId && time > planned.end;
      const expected =
        planned.songTime +
        ((nodes.context.currentTime - planned.clock) * planned.rate);
      const drifted =
        !playing ||
        planned.videoId !== videoId ||
        Math.abs(time - expected) > DRIFT;
      if (done) {
        this.planned = undefined;
      } else if (drifted) {
        this.callOff(nodes);
      }
      return;
    }
    if (!playing || !videoId) return;
    const tempo = tempoFor(videoId);
    if (!tempo) return;
    const move = this.pickMove();
    if (!move) return;
    const cued = move === this.cued;
    const features = getDjFeatures();
    const part = features?.currentPart();
    const start = part?.videoId === videoId ? part.start : 0;
    const end =
      (part?.videoId === videoId ? part.end : undefined) ?? api.getDuration();
    const lead = features?.transitionLead() ?? 0;
    const beat = 60 / tempo.bpm;
    const phrase = PHRASE * beat;
    // The next phrase start it has room to build into (asked for: the very
    // next one, with a shorter build if need be).
    let plan: MovePlan | undefined;
    let at: number | undefined;
    for (const mark of phraseStarts(tempo, time, time + (2 * phrase)).marks) {
      const candidate = planMove(move, tempo, mark);
      if (cued) {
        const room = Math.floor((mark - time - 1) / beat);
        const fits = SHAPES[move].builds.filter((build) => build <= room);
        if (!fits.length) continue;
        candidate.build = Math.min(candidate.build, Math.max(...fits));
      } else if (mark - (candidate.build * beat) < time + 1) {
        continue;
      }
      plan = candidate;
      at = mark;
      break;
    }
    if (!plan || at === undefined) return;
    const shape = SHAPES[move];
    const tail = Math.max(plan.back, shape.ring ?? 0) * beat;
    if (!cued) {
      if (at < this.quietUntil) return;
      if (at - (plan.build * beat) < start + MOVE_AFTER_START) return;
      if (at + tail > end - lead - MOVE_BEFORE_END) return;
      // Not every phrase.
      this.quietUntil = at + phrase;
      if (Math.random() > this.amount) return;
    }
    this.cued = undefined;
    const rate = document.querySelector('video')?.playbackRate || 1;
    this.play(nodes, plan, tempo, at, time, rate);
    logAutoDj(
      t(logKey('move'), {
        move: moveName(move),
        time: clockTime(at),
        build: beatsText(plan.build),
        back: beatsText(plan.back),
        depth: depthText(plan.depth),
      }),
    );
    this.planned = {
      ...plan,
      videoId,
      from: at - (plan.build * beat),
      at,
      end: at + tail,
      songTime: time,
      clock: nodes.context.currentTime,
      rate,
    };
  }

  /** Schedule a move into the phrase starting at song time `at`. */
  private play(
    nodes: Nodes,
    plan: MovePlan,
    tempo: Tempo,
    at: number,
    time: number,
    rate: number,
  ) {
    const shape = SHAPES[plan.move];
    const beat = 60 / tempo.bpm / rate;
    const now = nodes.context.currentTime;
    const drop = now + ((at - time) / rate);
    const build = plan.build * beat;
    const back = plan.back * beat;
    const log = LOG_KINDS.has(shape.kind);
    const rest = REST[shape.kind];
    const to = between(shape.light, shape.deep, plan.depth, log);
    const param = {
      highPass: nodes.highPass.frequency,
      lowPass: nodes.lowPass.frequency,
      kill: nodes.kill.gain,
      echo: nodes.echoSend.gain,
      reverb: nodes.reverbSend.gain,
    }[shape.kind];
    hold(param, now);
    if (shape.kind === 'echo') {
      // Dotted eighths at dance tempos, eighths when slower; a big moment
      // echoes on longer.
      const time = (tempo.bpm >= 110 ? 0.75 : 0.5) * beat;
      hold(nodes.echoDelay.delayTime, now);
      nodes.echoDelay.delayTime.setValueAtTime(time, now);
      hold(nodes.echoFeedback.gain, now);
      nodes.echoFeedback.gain.setValueAtTime(0.35 + (0.25 * plan.impact), now);
    }
    // The bass cut fades out over its first beat, then waits for the drop.
    const fade = shape.kind === 'kill' ? Math.min(build, beat) : build;
    glide(param, rest, to, drop - build, fade, log);
    // Just after the first glide (glides can't overlap).
    glide(param, to, rest, drop + 0.002, back, log);
  }

  /** Back to neutral now (the song was paused, sought or changed). */
  private callOff(nodes: Nodes) {
    if (this.planned) {
      logAutoDj(t(logKey('called-off'), { move: moveName(this.planned.move) }));
    }
    this.planned = undefined;
    const now = nodes.context.currentTime;
    for (const [param, value] of this.neutral(nodes, false)) {
      hold(param, now);
      param.setTargetAtTime(value, now, RELEASE / 3);
    }
  }

  private build(context: BaseAudioContext): Nodes {
    const filter = (type: BiquadFilterType, frequency: number, q?: number) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = frequency;
      if (q !== undefined) node.Q.value = q;
      return node;
    };
    const gain = (value: number) => {
      const node = context.createGain();
      node.gain.value = value;
      return node;
    };
    const analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0.8;
    // It measures the songs as they are, before any EQ.
    masterInput(context).connect(analyser);
    const input = gain(1);
    const bass = filter('lowshelf', BASS_HZ);
    const treble = filter('highshelf', TREBLE_HZ);
    const kill = filter('lowshelf', KILL_HZ);
    const highPass = filter('highpass', REST.highPass, FILTER_Q);
    const lowPass = filter('lowpass', REST.lowPass, FILTER_Q);
    const sum = gain(1);
    input.connect(bass).connect(treble).connect(kill).connect(highPass);
    highPass.connect(lowPass).connect(sum);

    // Echo: a send into a delay that feeds back through a band-pass, so the
    // repeats thin out as they fade.
    const echoSend = gain(0);
    const echoDelay = context.createDelay(2);
    const echoFeedback = gain(0.45);
    const echoLow = filter('highpass', 250);
    const echoHigh = filter('lowpass', 5000);
    lowPass.connect(echoSend).connect(echoDelay);
    echoDelay.connect(echoHigh).connect(echoLow).connect(echoFeedback);
    echoFeedback.connect(echoDelay);
    echoLow.connect(sum);

    // Reverb: a send into a made-up room (decaying noise), its lows cut.
    const reverbSend = gain(0);
    const convolver = context.createConvolver();
    const length = Math.round(REVERB_SECONDS * context.sampleRate);
    const room = context.createBuffer(2, length, context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = room.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * ((1 - (i / length)) ** 3);
      }
    }
    convolver.buffer = room;
    const reverbLow = filter('highpass', 200);
    lowPass.connect(reverbSend).connect(convolver).connect(reverbLow).connect(sum);

    // A limiter last: the boosts and sends never clip.
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = LIMIT_THRESHOLD;
    limiter.knee.value = 0;
    limiter.ratio.value = LIMIT_RATIO;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;
    // The compressor adds "makeup" gain; take it back out.
    const output = gain(
      10 ** ((0.6 * (LIMIT_THRESHOLD - (LIMIT_THRESHOLD / LIMIT_RATIO))) / 20),
    );
    sum.connect(limiter).connect(output);
    return {
      context,
      analyser,
      input,
      bass,
      treble,
      kill,
      highPass,
      lowPass,
      echoSend,
      echoDelay,
      echoFeedback,
      reverbSend,
      output,
    };
  }
}
