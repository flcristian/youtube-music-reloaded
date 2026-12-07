/**
 * Song library: each analysed song's details (tempo, key, drop, energy,
 * when it's sung; never its audio), kept in this app (IndexedDB). Songs
 * are analysed one at a time with a pause between them, so YouTube isn't
 * asked for too much at once.
 */
import { findDrop } from '@/plugins/seamless-crossfade/drop';
import { fetchDetails } from '@/plugins/seamless-crossfade/play-from';
import {
  loudnessCache,
  rangeLoudness,
} from '@/plugins/waveform-seekbar/loudness';
import { loadSung } from '@/plugins/waveform-seekbar/lyrics';
import { loadTempo, peaksCache } from '@/plugins/waveform-seekbar/peaks';
import { FPS, tempoCache } from '@/plugins/waveform-seekbar/tempo';
import { guessSung, vocalCache } from '@/plugins/waveform-seekbar/vocals';

/** Pause between two songs, in ms. */
const GAP = 6000;
const DB_NAME = 'song-library';
const STORE = 'songs';

export interface LibrarySong {
  videoId: string;
  title: string;
  artist: string;
  /** In seconds. */
  length?: number;
  bpm?: number;
  key?: { camelot: string; name: string };
  /** Where its drop is (seconds), if it has a clear one. */
  drop?: number;
  /** How busy it is (onset strength, compared between songs). */
  energy?: number;
  /** Its loudness (dB). */
  loudness?: number;
  /** When it's sung: [start, end, singer] (seconds; singer from 0). */
  sung: [number, number, number][];
  /** Where `sung` comes from. */
  lyrics: 'timed' | 'guessed' | 'none';
  /** Couldn't be analysed (not found, no clear beat…). */
  failed?: boolean;
  analysedAt: number;
}

export interface SongToAnalyse {
  videoId: string;
  /** Looked up when not known. */
  title?: string;
  artist?: string;
}

let database: Promise<IDBDatabase> | undefined;
const open = () => {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'videoId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('library'));
  });
  return database;
};

const transact = async <T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
) => {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const request = work(db.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('library'));
  });
};

const round = (value: number, digits = 1) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

export class SongLibrary {
  private readonly waiting: SongToAnalyse[] = [];
  private running = false;
  /** The song being analysed. */
  current?: SongToAnalyse;
  /** Every stored song, by video id (read once, then kept up to date). */
  private readonly songs = new Map<string, LibrarySong>();
  private readonly listeners = new Set<() => void>();
  /** The playing song: its analysis stays in memory (waveform, crossfade). */
  playing?: string;

  /** Read what's stored. */
  async load() {
    const all = await transact(
      'readonly',
      (store) => store.getAll() as IDBRequest<LibrarySong[]>,
    );
    for (const song of all) this.songs.set(song.videoId, song);
    this.changed();
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get(videoId: string) {
    return this.songs.get(videoId);
  }

  /** Whether it's waiting to be analysed, or being analysed. */
  status(videoId: string): 'analysing' | 'queued' | undefined {
    if (this.current?.videoId === videoId) return 'analysing';
    if (this.waiting.some((song) => song.videoId === videoId)) return 'queued';
    return undefined;
  }

  /**
   * Analyse these songs, one at a time: those not analysed yet, or whose
   * analysis failed. `first`: before the songs already waiting.
   */
  add(songs: SongToAnalyse[], first = false) {
    const fresh = songs.filter(
      (song, i) =>
        songs.findIndex((other) => other.videoId === song.videoId) === i &&
        !this.status(song.videoId) &&
        (!this.songs.has(song.videoId) || !!this.songs.get(song.videoId)?.failed),
    );
    if (!fresh.length) return;
    if (first) this.waiting.unshift(...fresh);
    else this.waiting.push(...fresh);
    this.changed();
    this.run().catch(console.warn);
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      for (let song; (song = this.waiting.shift()); ) {
        this.current = song;
        this.changed();
        const kept = tempoCache.has(song.videoId);
        const entry = await this.analyse(song);
        await transact('readwrite', (store) => store.put(entry));
        this.songs.set(entry.videoId, entry);
        // Analysed only for the library: its analysis isn't kept in memory.
        if (!kept && song.videoId !== this.playing) {
          for (const cache of [
            tempoCache,
            peaksCache,
            loudnessCache,
            vocalCache,
          ]) {
            cache.delete(song.videoId);
          }
        }
        this.current = undefined;
        this.changed();
        if (this.waiting.length) {
          await new Promise((resolve) => setTimeout(resolve, GAP));
        }
      }
    } finally {
      this.current = undefined;
      this.running = false;
      this.changed();
    }
  }

  private async analyse(song: SongToAnalyse): Promise<LibrarySong> {
    let { title, artist } = song;
    if (!title) {
      const details = await fetchDetails(song.videoId).catch(() => undefined);
      title = details?.title ?? '';
      artist ||= details?.artist ?? '';
    }
    const entry: LibrarySong = {
      videoId: song.videoId,
      title,
      artist: artist ?? '',
      sung: [],
      lyrics: 'none',
      analysedAt: Date.now(),
    };
    try {
      const tempo = await loadTempo(song.videoId);
      if (!tempo) return { ...entry, failed: true };
      const blocks = loudnessCache.get(song.videoId);
      entry.length = round(tempo.envelope.length / FPS);
      entry.bpm = round(tempo.bpm);
      if (tempo.key) {
        entry.key = { camelot: tempo.key.camelot, name: tempo.key.name };
      }
      if (blocks) {
        const drop = findDrop(tempo, blocks);
        if (drop !== undefined) entry.drop = round(drop, 2);
        const loudness = rangeLoudness(blocks);
        if (loudness !== undefined) entry.loudness = round(loudness);
      }
      let sum = 0;
      for (const value of tempo.envelope) sum += value;
      entry.energy = round(sum / Math.max(1, tempo.envelope.length), 4);
      const timed = await loadSung(song.videoId, entry.title, entry.artist);
      const sung = timed.length ? timed : guessSung(song.videoId);
      entry.lyrics = timed.length ? 'timed' : sung.length ? 'guessed' : 'none';
      entry.sung = sung.map((span) => [
        round(span.start),
        round(span.end),
        span.voice ?? 0,
      ]);
      return entry;
    } catch (error) {
      console.warn('[song-library]', error);
      return { ...entry, failed: true };
    }
  }
}
