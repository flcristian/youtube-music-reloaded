/**
 * Where the Auto DJ view gets what it shows, and sends what's clicked: live
 * from Auto DJ in the app's window (`LocalSource`), or, in the view's own
 * window, from snapshots the app's window streams over (`RemoteSource`).
 */
import { t } from '@/i18n';
import {
  type AutoDjEvent,
  type AutoDjMatch,
  type AutoDjStatus,
  autoDjLog,
  getDjFeatures,
  logAutoDj,
  onAutoDjLog,
} from '@/plugins/utils/renderer/dj-registry';

import { AUTO_DJ_CHANNELS } from './auto-dj-channels';

import type { AutoDjSound, AutoDjSoundStatus, Effect } from './auto-dj';
import type { Move, SoundSettings } from './settings';

/** The spectrum and Auto DJ's curve: at these frequencies (Hz). */
export const LOW_HZ = 20;
export const HIGH_HZ = 20_000;
const POINTS = 240;
export const SPECTRUM_HZ = new Float32Array(new ArrayBuffer(POINTS * 4)).map(
  (_, i) => LOW_HZ * ((HIGH_HZ / LOW_HZ) ** (i / (POINTS - 1))),
);

export type AutoDjAction =
  | { type: 'change'; patch: Partial<SoundSettings> }
  | { type: 'cue'; move: Move }
  | { type: 'mix-now' }
  | { type: 'play-next'; videoId: string }
  | { type: 'back-with'; videoId: string }
  | { type: 'clear-queue' };

export interface AutoDjSnapshot {
  settings: SoundSettings;
  status: AutoDjStatus;
  sound: AutoDjSoundStatus;
  sends: Partial<Record<Effect, number>>;
  matches: AutoDjMatch[];
  /** The music's level (dB) at `SPECTRUM_HZ`, if it's playing through. */
  spectrum?: number[];
  /** Auto DJ's EQ and filters (dB) at `SPECTRUM_HZ`. */
  curve: number[];
}

export interface AutoDjSource {
  settings: () => SoundSettings;
  status: () => AutoDjStatus;
  sound: () => AutoDjSoundStatus;
  sends: () => Partial<Record<Effect, number>>;
  matches: () => AutoDjMatch[];
  spectrum: () => ArrayLike<number> | undefined;
  curve: () => ArrayLike<number>;
  act: (action: AutoDjAction) => void;
  log: () => AutoDjEvent[];
  onLog: (listener: (event: AutoDjEvent) => void) => () => void;
}

/** Auto DJ itself (the app's window). */
export class LocalSource implements AutoDjSource {
  private bins?: Float32Array<ArrayBuffer>;
  private readonly levels = new Float32Array(POINTS);

  constructor(
    private readonly engine: AutoDjSound,
    readonly settings: () => SoundSettings,
    private readonly change: (patch: Partial<SoundSettings>) => void,
  ) {}

  status() {
    return getDjFeatures()?.autoDjStatus() ?? {};
  }

  sound() {
    return this.engine.status();
  }

  sends() {
    return this.engine.sends();
  }

  matches() {
    return getDjFeatures()?.autoDjMatches() ?? [];
  }

  spectrum() {
    const analyser = this.engine.analyser;
    if (!analyser) return undefined;
    const count = analyser.frequencyBinCount;
    if (this.bins?.length !== count) {
      this.bins = new Float32Array(new ArrayBuffer(count * 4));
    }
    analyser.getFloatFrequencyData(this.bins);
    const hzPerBin = analyser.context.sampleRate / 2 / count;
    for (let i = 0; i < POINTS; i++) {
      const bin = Math.round(SPECTRUM_HZ[i] / hzPerBin);
      this.levels[i] = this.bins[Math.min(count - 1, Math.max(1, bin))];
    }
    return this.levels;
  }

  curve() {
    return this.engine.response(SPECTRUM_HZ);
  }

  act(action: AutoDjAction) {
    const features = getDjFeatures();
    switch (action.type) {
      case 'change':
        this.change(action.patch);
        break;
      case 'cue':
        this.engine.cue(action.move);
        break;
      case 'mix-now': {
        // The mix into the next song, now (its transition, as picked).
        const status = features?.autoDjStatus();
        if (!features || !status?.playing || !status.next) return;
        const lead = features.transitionLead() ?? 8;
        features.setPartEnd(status.playing.time + lead + 0.5);
        logAutoDj(t('plugins.sound.auto-dj.log.mix-now'));
        break;
      }
      case 'play-next':
        features?.autoDjPlayNext(action.videoId);
        break;
      case 'back-with':
        features?.autoDjBackWith(action.videoId);
        break;
      case 'clear-queue':
        features?.clearQueue();
        break;
    }
  }

  log() {
    return autoDjLog();
  }

  onLog(listener: (event: AutoDjEvent) => void) {
    return onAutoDjLog(listener);
  }

  /** All of it at once, to send to the view's own window. */
  snapshot(): AutoDjSnapshot {
    const spectrum = this.spectrum();
    return {
      settings: this.settings(),
      status: this.status(),
      sound: this.sound(),
      sends: this.sends(),
      matches: this.matches(),
      spectrum: spectrum && Array.from(spectrum),
      curve: Array.from(this.curve()),
    };
  }
}

/** The view's own window: what the app's window last sent. */
export class RemoteSource implements AutoDjSource {
  private last: AutoDjSnapshot;
  private readonly events: AutoDjEvent[] = [];
  private readonly listeners = new Set<(event: AutoDjEvent) => void>();

  constructor(first: AutoDjSnapshot) {
    this.last = first;
  }

  receive(snapshot: AutoDjSnapshot) {
    this.last = snapshot;
  }

  receiveLog(event: AutoDjEvent) {
    this.events.push(event);
    for (const listener of this.listeners) listener(event);
  }

  settings() {
    return this.last.settings;
  }

  status() {
    return this.last.status;
  }

  sound() {
    return this.last.sound;
  }

  sends() {
    return this.last.sends;
  }

  matches() {
    return this.last.matches;
  }

  spectrum() {
    return this.last.spectrum;
  }

  curve() {
    return this.last.curve;
  }

  act(action: AutoDjAction) {
    window.ipcRenderer.send(AUTO_DJ_CHANNELS.action, action);
  }

  log() {
    return [...this.events];
  }

  onLog(listener: (event: AutoDjEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
