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
}

let bus: Bus | undefined;
const listeners = new Set<(context: BaseAudioContext) => void>();

/** The bus's input (made the first time, for the app's audio context). */
export const masterInput = (context: BaseAudioContext) => {
  if (bus?.context === context) return bus.input;
  const input = context.createGain();
  input.connect(context.destination);
  bus = { context, input, inserts: [] };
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
  const { context, input } = bus;
  // Only the chain's own link: other taps on the input (Auto DJ's
  // analyser) stay connected.
  const first = bus.inserts.find(Boolean)?.input ?? context.destination;
  try {
    input.disconnect(first);
  } catch {}
  for (const old of bus.inserts) {
    try {
      old?.output.disconnect();
    } catch {}
  }
  bus.inserts[index] = insert;
  let last: AudioNode = input;
  for (const next of bus.inserts) {
    if (!next) continue;
    last.connect(next.input);
    last = next.output;
  }
  last.connect(context.destination);
};
