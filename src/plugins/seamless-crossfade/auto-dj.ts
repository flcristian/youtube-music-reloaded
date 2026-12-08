/**
 * Auto DJ (the songs): every song plays for a while around its best part,
 * its edges on phrase starts, then mixes into the queued song that fits it
 * best (DJ shuffle picks that song and the transition), until turned off.
 * The live filter / EQ moves are the sound panel's (`sound/auto-dj.ts`).
 */
import { t } from '@/i18n';
import {
  type AutoDjSong,
  type AutoDjStatus,
  clockTime,
  logAutoDj,
} from '@/plugins/utils/renderer/dj-registry';
import { tempoCache } from '@/plugins/waveform-seekbar/tempo';

import { bestPartStart, loadReplayGraph } from './best-part';
import { snapPart } from './part-snap';
import { titleOf, upcomingSongs, versionsOf } from './queue';

import type { DjShuffle } from './dj-shuffle';
import type { Interval } from './play-from';
import type { TransitionOverride } from './settings';
import type { MusicPlayer } from '@/types/music-player';

/** How often the queue and the playing song are looked at, in ms. */
const CHECK_EVERY = 2000;
/** Upcoming songs given a part ahead of time. */
const LOOKAHEAD = 12;
/** The playing song is cut short no sooner than this (s) from now. */
const MIN_LEFT = 25;
/** …and plays at least this long (s) from now when its best part is over. */
const OVERTIME = 45;
/** Never end this close (s) to a song's real end (let it end itself). */
const NEAR_END = 10;

export interface AutoDjParts {
  schedule: (videoId: string, interval: Interval) => void;
  unschedule: (videoId: string) => void;
  /** Where the playing song ends, if a part of it plays. */
  partEnd: (videoId: string) => number | undefined;
  setPartEnd: (end: number | undefined) => void;
  /** The transition picked into this song, if any (not used up). */
  transitionFor: (videoId: string) => TransitionOverride | undefined;
  /** How long before the playing song's end the mix starts (s). */
  lead: () => number | undefined;
}

const key = (name: string) => `plugins.sound.auto-dj.log.${name}`;
const styleName = (style: string) =>
  t(`plugins.seamless-crossfade.settings.style.${style}`);

/** A song's length from its replay graph (evenly spaced points). */
const lengthOf = (graph: { at: number }[]) => {
  if (graph.length < 2) return undefined;
  const last = graph[graph.length - 1].at;
  return last + (last - graph[graph.length - 2].at);
};

export const tempoOf = (videoId: string) => {
  for (const id of versionsOf(videoId)) {
    const tempo = tempoCache.get(id);
    if (tempo) return tempo;
  }
  return undefined;
};

export class AutoDj {
  private timer?: ReturnType<typeof setInterval>;
  /** Songs given a part (and whether it's on phrases yet). */
  private readonly planned = new Map<string, { part: Interval; snapped: boolean }>();
  /** Being worked out. */
  private readonly pending = new Set<string>();
  /** The playing song, once given its end. */
  private ended?: string;
  /** The last next-song pick logged (so a repeat isn't). */
  private lastPick?: string;

  constructor(
    private readonly api: MusicPlayer,
    private readonly parts: AutoDjParts,
    private readonly shuffle: DjShuffle,
    /** How long each song plays (s). */
    private readonly partLength: () => number,
  ) {}

  get running() {
    return this.timer !== undefined;
  }

  start() {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => this.check(), CHECK_EVERY);
    logAutoDj(t(key('on')));
    this.check();
  }

  /** DJ shuffle picked the next song (and how to mix into it). */
  notePick(videoId: string, transition: TransitionOverride) {
    if (!this.running) return;
    const pick = `${videoId}/${transition.style}`;
    if (pick === this.lastPick) return;
    this.lastPick = pick;
    const playing = this.api.getVideoData()?.video_id;
    const from = playing ? tempoOf(playing) : undefined;
    const to = tempoOf(videoId);
    const match =
      from && to
        ? ` (${Math.round(from.bpm)}→${Math.round(to.bpm)} BPM${
            from.key && to.key ? `, ${from.key.camelot}→${to.key.camelot}` : ''
          })`
        : '';
    logAutoDj(
      t(key('pick'), {
        title: titleOf(videoId) ?? videoId,
        style: styleName(transition.style),
        seconds: transition.length.toFixed(0),
      }) + match,
    );
  }

  /** What it's doing, for the Auto DJ view. */
  status(): AutoDjStatus {
    const song = (videoId: string, title?: string): AutoDjSong => {
      const tempo = tempoOf(videoId);
      return {
        videoId,
        title: title ?? titleOf(videoId),
        bpm: tempo?.bpm,
        camelot: tempo?.key?.camelot,
        key: tempo?.key?.name,
      };
    };
    const data = this.api.getVideoData();
    const playing = data?.video_id;
    if (!playing) return {};
    const duration = this.api.getDuration();
    const end = this.parts.partEnd(playing);
    const lead = this.parts.lead();
    const songEnd = end ?? duration;
    const next = upcomingSongs(playing)[0]?.[0];
    const plan = next ? this.planned.get(next) : undefined;
    return {
      playing: {
        ...song(playing, data?.title),
        time: this.api.getCurrentTime(),
        duration,
        start: this.partStart(playing),
        end,
        mixAt:
          lead !== undefined && songEnd > 0 ? songEnd - lead : undefined,
      },
      next: next
        ? {
            ...song(next),
            transition: this.parts.transitionFor(next),
            startAt: plan?.part.start,
          }
        : undefined,
    };
  }

  /** Where the playing song's part started (0: the whole song). */
  private partStart(videoId: string) {
    return this.startOf.get(videoId) ?? 0;
  }

  private readonly startOf = new Map<string, number>();

  stop() {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.shuffle.stop();
    for (const videoId of this.planned.keys()) this.parts.unschedule(videoId);
    this.planned.clear();
    this.pending.clear();
    this.startOf.clear();
    this.lastPick = undefined;
    logAutoDj(t(key('off')));
    // The playing song plays out.
    if (this.ended && this.api.getVideoData()?.video_id === this.ended) {
      this.parts.setPartEnd(undefined);
    }
    this.ended = undefined;
  }

  private check() {
    const playing = this.api.getVideoData()?.video_id;
    if (!playing) return;
    // Its part was used; if it's queued again, it's planned again.
    for (const id of versionsOf(playing)) {
      const plan = this.planned.get(id);
      if (plan && !this.startOf.has(playing)) {
        this.startOf.set(playing, plan.part.start);
      }
      this.planned.delete(id);
    }
    const upcoming = upcomingSongs(playing).map((ids) => ids[0]);
    // DJ shuffle over everything queued (new songs too, e.g. autoplay's).
    this.shuffle.include([playing, ...upcoming]);
    this.endPlaying(playing);
    for (const videoId of upcoming.slice(0, LOOKAHEAD)) this.plan(videoId);
    // The next song's part onto phrases, once its tempo is known.
    const next = upcoming[0];
    const plan = next && this.planned.get(next);
    const tempo = next && tempoOf(next);
    if (plan && !plan.snapped && tempo) {
      plan.snapped = true;
      plan.part = snapPart(tempo, plan.part);
      this.parts.schedule(next, plan.part);
    }
  }

  /** Cut the playing song short (once), if it has no end yet. */
  private endPlaying(playing: string) {
    if (this.ended === playing) return;
    const duration = this.api.getDuration();
    if (!(duration > 0)) return;
    this.ended = playing;
    if (this.parts.partEnd(playing) !== undefined) return;
    const now = this.api.getCurrentTime();
    const length = this.partLength();
    loadReplayGraph(playing)
      .then((graph) => {
        if (this.api.getVideoData()?.video_id !== playing || !this.running) {
          return;
        }
        const start = graph ? bestPartStart(graph, duration, length) : now;
        let end = start + length;
        if (end < now + MIN_LEFT) end = now + OVERTIME;
        const tempo = tempoOf(playing);
        if (tempo) end = snapPart(tempo, { start: 0, end }).end ?? end;
        if (end > duration - NEAR_END) return;
        this.parts.setPartEnd(end);
        logAutoDj(
          t(key('mix-out'), {
            title: this.api.getVideoData()?.title ?? playing,
            time: clockTime(end),
          }),
        );
      })
      .catch(() => {});
  }

  /** Work out an upcoming song's part (once). */
  private plan(videoId: string) {
    if (this.planned.has(videoId) || this.pending.has(videoId)) return;
    this.pending.add(videoId);
    const length = this.partLength();
    loadReplayGraph(videoId)
      .then((graph) => {
        this.pending.delete(videoId);
        if (!this.running) return;
        const duration = graph && lengthOf(graph);
        // Without replay data: from the start, for the usual length.
        const start =
          graph && duration ? bestPartStart(graph, duration, length) : 0;
        let part: Interval = { start, end: start + length };
        if (duration && part.end! > duration - NEAR_END) part = { start };
        const tempo = tempoOf(videoId);
        const snapped = !!tempo;
        if (tempo) part = snapPart(tempo, part);
        this.planned.set(videoId, { part, snapped });
        this.parts.schedule(videoId, part);
      })
      .catch(() => this.pending.delete(videoId));
  }
}
