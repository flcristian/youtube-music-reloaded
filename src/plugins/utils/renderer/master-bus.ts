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
  insert?: Insert;
}

let bus: Bus | undefined;
const listeners = new Set<(context: BaseAudioContext) => void>();

/** The bus's input (made the first time, for the app's audio context). */
export const masterInput = (context: BaseAudioContext) => {
  if (bus?.context === context) return bus.input;
  const input = context.createGain();
  input.connect(context.destination);
  bus = { context, input };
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

/** Put these nodes between the bus and the speakers (none: straight). */
export const setMasterInsert = (insert: Insert | undefined) => {
  if (!bus || bus.insert === insert) return;
  const { context, input } = bus;
  input.disconnect();
  try {
    bus.insert?.output.disconnect(context.destination);
  } catch {}
  if (insert) {
    input.connect(insert.input);
    insert.output.connect(context.destination);
  } else {
    input.connect(context.destination);
  }
  bus.insert = insert;
};
