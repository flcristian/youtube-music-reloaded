/**
 * The "Fireworks" transition's sound: a bass boom as the song ends, then
 * fireworks until `seconds` have passed. The fireworks are a sound file
 * when there is one (`sounds/fireworks.mp3`, `.wav`, `.ogg` or `.m4a` next
 * to this file), else made with Web Audio: rockets whistling up, bursting
 * and crackling.
 */

/** The fireworks sound file, if one was put in `sounds/`. */
const soundFile = Object.values(
  import.meta.glob<string>('./sounds/fireworks.{mp3,wav,ogg,m4a}', {
    eager: true,
    import: 'default',
    query: '?url',
  }),
)[0];
let decoded: Promise<AudioBuffer | undefined> | undefined;

/** Load and decode the sound file (once); undefined without one. */
export const loadFireworksSound = (context: BaseAudioContext) => {
  if (!soundFile) return Promise.resolve(undefined);
  decoded ??= fetch(soundFile)
    .then((response) => response.arrayBuffer())
    .then((data) => context.decodeAudioData(data))
    .catch((err) => {
      console.warn('[seamless-crossfade] fireworks sound', err);
      return undefined;
    });
  return decoded;
};
let ready: AudioBuffer | undefined;

/** Seconds of noise every burst and crackle reads from. */
const NOISE_SECONDS = 2;
/** The boom, at the start, and how loud it is (0 to 1). */
const BOOM_LEVEL = 0.9;
/** Bursts per second, and when the last one may go off (before the end). */
const BURSTS_PER_SECOND = 1.3;
const LAST_BURST_BEFORE_END = 1.2;

export interface Fireworks {
  /** Stop now (a short fade, no click). */
  stop: () => void;
}

const random = (from: number, to: number) => from + (Math.random() * (to - from));

const noiseBuffer = (context: BaseAudioContext) => {
  const buffer = context.createBuffer(
    1,
    Math.floor(context.sampleRate * NOISE_SECONDS),
    context.sampleRate,
  );
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2) - 1;
  return buffer;
};

/** Sparse clicks, denser at first and thinning out over `seconds`. */
const crackleBuffer = (context: BaseAudioContext, seconds: number) => {
  const length = Math.floor(context.sampleRate * seconds);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);
  const clickLength = Math.floor(context.sampleRate * 0.004);
  for (let i = 0; i < length; i++) {
    const share = i / length;
    const density = 0.0012 * ((1 - share) ** 1.5);
    if (Math.random() >= density) continue;
    const amplitude = random(0.3, 1) * (1 - (share * 0.7));
    for (let j = 0; j < clickLength && i + j < length; j++) {
      data[i + j] += ((Math.random() * 2) - 1) * amplitude * (1 - (j / clickLength));
    }
  }
  return buffer;
};

/** A sound that goes up and down: an envelope on a gain. */
const envelope = (
  context: BaseAudioContext,
  at: number,
  peak: number,
  attack: number,
  decay: number,
) => {
  const gain = context.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  return gain;
};

/** Have the sound file ready for the next fireworks. */
export const prepareFireworks = (context: BaseAudioContext) => {
  loadFireworksSound(context)
    .then((buffer) => {
      ready = buffer;
    })
    .catch(() => {});
};

export const playFireworks = (
  context: BaseAudioContext,
  destination: AudioNode,
  seconds: number,
  /** Its level (0 to 1): follows the player's volume. */
  volume: number,
): Fireworks => {
  const start = context.currentTime + 0.02;
  const end = start + seconds;
  const out = context.createGain();
  out.gain.setValueAtTime(volume, start);
  // Gone by the end, the last crackles fading with it.
  out.gain.setValueAtTime(volume, Math.max(start, end - 1));
  out.gain.linearRampToValueAtTime(0, end);
  out.connect(destination);

  const noise = noiseBuffer(context);
  const sources: AudioScheduledSourceNode[] = [];
  const play = (source: AudioScheduledSourceNode, at: number, stop: number) => {
    source.start(at);
    source.stop(Math.min(stop, end));
    sources.push(source);
  };
  const panned = (pan: number) => {
    const panner = context.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(out);
    return panner;
  };

  // The boom: a sub drop with a thud on top.
  {
    const sub = context.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, start);
    sub.frequency.exponentialRampToValueAtTime(32, start + 0.8);
    const subGain = envelope(context, start, BOOM_LEVEL, 0.008, 1.4);
    sub.connect(subGain).connect(out);
    play(sub, start, start + 1.5);

    const thud = context.createBufferSource();
    thud.buffer = noise;
    const thudFilter = context.createBiquadFilter();
    thudFilter.type = 'lowpass';
    thudFilter.frequency.value = 220;
    const thudGain = envelope(context, start, BOOM_LEVEL * 0.8, 0.004, 0.35);
    thud.connect(thudFilter).connect(thudGain).connect(out);
    play(thud, start, start + 0.5);
  }

  const file = ready;
  if (file) {
    // The sound file from the start, cut off (faded) at the end.
    const sound = context.createBufferSource();
    sound.buffer = file;
    sound.connect(out);
    play(sound, start, end);
  }

  // Rockets: a whistle up, then the burst, its thump and its crackle.
  const lastBurst = Math.max(0.6, seconds - LAST_BURST_BEFORE_END);
  const count = file ? 0 : Math.max(2, Math.round(seconds * BURSTS_PER_SECOND));
  for (let i = 0; i < count; i++) {
    const burstAt =
      start + Math.min(lastBurst, 0.5 + ((i / count) * lastBurst) + random(-0.2, 0.3));
    const rise = random(0.5, 0.9);
    const launchAt = Math.max(start + 0.05, burstAt - rise);
    const bus = panned(random(-0.8, 0.8));
    const size = random(0.5, 1);

    const whistle = context.createOscillator();
    whistle.type = 'sine';
    whistle.frequency.setValueAtTime(random(500, 800), launchAt);
    whistle.frequency.exponentialRampToValueAtTime(random(1600, 2600), burstAt);
    const whistleGain = context.createGain();
    whistleGain.gain.setValueAtTime(0.0001, launchAt);
    whistleGain.gain.exponentialRampToValueAtTime(0.06, launchAt + 0.1);
    whistleGain.gain.exponentialRampToValueAtTime(0.0001, burstAt);
    whistle.connect(whistleGain).connect(bus);
    play(whistle, launchAt, burstAt + 0.05);

    const blast = context.createBufferSource();
    blast.buffer = noise;
    const blastFilter = context.createBiquadFilter();
    blastFilter.type = 'lowpass';
    blastFilter.frequency.setValueAtTime(random(2500, 4000), burstAt);
    blastFilter.frequency.exponentialRampToValueAtTime(300, burstAt + 1.2);
    const blastGain = envelope(context, burstAt, 0.55 * size, 0.005, random(0.9, 1.5));
    blast.connect(blastFilter).connect(blastGain).connect(bus);
    play(blast, burstAt, burstAt + 1.6);

    const thump = context.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(90, burstAt);
    thump.frequency.exponentialRampToValueAtTime(40, burstAt + 0.3);
    const thumpGain = envelope(context, burstAt, 0.5 * size, 0.004, 0.4);
    thump.connect(thumpGain).connect(bus);
    play(thump, burstAt, burstAt + 0.5);

    const crackleLength = random(1, 1.8);
    const crackle = context.createBufferSource();
    crackle.buffer = crackleBuffer(context, crackleLength);
    const crackleFilter = context.createBiquadFilter();
    crackleFilter.type = 'highpass';
    crackleFilter.frequency.value = 2500;
    const crackleGain = context.createGain();
    crackleGain.gain.value = 0.35 * size;
    crackle.connect(crackleFilter).connect(crackleGain).connect(bus);
    const crackleAt = burstAt + random(0.15, 0.35);
    play(crackle, crackleAt, crackleAt + crackleLength);
  }

  let stopped = false;
  const cleanup = () => {
    for (const source of sources) {
      try {
        source.stop();
      } catch {}
    }
    out.disconnect();
  };
  const timer = setTimeout(cleanup, ((end - context.currentTime) * 1000) + 500);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      const now = context.currentTime;
      out.gain.cancelScheduledValues(now);
      out.gain.setValueAtTime(out.gain.value, now);
      out.gain.linearRampToValueAtTime(0, now + 0.1);
      setTimeout(cleanup, 200);
    },
  };
};
