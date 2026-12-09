/**
 * The last stage before the speakers: everything that plays through the
 * app's audio context (the player's <video>, crossfading songs) goes into
 * its input. A plugin can put its own nodes there (the sound panel's EQ),
 * so they apply to every song.
 */
interface Insert {
  input: AudioNode;
  output: AudioNode;
}

interface Bus {
  context: BaseAudioContext;
  input: GainNode;
  /** In order, from the bus to the speakers. */
  inserts: (Insert | undefined)[];
  /** The node feeding the speakers (the last insert's output, or the input). */
  tail: AudioNode;
  /**
   * Right before the speakers: holds the sound back (none by default), e.g.
   * so a friend's stream and the speakers play at the same moment. Taps
   * get the sound before it.
   */
  speakers: DelayNode;
}

/** The longest the speakers can be held back, in seconds. */
const MAX_SPEAKER_DELAY = 3;

let bus: Bus | undefined;
/** Nodes that hear exactly what the speakers do (e.g. a stream to share). */
const taps = new Set<AudioNode>();
const listeners = new Set<(context: BaseAudioContext) => void>();

/** The bus's input (made the first time, for the app's audio context). */
export const masterInput = (context: BaseAudioContext) => {
  if (bus?.context === context) return bus.input;
  const input = context.createGain();
  const speakers = context.createDelay(MAX_SPEAKER_DELAY);
  speakers.delayTime.value = 0;
  speakers.connect(context.destination);
  input.connect(speakers);
  bus = { context, input, inserts: [], tail: input, speakers };
  for (const tap of taps) {
    if (tap.context === context) input.connect(tap);
  }
  for (const listener of listeners) listener(context);
  return input;
};

/** Called with the bus's context once it exists (now, if it does). */
export const onMasterBus = (listener: (context: BaseAudioContext) => void) => {
  listeners.add(listener);
  if (bus) listener(bus.context);
  return () => {
    listeners.delete(listener);
  };
};

/** Where an insert goes: Auto DJ first, then the sound panel's sound. */
export type InsertSlot = 'auto-dj' | 'sound';
const SLOTS: InsertSlot[] = ['auto-dj', 'sound'];

/**
 * Put these nodes between the bus and the speakers, in this slot (none:
 * the slot is empty).
 */
export const setMasterInsert = (
  insert: Insert | undefined,
  slot: InsertSlot = 'sound',
) => {
  if (!bus) return;
  const index = SLOTS.indexOf(slot);
  if (bus.inserts[index] === insert) return;
  const { input, speakers } = bus;
  // Only the chain's own link: other taps on the input (Auto DJ's
  // analyser) stay connected.
  const first = bus.inserts.find(Boolean)?.input ?? speakers;
  try {
    input.disconnect(first);
  } catch {}
  for (const old of bus.inserts) {
    try {
      old?.output.disconnect();
    } catch {}
  }
  for (const tap of taps) {
    try {
      bus.tail.disconnect(tap);
    } catch {}
  }
  bus.inserts[index] = insert;
  let last: AudioNode = input;
  for (const next of bus.inserts) {
    if (!next) continue;
    last.connect(next.input);
    last = next.output;
  }
  last.connect(speakers);
  for (const tap of taps) last.connect(tap);
  bus.tail = last;
};

/**
 * Feed what goes to the speakers (after every insert) into `tap` too, from
 * now on (it must belong to the bus's context). Returns how to stop.
 */
export const tapMasterOutput = (tap: AudioNode) => {
  taps.add(tap);
  if (bus?.context === tap.context) bus.tail.connect(tap);
  return () => {
    taps.delete(tap);
    try {
      bus?.tail.disconnect(tap);
    } catch {}
  };
};

/**
 * How long the speakers take to change to a new delay, in seconds: slowly,
 * as the pitch bends while it changes.
 */
const DELAY_GLIDE = 1.5;

/**
 * Hold the speakers back by `seconds` (taps aren't): it glides there, so
 * the music doesn't jump.
 */
export const setSpeakerDelay = (seconds: number) => {
  if (!bus) return;
  const { context, speakers } = bus;
  const target = Math.min(MAX_SPEAKER_DELAY, Math.max(0, seconds));
  speakers.delayTime.cancelScheduledValues(context.currentTime);
  speakers.delayTime.setTargetAtTime(
    target,
    context.currentTime,
    DELAY_GLIDE / 3,
  );
};
