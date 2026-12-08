/**
 * Lets our plugins expose features to each other in the renderer
 * (e.g. the MCP bridge calling "Play from…" or crossfade settings)
 * without going through the UI.
 */
import type { SeamlessCrossfadeConfig } from '@/plugins/seamless-crossfade/settings';
import type { Tempo } from '@/plugins/waveform-seekbar/tempo';

/** Part of a song to play, in song seconds; no `end`: until the end. */
export interface SongInterval {
  start: number;
  end?: number;
}

export type QueuePosition = 'next' | 'end';

/** A song as Auto DJ's view shows it. */
export interface AutoDjSong {
  videoId: string;
  title?: string;
  bpm?: number;
  /** Camelot code and name, e.g. "8A" / "Am". */
  camelot?: string;
  key?: string;
}

/** What Auto DJ's song side is doing. */
export interface AutoDjStatus {
  playing?: AutoDjSong & {
    /** Song seconds: now, and the part that plays. */
    time: number;
    duration: number;
    start: number;
    end?: number;
    /** When the mix into the next song starts. */
    mixAt?: number;
  };
  next?: AutoDjSong & {
    /** The transition into it (style, seconds), if one was picked. */
    transition?: { style: string; length: number };
    /** Where it starts playing (song seconds). */
    startAt?: number;
    /** It's the song before, coming back (a later part of it). */
    back?: boolean;
  };
}

/** An upcoming song whose tempo matches the playing one's. */
export interface AutoDjMatch extends AutoDjSong {
  /** How far its tempo is (ratio, half / double time too). */
  gap: number;
  /** Its key fits the playing song's (or a key isn't known). */
  keyFits: boolean;
  /** It's the next song already. */
  next: boolean;
  /** Going back and forth with it can be started now. */
  canBack: boolean;
  /** From the playlist playing (nothing queued matches), not the queue. */
  fromPlaylist: boolean;
}

/** Auto DJ's options for the songs. */
export interface AutoDjOptions {
  /** Now and then go back to the song before (A → B → A). */
  backAndForth: boolean;
  /** Only the queued songs: autoplay's suggestions aren't mixed or added. */
  queueOnly: boolean;
}

export interface DjFeatures {
  /** Play `videoId` now (crossfading), optionally only a part of it. */
  play: (videoId: string, interval: SongInterval) => void;
  /** Add `videoId` to the queue, optionally only a part of it. */
  enqueue: (
    videoId: string,
    interval: SongInterval,
    position: QueuePosition,
  ) => void;
  /** The part of the playing song that plays (start/end in seconds). */
  currentPart: () =>
    | { videoId: string; start: number; end?: number }
    | undefined;
  /**
   * How long before the playing song's end the transition to the next one
   * starts (seconds; undefined if it doesn't happen automatically).
   */
  transitionLead: () => number | undefined;
  /** Move where the playing song ends; `undefined`: until its end. */
  setPartEnd: (end: number | undefined) => void;
  getCrossfadeConfig: () => SeamlessCrossfadeConfig;
  /** Auto DJ's song side: best parts, early mix-outs, best next song. */
  setAutoDj: (on: boolean) => void;
  autoDjRunning: () => boolean;
  autoDjStatus: () => AutoDjStatus;
  setAutoDjOptions: (options: AutoDjOptions) => void;
  /** Upcoming songs that match the playing one, best first. */
  autoDjMatches: () => AutoDjMatch[];
  /** Mix into this song after the playing one. */
  autoDjPlayNext: (videoId: string) => void;
  /** Go back and forth with this song (playing → it → back). */
  autoDjBackWith: (videoId: string) => void;
  /** Take every song after the playing one out of the queue. */
  clearQueue: () => void;
  /** A song's tempo, under any of its versions' ids. */
  tempoOf: (videoId: string) => Tempo | undefined;
  setCrossfadeConfig: (changes: Partial<SeamlessCrossfadeConfig>) => void;
}

let features: DjFeatures | undefined;

export const registerDjFeatures = (value: DjFeatures | undefined) => {
  features = value;
};

export const getDjFeatures = () => features;

/** Auto DJ's log: what it decided, newest last. */
export interface AutoDjEvent {
  at: number;
  text: string;
}

const LOG_SIZE = 50;
const log: AutoDjEvent[] = [];
const logListeners = new Set<(event: AutoDjEvent) => void>();

export const logAutoDj = (text: string) => {
  const event = { at: Date.now(), text };
  log.push(event);
  if (log.length > LOG_SIZE) log.shift();
  for (const listener of logListeners) listener(event);
};

export const autoDjLog = () => [...log];

export const onAutoDjLog = (listener: (event: AutoDjEvent) => void) => {
  logListeners.add(listener);
  return () => {
    logListeners.delete(listener);
  };
};

/** Song seconds as m:ss. */
export const clockTime = (seconds: number) => {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};
