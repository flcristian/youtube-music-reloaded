/**
 * "Play from…" in a song's menu: pick a point on the song's waveform and
 * start playing it from there, crossfading from the current song.
 */
import { t } from '@/i18n';
import { queueDrag } from '@/plugins/utils/renderer/queue-drag';
import { drawWaveform } from '@/plugins/waveform-seekbar/draw';
import { loudnessCache } from '@/plugins/waveform-seekbar/loudness';
import { loadPeaks, loadTempo } from '@/plugins/waveform-seekbar/peaks';
import {
  keysFit,
  type Tempo,
  tempoCache,
} from '@/plugins/waveform-seekbar/tempo';

import { bestPartStart, loadReplayGraph } from './best-part';
import { findDrop } from './drop';
import { snapPart } from './part-snap';
import { versionsOf } from './queue';
import { CHECK, DONE_FOR, ICONS } from './row-buttons';
import {
  STYLE_LENGTHS,
  TRANSITION_STYLES,
  type TransitionOverride,
  type TransitionStyle,
} from './settings';

import type { MusicPlayer } from '@/types/music-player';

declare const ytcfg: { get: (key: string) => unknown };

interface SongDetails {
  title: string;
  /** Its artist (the uploading channel's name). */
  artist: string;
  length: number;
  thumbnail?: string;
}

interface WatchEndpoint {
  videoId: string;
  [key: string]: unknown;
}

const key = (name: string) => `plugins.seamless-crossfade.play-from.${name}`;

const formatTime = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`;
};

/** Title, length and cover of any song, from YouTube Music's own API. */
export const fetchDetails = async (videoId: string): Promise<SongDetails> => {
  const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      context: ytcfg.get('INNERTUBE_CONTEXT'),
      videoId,
    }),
  });
  const json = (await response.json()) as {
    videoDetails?: {
      title?: string;
      author?: string;
      lengthSeconds?: string;
      thumbnail?: { thumbnails?: { url: string; width: number }[] };
    };
  };
  const details = json.videoDetails ?? {};
  const thumbnails = details.thumbnail?.thumbnails ?? [];
  const largest = thumbnails.reduce<(typeof thumbnails)[number] | undefined>(
    (best, it) => (!best || it.width > best.width ? it : best),
    undefined,
  );
  return {
    title: details.title ?? '',
    artist: details.author ?? '',
    length: Number(details.lengthSeconds) || 0,
    thumbnail: largest?.url,
  };
};

/** The song a menu belongs to, from its "Play next"/"Add to queue" item. */
export const menuVideoId = (listbox: Element) => {
  for (const item of listbox.children) {
    const data = (item as HTMLElement & { data?: unknown }).data as
      | {
          serviceEndpoint?: {
            queueAddEndpoint?: { queueTarget?: { videoId?: string } };
          };
        }
      | undefined;
    const videoId =
      data?.serviceEndpoint?.queueAddEndpoint?.queueTarget?.videoId;
    if (videoId) return videoId;
  }
  return undefined;
};

export type InsertPosition = 'INSERT_AFTER_CURRENT_VIDEO' | 'INSERT_AT_END';

/** The menu's "Play next" or "Add to queue" item. */
const queueItem = (listbox: Element, position: InsertPosition) =>
  [...listbox.children].find((item) => {
    const data = (item as HTMLElement & { data?: unknown }).data as
      | {
          serviceEndpoint?: {
            queueAddEndpoint?: { queueInsertPosition?: string };
          };
        }
      | undefined;
    return (
      data?.serviceEndpoint?.queueAddEndpoint?.queueInsertPosition === position
    );
  }) as (HTMLElement & { data?: unknown }) | undefined;

/** Part of a song to play, in song seconds; no `end`: until the end. */
export interface Interval {
  start: number;
  end?: number;
  /**
   * Chosen with "Drop": start it so its drop (`start`) lands as the
   * transition into it ends.
   */
  fromDrop?: boolean;
}

/** A title without case, accents or punctuation, for comparing. */
const normalizeTitle = (title: string | undefined) =>
  (title ?? '')
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Shortest part of a song that can be chosen, in seconds. */
const MIN_INTERVAL = 5;

/** How long to wait for the chosen song to load, in ms. */
const ENSURE_TIMEOUT = 10_000;
/**
 * Whether playback is at the chosen start: not before it, and not far
 * past it (it keeps moving forward while we check).
 */
const nearStart = (time: number, start: number) =>
  time >= start - 1.5 && time <= start + 10;

/** Drop sync keeps a chosen end only this far (s) after the new start. */
const MIN_AFTER_DROP = 30;

/** How long the song must stay at the chosen start to be done, in ms. */
const SETTLE_TIME = 1000;

const ICON = 'M8 5v14l11-7z M3 3h2v18H3z';

/** On <html> while Auto DJ is on; on a song's play button that queues next. */
const AUTO_DJ_ATTRIBUTE = 'sc-auto-dj';
const NEXT_ATTRIBUTE = 'sc-next';
/** On a play button for a moment once its song is queued. */
const QUEUED_ATTRIBUTE = 'sc-queued';
const NEXT_STYLE_ID = 'seamless-crossfade-next-buttons';
/** What holds a song's play button (rows, cards, search's top result). */
const PLAY_HOLDERS = new Set([
  'YTMUSIC-RESPONSIVE-LIST-ITEM-RENDERER',
  'YTMUSIC-TWO-ROW-ITEM-RENDERER',
  'YTMUSIC-CARD-SHELF-RENDERER',
]);

/** An icon as a CSS mask (white where it's drawn). */
const maskOf = (svg: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>${svg}</svg>`,
  )}")`;

const NEXT_CSS = `
  html[${AUTO_DJ_ATTRIBUTE}] ytmusic-play-button-renderer[${NEXT_ATTRIBUTE}] .content-wrapper {
    position: relative;
  }
  html[${AUTO_DJ_ATTRIBUTE}] ytmusic-play-button-renderer[${NEXT_ATTRIBUTE}] .content-wrapper > * {
    opacity: 0 !important;
  }
  html[${AUTO_DJ_ATTRIBUTE}] ytmusic-play-button-renderer[${NEXT_ATTRIBUTE}] .content-wrapper::after {
    content: ''; position: absolute; inset: 14%; pointer-events: none;
    background: #fff; -webkit-mask: ${maskOf(`<path d='${ICONS.next}'/>`)} center / contain no-repeat;
    transition: background-color 0.2s;
  }
  html[${AUTO_DJ_ATTRIBUTE}] ytmusic-play-button-renderer[${NEXT_ATTRIBUTE}][${QUEUED_ATTRIBUTE}] .content-wrapper::after {
    background: #1ed760;
    -webkit-mask-image: ${maskOf(`<path d='${CHECK}' fill='none' stroke='#000' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'/>`)};
    animation: sc-queued-pop 0.4s cubic-bezier(0.3, 0, 0.2, 1.4);
  }
  @keyframes sc-queued-pop {
    from { transform: scale(0.3) rotate(-30deg); opacity: 0; }
    to { transform: none; opacity: 1; }
  }
`;

const installNextButtons = () => {
  if (document.getElementById(NEXT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = NEXT_STYLE_ID;
  style.textContent = NEXT_CSS;
  document.head.append(style);
};

const uninstallNextButtons = () => {
  document.getElementById(NEXT_STYLE_ID)?.remove();
  document.documentElement.removeAttribute(AUTO_DJ_ATTRIBUTE);
};

/** A song queued by its play button: a green tick there for a moment. */
const showQueued = (anchor: HTMLElement) => {
  if (anchor.tagName !== 'YTMUSIC-PLAY-BUTTON-RENDERER') return;
  anchor.removeAttribute(QUEUED_ATTRIBUTE);
  // (A reflow, so a quick second click plays it again.)
  anchor.getBoundingClientRect();
  anchor.setAttribute(QUEUED_ATTRIBUTE, '');
  clearTimeout(queuedTimers.get(anchor));
  queuedTimers.set(
    anchor,
    setTimeout(() => anchor.removeAttribute(QUEUED_ATTRIBUTE), DONE_FOR),
  );
};
const queuedTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** A press on `element`, as far as `playTarget` is concerned. */
const pressOn = (element: HTMLElement) => {
  const path: EventTarget[] = [];
  let node: Node | null = element;
  while (node) {
    path.push(node);
    node =
      node.parentNode instanceof ShadowRoot
        ? node.parentNode.host
        : node.parentNode;
  }
  return { composedPath: () => path } as unknown as Event;
};

/** The click this soon (ms) after dropping a queue row is part of the drop. */
const DROP_CLICK = 400;

/** Events of a click that must not reach YouTube Music when intercepted. */
const INTERCEPTED_EVENTS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
] as const;

type Rendered = HTMLElement & { data?: Record<string, unknown> };

/** What a play button starts: a song, or a whole playlist. */
export interface PlayEndpoint {
  watchEndpoint?: WatchEndpoint & { playlistId?: string };
  watchPlaylistEndpoint?: { playlistId?: string; params?: string };
}

/** The "Play next" / "Add to queue" actions in a row's own menu data. */
const rowQueueData = (data: Record<string, unknown> | undefined) => {
  const result: Partial<Record<InsertPosition, unknown>> = {};
  const items = (
    (data?.menu as { menuRenderer?: { items?: unknown[] } } | undefined)
      ?.menuRenderer?.items ?? []
  ).map(
    (item) =>
      (item as { menuServiceItemRenderer?: unknown }).menuServiceItemRenderer,
  );
  for (const item of items) {
    const position = (
      item as
        | {
            serviceEndpoint?: {
              queueAddEndpoint?: { queueInsertPosition?: InsertPosition };
            };
          }
        | undefined
    )?.serviceEndpoint?.queueAddEndpoint?.queueInsertPosition;
    if (position) result[position] = item;
  }
  return result;
};

/** The song a click would start playing, if any. */
const playTarget = (event: Event) => {
  const path = event
    .composedPath()
    .filter((node): node is HTMLElement => node instanceof HTMLElement);
  // Never the menu, like buttons or other controls inside a row.
  if (
    path.some((node) =>
      ['YTMUSIC-MENU-RENDERER', 'YTMUSIC-LIKE-BUTTON-RENDERER'].includes(
        node.tagName,
      ),
    )
  ) {
    return undefined;
  }

  const isRendered =
    (tag: string) =>
    (node: HTMLElement): node is Rendered =>
      node.tagName === tag;
  const row = path.find(isRendered('YTMUSIC-RESPONSIVE-LIST-ITEM-RENDERER'));
  if (row) {
    const onPlayButton = path.some(
      (node) => node.tagName === 'YTMUSIC-PLAY-BUTTON-RENDERER',
    );
    const onTitle = path.some(
      (node) =>
        node instanceof HTMLAnchorElement &&
        (node.getAttribute('href') ?? '').startsWith('watch?'),
    );
    if (!onPlayButton && !onTitle) return undefined;
    const data = row.data;
    const watchEndpoint = (
      (
        (
          (data?.overlay as Record<string, unknown> | undefined)
            ?.musicItemThumbnailOverlayRenderer as
            | Record<string, unknown>
            | undefined
        )?.content as Record<string, unknown> | undefined
      )?.musicPlayButtonRenderer as
        | { playNavigationEndpoint?: { watchEndpoint?: WatchEndpoint } }
        | undefined
    )?.playNavigationEndpoint?.watchEndpoint;
    const videoId =
      (data?.playlistItemData as { videoId?: string } | undefined)?.videoId ??
      watchEndpoint?.videoId;
    if (!videoId) return undefined;
    const anchor =
      path.find((node) => node.tagName === 'YTMUSIC-PLAY-BUTTON-RENDERER') ??
      row;
    return {
      videoId,
      watchEndpoint,
      queueData: rowQueueData(data),
      anchor,
      onPlayButton,
    };
  }

  // Search's top result: its "Play" button, thumbnail play button or title.
  const card = path.find(isRendered('YTMUSIC-CARD-SHELF-RENDERER'));
  if (card) {
    const button = path.find(isRendered('YT-BUTTON-RENDERER'));
    const buttonEndpoint = (
      button?.data?.command as { watchEndpoint?: WatchEndpoint } | undefined
    )?.watchEndpoint;
    const playButton = path.find(
      (node) => node.tagName === 'YTMUSIC-PLAY-BUTTON-RENDERER',
    );
    const onTitle = path.some(
      (node) =>
        node instanceof HTMLAnchorElement &&
        (node.getAttribute('href') ?? '').startsWith('watch?'),
    );
    if (!buttonEndpoint && !playButton && !onTitle) return undefined;
    const data = card.data;
    const watchEndpoint =
      buttonEndpoint ??
      (
        (
          (
            (data?.thumbnailOverlay as Record<string, unknown> | undefined)
              ?.musicItemThumbnailOverlayRenderer as
              | Record<string, unknown>
              | undefined
          )?.content as Record<string, unknown> | undefined
        )?.musicPlayButtonRenderer as
          | { playNavigationEndpoint?: { watchEndpoint?: WatchEndpoint } }
          | undefined
      )?.playNavigationEndpoint?.watchEndpoint;
    // Only songs (an artist or album card plays a whole list).
    const videoId = watchEndpoint?.videoId;
    if (!videoId) return undefined;
    return {
      videoId,
      watchEndpoint,
      queueData: rowQueueData(data),
      anchor: button ?? playButton ?? card,
      onPlayButton: !!playButton && !button,
    };
  }

  // Home page (and similar) cards: a song/video, or a playlist/album.
  const twoRow = path.find(isRendered('YTMUSIC-TWO-ROW-ITEM-RENDERER'));
  if (twoRow) {
    const data = twoRow.data;
    const play = (
      (
        (
          (data?.thumbnailOverlay as Record<string, unknown> | undefined)
            ?.musicItemThumbnailOverlayRenderer as
            | Record<string, unknown>
            | undefined
        )?.content as Record<string, unknown> | undefined
      )?.musicPlayButtonRenderer as
        | { playNavigationEndpoint?: PlayEndpoint }
        | undefined
    )?.playNavigationEndpoint;
    const navigation = data?.navigationEndpoint as PlayEndpoint | undefined;
    const playButton = path.find(
      (node) => node.tagName === 'YTMUSIC-PLAY-BUTTON-RENDERER',
    );
    // A song or video: the card itself plays it (not its artist/album links).
    const song = navigation?.watchEndpoint;
    if (song?.videoId) {
      const link = path.find(
        (node): node is HTMLAnchorElement =>
          node instanceof HTMLAnchorElement && node.hasAttribute('href'),
      );
      if (link && !(link.getAttribute('href') ?? '').startsWith('watch?')) {
        return undefined;
      }
      return {
        videoId: song.videoId,
        watchEndpoint: play?.watchEndpoint ?? song,
        queueData: rowQueueData(data),
        anchor: playButton ?? twoRow,
        onPlayButton: !!playButton,
      };
    }
    // A playlist or album: only its play button plays it.
    if (!playButton || !play) return undefined;
    const playlistId =
      play.watchPlaylistEndpoint?.playlistId ?? play.watchEndpoint?.playlistId;
    if (!playlistId) return undefined;
    return {
      kind: 'playlist' as const,
      playlistId,
      endpoint: play,
      anchor: playButton,
    };
  }

  const queueItem = path.find(isRendered('YTMUSIC-PLAYER-QUEUE-ITEM'));
  if (queueItem) {
    const data = queueItem.data;
    const videoId = data?.videoId as string | undefined;
    if (!videoId) return undefined;
    const watchEndpoint = (
      data?.navigationEndpoint as { watchEndpoint?: WatchEndpoint } | undefined
    )?.watchEndpoint;
    return {
      videoId,
      watchEndpoint,
      queueData: rowQueueData(data),
      anchor: queueItem,
      onPlayButton: false,
    };
  }
  return undefined;
};

export class PlayFrom {
  private observer?: MutationObserver;
  /** When a queue row was dropped (the click after it isn't a play). */
  private queueDropAt = -Infinity;
  private menuItem?: HTMLElement;
  private menuVideoId?: string;
  /** The menu's own "Play next" / "Add to queue" actions (their data). */
  private menuQueueData: Partial<Record<InsertPosition, unknown>> = {};
  /** Queued songs and the part of them to play (song seconds). */
  private readonly scheduled = new Map<string, Interval>();
  /** Songs of a "best parts" playlist session that haven't played yet. */
  private bestParts = new Set<string>();
  /** Of those, the ones whose part was moved onto phrases/bars. */
  private readonly snapped = new Set<string>();
  /** Their titles (normalized), to recognize another version of a song. */
  private readonly bestPartTitles = new Map<string, string>();
  /** "Play from…" (play now): the next song that starts is the chosen one. */
  private playNow?: { interval: Interval; key: string; at: number };
  /** A start for the next song only (drop sync), if it comes soon. */
  private oneOff?: { videoId: string; start: number; at: number };
  /** The playing song's chosen end, once it has started. */
  private activePart?: { videoId: string; start: number; end?: number };
  private lastVideoId?: string;
  private video?: HTMLVideoElement;
  private modal?: HTMLElement;
  private cancelEnsure?: () => void;
  /** Whether Auto DJ is on (song play buttons queue the song next). */
  autoDjOn?: () => boolean;

  /**
   * Auto DJ on: a song's play button (rows, cards, search) shows as "play
   * next" once the pointer comes near it (play buttons show on hover).
   */
  private readonly onPlayOver = (event: Event) => {
    const on = this.autoDjOn?.() ?? false;
    document.documentElement.toggleAttribute(AUTO_DJ_ATTRIBUTE, on);
    if (!on) return;
    const holder = event
      .composedPath()
      .find(
        (node): node is HTMLElement =>
          node instanceof HTMLElement && PLAY_HOLDERS.has(node.tagName),
      );
    const button = holder?.querySelector<HTMLElement>(
      'ytmusic-play-button-renderer',
    );
    if (!button) return;
    const target = playTarget(pressOn(button));
    const next =
      !!target &&
      target.kind !== 'playlist' &&
      target.onPlayButton &&
      target.videoId !== this.api.getVideoData()?.video_id;
    button.toggleAttribute(NEXT_ATTRIBUTE, next);
  };

  /** A playlist's play button was clicked (shows what to do with it). */
  onPlaylistPlay?: (
    playlistId: string,
    endpoint: PlayEndpoint,
    anchor: HTMLElement,
  ) => void;
  /** Transitions chosen for queued songs (the transition into them). */
  private readonly transitions = new Map<string, TransitionOverride>();
  /** Of those, the ones DJ shuffle chose (the user's own take precedence). */
  private readonly autoTransitions = new Set<string>();
  /** Stops keeping the open dropdown placed. */
  private unplace?: () => void;

  constructor(
    private readonly api: MusicPlayer,
    private readonly prepareCrossfade: (
      startAt: number,
      override?: TransitionOverride,
      videoId?: string,
    ) => void,
    /** "Choose a part before playing": clicks on play open the modal. */
    private readonly askOnPlay: () => boolean = () => false,
    /** Length of "Best part" when nothing narrower is selected, in seconds. */
    private readonly bestPartLength: () => number = () => 120,
  ) {}

  install() {
    for (const type of INTERCEPTED_EVENTS) {
      window.addEventListener(type, this.onPlayClick, true);
    }
    installNextButtons();
    document.addEventListener('pointerover', this.onPlayOver, true);
    const container = document.querySelector('ytmusic-popup-container');
    if (!container) return;
    this.menuItem = this.createMenuItem();
    this.observer = new MutationObserver(() => this.addToMenu());
    this.observer.observe(container, { childList: true, subtree: true });

    this.lastVideoId = this.api.getVideoData()?.video_id;
    const video = document.querySelector('video');
    if (video) this.setVideo(video);
  }

  /** Listen to a new <video> element (YouTube Music replaced it). */
  setVideo(video: HTMLVideoElement) {
    if (video === this.video) return;
    for (const event of ['loadeddata', 'playing', 'timeupdate']) {
      this.video?.removeEventListener(event, this.onSongProgress);
      video.addEventListener(event, this.onSongProgress);
    }
    this.video = video;
  }

  /** Start position for a queued song, while it is waiting to start. */
  scheduledStart(videoId: string | undefined) {
    if (videoId === undefined) return undefined;
    const oneOff =
      this.freshOneOff(videoId) ??
      (this.playNow ? this.freshOneOff(this.playNow.key) : undefined);
    if (oneOff !== undefined) return oneOff;
    if (this.playNow && performance.now() - this.playNow.at < ENSURE_TIMEOUT) {
      return this.playNow.interval.start;
    }
    return (
      this.findScheduled(videoId)?.interval.start ?? this.freshOneOff(videoId)
    );
  }

  /**
   * Start this song at `start` if it's the next to play (drop sync), in
   * place of any start chosen for it.
   */
  startNextAt(videoId: string, start: number) {
    this.oneOff = { videoId, start, at: performance.now() };
  }

  private freshOneOff(videoId: string) {
    const oneOff = this.oneOff;
    return oneOff &&
      versionsOf(videoId).includes(oneOff.videoId) &&
      performance.now() - oneOff.at < ENSURE_TIMEOUT
      ? oneOff.start
      : undefined;
  }

  /** Whether this song's part was chosen with "Drop" (drop sync it). */
  wantsDrop(videoId: string) {
    const playNow = this.playNow;
    if (
      playNow &&
      performance.now() - playNow.at < ENSURE_TIMEOUT &&
      versionsOf(videoId).includes(playNow.key)
    ) {
      return !!playNow.interval.fromDrop;
    }
    return !!this.findScheduled(videoId)?.interval.fromDrop;
  }

  /** Auto DJ: play only this part of this song when it comes up. */
  schedulePart(videoId: string, interval: Interval) {
    this.scheduled.set(videoId, interval);
  }

  /** Auto DJ: forget a part it scheduled (the song plays whole again). */
  unschedulePart(videoId: string) {
    this.scheduled.delete(videoId);
  }

  /**
   * DJ shuffle's choice of transition into this song (unless one was
   * chosen for it in "Play from…").
   */
  suggestTransition(videoId: string, transition: TransitionOverride) {
    const own = versionsOf(videoId).some(
      (id) => this.transitions.has(id) && !this.autoTransitions.has(id),
    );
    if (own) return;
    // Only its latest pick counts (an earlier next song may have moved).
    for (const id of this.autoTransitions) this.transitions.delete(id);
    this.autoTransitions.clear();
    this.transitions.set(videoId, transition);
    this.autoTransitions.add(videoId);
  }

  /** Whether a transition into this song was chosen in "Play from…". */
  chosenTransition(videoId: string) {
    return versionsOf(videoId).some(
      (id) => this.transitions.has(id) && !this.autoTransitions.has(id),
    );
  }

  /** The transition chosen for the change into this song, if any. */
  transitionFor(videoId: string, consume: boolean) {
    // Chosen for whichever version of the song was in the menu.
    for (const id of versionsOf(videoId)) {
      const chosen = this.transitions.get(id);
      if (!chosen) continue;
      if (consume) {
        this.transitions.delete(id);
        this.autoTransitions.delete(id);
      }
      return chosen;
    }
    return undefined;
  }

  /**
   * The scheduled entry for the playing song; a best-parts song's part is
   * moved onto its phrases/bars once its tempo is known (once).
   */
  private findScheduled(videoId: string) {
    const found = this.findScheduledEntry(videoId);
    if (
      !found ||
      !this.bestParts.has(found.key) ||
      this.snapped.has(found.key)
    ) {
      return found;
    }
    const tempo = tempoCache.get(found.key) ?? tempoCache.get(videoId);
    if (!tempo) return found;
    const interval = snapPart(tempo, found.interval);
    this.snapped.add(found.key);
    this.scheduled.set(found.key, interval);
    return { key: found.key, interval };
  }

  /**
   * Songs can play under another id than the one in their menu (song vs.
   * music video version), so also look at every id in the playing song's
   * queue entry.
   */
  private findScheduledEntry(videoId: string) {
    const direct = this.scheduled.get(videoId);
    if (direct) return { key: videoId, interval: direct };
    if (!this.scheduled.size) return undefined;
    const ids = new Set<string>();
    for (const item of document.querySelectorAll<
      HTMLElement & { data?: unknown }
    >('ytmusic-player-queue-item')) {
      const entry =
        item.closest<HTMLElement & { data?: unknown }>(
          'ytmusic-playlist-panel-video-wrapper-renderer',
        ) ?? item;
      const json = JSON.stringify(entry.data ?? item.data ?? {});
      if (!json.includes(`"${videoId}"`)) continue;
      for (const match of json.matchAll(/"videoId":"([\w-]+)"/g)) {
        ids.add(match[1]);
      }
    }
    for (const [key, interval] of this.scheduled) {
      if (ids.has(key)) return { key, interval };
    }
    // Best-parts songs: the other version of a song has another id, but
    // the same title.
    const title = normalizeTitle(this.api.getVideoData()?.title);
    if (title) {
      for (const key of this.bestParts) {
        const interval = this.scheduled.get(key);
        if (interval && this.bestPartTitles.get(key) === title) {
          return { key, interval };
        }
      }
    }
    return undefined;
  }

  /** Whether a best-parts song that hasn't played yet is still queued. */
  private bestPartsQueued() {
    // The queue's own data (its list isn't drawn while the player page is
    // closed).
    const queue = document.querySelector<
      HTMLElement & {
        queue?: {
          store?: { store?: { getState(): { queue?: { items?: unknown } } } };
        };
      }
    >('#queue');
    const json = JSON.stringify(
      queue?.queue?.store?.store?.getState().queue?.items ?? [],
    );
    return [...this.bestParts].some((videoId) =>
      json.includes(`"${videoId}"`),
    );
  }

  /** Where the playing song should end (crossfading into the next). */
  intervalEnd(videoId: string | undefined) {
    const active = this.activePart;
    return active && active.videoId === videoId ? active.end : undefined;
  }

  /** The part of the playing song that plays, if one was chosen. */
  currentPart() {
    const videoId = this.api.getVideoData()?.video_id;
    const active = this.activePart;
    return active && active.videoId === videoId ? { ...active } : undefined;
  }

  /** Move where the playing song ends; `undefined`: until the song's end. */
  setPartEnd(end: number | undefined) {
    const videoId = this.api.getVideoData()?.video_id;
    if (!videoId) return;
    const start =
      this.activePart?.videoId === videoId ? this.activePart.start : 0;
    this.activePart = { videoId, start, end };
  }

  /** When a queued song starts, jump to the chosen moment. */
  private readonly onSongProgress = () => {
    const videoId = this.api.getVideoData()?.video_id;
    if (!videoId || videoId === this.lastVideoId) return;
    if (!(this.api.getDuration() > 0)) return;
    this.lastVideoId = videoId;
    let found: { key: string; interval: Interval } | undefined;
    const playNow = this.playNow;
    this.playNow = undefined;
    if (playNow && performance.now() - playNow.at < ENSURE_TIMEOUT) {
      found = playNow;
    } else {
      found = this.findScheduled(videoId);
    }
    const oneOff =
      this.freshOneOff(videoId) ??
      (found ? this.freshOneOff(found.key) : undefined);
    this.oneOff = undefined;
    if (!found && oneOff !== undefined) {
      // Only where it starts: not a part (nothing to show or level).
      this.ensurePosition(videoId, oneOff);
      return;
    }
    let interval = found?.interval;
    // Drop sync: from its drop, whatever part was chosen (keeping a chosen
    // end that is still well after it).
    if (interval && oneOff !== undefined) {
      const end =
        interval.end !== undefined && interval.end > oneOff + MIN_AFTER_DROP
          ? interval.end
          : undefined;
      interval = { start: oneOff, end };
    }
    if (interval) {
      this.activePart = { videoId, start: interval.start, end: interval.end };
    } else if (this.activePart?.videoId !== videoId) {
      this.activePart = undefined;
    }
    if (!found && this.bestParts.size && !this.bestPartsQueued()) {
      // None of its songs are left in the queue: the session is over.
      this.endBestParts();
    }
    if (!found || !interval) return;
    this.scheduled.delete(found.key);
    this.bestParts.delete(found.key);
    this.ensurePosition(videoId, interval.start);
  };

  uninstall() {
    for (const type of INTERCEPTED_EVENTS) {
      window.removeEventListener(type, this.onPlayClick, true);
    }
    document.removeEventListener('pointerover', this.onPlayOver, true);
    uninstallNextButtons();
    this.observer?.disconnect();
    this.menuItem?.remove();
    this.closeModal();
    this.cancelEnsure?.();
    for (const event of ['loadeddata', 'playing', 'timeupdate']) {
      this.video?.removeEventListener(event, this.onSongProgress);
    }
  }

  /**
   * With "Choose a part before playing" on, a click that would play a song
   * (a row's play button or title, a song in the queue) opens the modal
   * instead. Runs in the capture phase so YouTube Music never sees it.
   */
  private readonly onPlayClick = (event: Event) => {
    const autoDj = this.autoDjOn?.() ?? false;
    if (!autoDj && !this.askOnPlay()) return;
    const target = playTarget(event);
    if (!target) return;
    if (target.kind === 'playlist') {
      if (!this.askOnPlay() || !this.onPlaylistPlay) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type !== 'click') return;
      this.onPlaylistPlay(target.playlistId, target.endpoint, target.anchor);
      return;
    }
    // The playing song's own button pauses/resumes: leave it alone.
    if (target.videoId === this.api.getVideoData()?.video_id) return;
    // Auto DJ: no "Play from…": a song's play button queues it next (the
    // queue's own rows play as usual), anything else plays it.
    if (autoDj) {
      if (!target.onPlayButton) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type !== 'click') return;
      this.enqueueSong(target.videoId, { start: 0 }, 'INSERT_AFTER_CURRENT_VIDEO');
      showQueued(target.anchor);
      return;
    }
    // A press on a queue row may start dragging it (YouTube Music starts
    // that on the press, and drops it on the release): only the click is
    // the play, and not after a drag.
    if (target.anchor.tagName === 'YTMUSIC-PLAYER-QUEUE-ITEM') {
      if (event.type !== 'click') {
        if (event.type.endsWith('up') && queueDrag() === 'dragging') {
          this.queueDropAt = performance.now();
        }
        return;
      }
      if (performance.now() - this.queueDropAt < DROP_CLICK) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    this.openModal(
      target.videoId,
      target.queueData,
      target.watchEndpoint,
      target.anchor,
    ).catch(console.warn);
  };

  private addToMenu() {
    const listbox = document.querySelector(
      'ytmusic-menu-popup-renderer tp-yt-paper-listbox',
    );
    const item = this.menuItem;
    if (!listbox || !item) return;
    const videoId = menuVideoId(listbox);
    if (!videoId) {
      item.remove();
      return;
    }
    this.menuVideoId = videoId;
    this.menuQueueData = {
      INSERT_AFTER_CURRENT_VIDEO: queueItem(
        listbox,
        'INSERT_AFTER_CURRENT_VIDEO',
      )?.data,
      INSERT_AT_END: queueItem(listbox, 'INSERT_AT_END')?.data,
    };
    const after = queueItem(listbox, 'INSERT_AT_END');
    if (
      item.parentElement === listbox &&
      item.previousElementSibling === after
    ) {
      return;
    }
    if (after) after.after(item);
    else listbox.append(item);
  }

  private createMenuItem() {
    const item = document.createElement('div');
    item.setAttribute('role', 'option');
    item.tabIndex = -1;
    item.className = 'style-scope ytmusic-menu-popup-renderer';
    Object.assign(item.style, {
      display: 'flex',
      alignItems: 'center',
      height: '48px',
      padding: '0 16px',
      cursor: 'pointer',
      color: 'var(--ytmusic-text-primary, #fff)',
      fontSize: '14px',
    });
    item.innerHTML = `
      <svg viewBox="0 0 24 24" width="24" height="24" style="margin-right:16px;fill:currentColor;flex:none">
        <path d="${ICON}"></path>
      </svg>
      <span></span>`;
    item.querySelector('span')!.textContent = t(key('menu'));
    item.addEventListener('mouseenter', () => {
      item.style.background =
        'var(--ytmusic-menu-item-hover-background-color, rgba(255,255,255,0.1))';
    });
    item.addEventListener('mouseleave', () => {
      item.style.background = '';
    });
    item.addEventListener('click', () => {
      const videoId = this.menuVideoId;
      document
        .querySelector<HTMLElement & { close?: () => void }>(
          'ytmusic-popup-container tp-yt-iron-dropdown',
        )
        ?.close?.();
      const queueData = this.menuQueueData;
      if (videoId) this.openModal(videoId, queueData).catch(console.warn);
    });
    return item;
  }

  private closeModal() {
    this.unplace?.();
    this.unplace = undefined;
    this.modal?.remove();
    this.modal = undefined;
  }

  private async openModal(
    videoId: string,
    queueData: Partial<Record<InsertPosition, unknown>>,
    /** How to play it (e.g. the row's own endpoint, keeping its playlist). */
    watchEndpoint?: WatchEndpoint,
    /** Show as a small dropdown under this element (no cover). */
    anchor?: HTMLElement,
  ) {
    this.closeModal();
    const host = document.createElement('play-from-modal');
    this.modal = host;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>${styles}</style>
      <div class="backdrop"></div>
      <div class="dialog" role="dialog" aria-modal="true">
        ${anchor ? '' : '<div class="cover"><img alt="" /></div>'}
        <canvas class="waveform"></canvas>
        <div class="time"></div>
        <div class="info"></div>
        <div class="transition">
          <label class="style-label"><span></span><select class="style"></select></label>
          <label class="length-label" hidden>
            <input class="length" type="range" />
            <span class="length-value"></span>
          </label>
        </div>
        <div class="buttons">
          <button class="secondary best-part" disabled></button>
          <button class="secondary drop" disabled></button>
          ${anchor ? '' : '<button class="cancel"></button>'}
          <button class="secondary queue-end"></button>
          <button class="secondary queue-next"></button>
          <button class="confirm"></button>
        </div>
      </div>`;
    const $ = <T extends Element>(selector: string) =>
      root.querySelector<T>(selector)!;
    if (anchor) host.classList.add('dropdown');
    const img = root.querySelector<HTMLImageElement>('img');
    const canvas = $<HTMLCanvasElement>('canvas');
    const time = $<HTMLElement>('.time');
    const confirm = $<HTMLButtonElement>('.confirm');
    const cancel = root.querySelector<HTMLButtonElement>('.cancel');
    if (cancel) cancel.textContent = t(key('cancel'));
    const queueButtons: [HTMLButtonElement, InsertPosition][] = [
      [$<HTMLButtonElement>('.queue-next'), 'INSERT_AFTER_CURRENT_VIDEO'],
      [$<HTMLButtonElement>('.queue-end'), 'INSERT_AT_END'],
    ];
    const bestPartButton = $<HTMLButtonElement>('.best-part');
    bestPartButton.textContent = t(key('best-part'));
    bestPartButton.title = t(key('best-part-loading'));
    const dropButton = $<HTMLButtonElement>('.drop');
    dropButton.textContent = t(key('drop'));
    dropButton.title = t(key('drop-loading'));
    /** Where its drop is (song seconds), once analysed. */
    let drop: number | undefined;
    /** The selection was made with "Drop" (and not changed since). */
    let fromDrop = false;
    // Its tempo and key, and whether its key mixes with the playing song's.
    const info = $<HTMLElement>('.info');
    const showInfo = (tempo: Tempo | undefined) => {
      if (!tempo) return;
      const parts = [`${Math.round(tempo.bpm)} BPM`];
      const songKey = tempo.key;
      if (songKey) parts.push(`${songKey.camelot} (${songKey.name})`);
      info.textContent = parts.join(' · ');
      const playingId = this.api.getVideoData()?.video_id;
      const playingKey = playingId
        ? tempoCache.get(playingId)?.key
        : undefined;
      if (!songKey || !playingKey || playingId === videoId) return;
      const fits = keysFit(songKey, playingKey);
      const match = document.createElement('span');
      match.className = fits ? 'fits' : 'clashes';
      match.textContent = t(key(fits ? 'key-fits' : 'key-clashes'), {
        key: playingKey.camelot,
      });
      info.append(' · ', match);
    };
    queueButtons[0][0].textContent = t(key('play-next'));
    queueButtons[1][0].textContent = t(key('add-to-queue'));

    // The transition into this song (default: the settings').
    const styleSelect = $<HTMLSelectElement>('.style');
    const lengthLabel = $<HTMLLabelElement>('.length-label');
    const lengthInput = $<HTMLInputElement>('.length');
    const lengthValue = $<HTMLElement>('.length-value');
    $<HTMLElement>('.style-label span').textContent = t(key('transition'));
    styleSelect.append(
      new Option(t(key('transition-default')), ''),
      ...TRANSITION_STYLES.map(
        (style) =>
          new Option(
            t(`plugins.seamless-crossfade.settings.style.${style}`),
            style,
          ),
      ),
    );
    const showLength = () => {
      lengthValue.textContent = `${Number(lengthInput.value)} s`;
    };
    styleSelect.addEventListener('change', () => {
      const style = styleSelect.value as TransitionStyle | '';
      lengthLabel.hidden = !style;
      if (!style) return;
      const range = STYLE_LENGTHS[style];
      lengthInput.min = String(range.min);
      lengthInput.max = String(range.max);
      lengthInput.step = String(range.step);
      lengthInput.value = String(range.value);
      showLength();
    });
    lengthInput.addEventListener('input', showLength);
    const transition = (): TransitionOverride | undefined => {
      const style = styleSelect.value as TransitionStyle | '';
      return style ? { style, length: Number(lengthInput.value) } : undefined;
    };

    let length = 0;
    let start = 0;
    /** `undefined`: until the song's end. */
    let end: number | undefined;
    const interval = (): Interval =>
      fromDrop ? { start, end, fromDrop } : { start, end };
    const endOrLength = () => end ?? length;
    let peaks: Float32Array | undefined;
    let graph: Awaited<ReturnType<typeof loadReplayGraph>>;
    let graphLoaded = false;
    const updateBestPart = () => {
      bestPartButton.disabled = !length || !graph;
      if (graphLoaded) {
        bestPartButton.title = graph
          ? t(key('best-part-help'))
          : t(key('best-part-none'));
      }
    };
    const update = () => {
      drawWaveform(
        canvas,
        peaks,
        length ? endOrLength() / length : 0,
        length ? start / length : 0,
        true,
      );
      const range = `${formatTime(start)} – ${formatTime(endOrLength())}`;
      time.textContent = `${range} / ${formatTime(length)}`;
      confirm.textContent = anchor
        ? t(key('play-now'))
        : t(key('confirm'), { range });
      confirm.disabled = !length;
      for (const [button, position] of queueButtons) {
        button.disabled = !length || !queueData[position];
      }
      updateBestPart();
    };

    const timeAt = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const share = Math.min(
        1,
        Math.max(0, (event.clientX - rect.left) / rect.width),
      );
      return share * length;
    };
    /** Which handle is being dragged: the start or the end. */
    let handle: 'start' | 'end' = 'start';
    const pick = (event: PointerEvent) => {
      if (!length) return;
      fromDrop = false;
      const at = timeAt(event);
      if (handle === 'start') {
        start = Math.min(at, endOrLength() - MIN_INTERVAL);
        start = Math.max(0, start);
      } else {
        const value = Math.max(at, start + MIN_INTERVAL);
        // Dragged to the very end: play until the song's end.
        end = value >= length - 0.5 ? undefined : value;
      }
      update();
    };
    let dragging = false;
    canvas.addEventListener('pointerdown', (event) => {
      if (!length) return;
      dragging = true;
      canvas.setPointerCapture(event.pointerId);
      // Move whichever handle is closer to the pointer.
      const at = timeAt(event);
      handle =
        Math.abs(at - start) <= Math.abs(at - endOrLength()) ? 'start' : 'end';
      pick(event);
    });
    canvas.addEventListener('pointermove', (event) => dragging && pick(event));
    canvas.addEventListener('pointerup', () => {
      dragging = false;
    });

    // Keeps the selection's length if it was narrowed, otherwise 2 minutes.
    dropButton.addEventListener('click', () => {
      if (!length || drop === undefined) return;
      const selected = endOrLength() - start;
      const seconds =
        selected < length - 1
          ? selected
          : Math.min(this.bestPartLength(), length);
      start = drop;
      const value = start + seconds;
      end = value >= length - 0.5 ? undefined : value;
      fromDrop = true;
      update();
    });

    bestPartButton.addEventListener('click', () => {
      if (!length || !graph) return;
      fromDrop = false;
      const selected = endOrLength() - start;
      const seconds =
        selected < length - 1
          ? selected
          : Math.min(this.bestPartLength(), length);
      start = bestPartStart(graph, length, seconds);
      const value = start + seconds;
      end = value >= length - 0.5 ? undefined : value;
      update();
    });

    const close = () => this.closeModal();
    const play = () => {
      if (!length) return;
      close();
      this.play(videoId, interval(), watchEndpoint, transition());
    };
    $('.backdrop').addEventListener('click', close);
    cancel?.addEventListener('click', close);
    confirm.addEventListener('click', play);
    for (const [button, position] of queueButtons) {
      button.addEventListener('click', () => {
        const data = queueData[position];
        if (!length || !data) return;
        close();
        this.enqueue(videoId, interval(), data, transition());
      });
    }
    // Keep YouTube Music shortcuts from firing while the modal is open.
    host.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') close();
      if (event.key === 'Enter') play();
    });

    document.body.append(host);
    if (anchor) {
      this.unplace = placeDropdown($<HTMLElement>('.dialog'), anchor);
    }
    $<HTMLElement>('.dialog').tabIndex = -1;
    $<HTMLElement>('.dialog').focus();
    update();

    loadReplayGraph(videoId)
      .then((loaded) => {
        if (this.modal !== host) return;
        graph = loaded;
        graphLoaded = true;
        updateBestPart();
      })
      .catch(() => {});

    // Not played recently: a hidden muted player loads it in the background.
    // Its drop, tempo and key, once analysed.
    const showAnalysis = () => {
      if (this.modal !== host) return;
      const tempo = tempoCache.get(videoId);
      const blocks = loudnessCache.get(videoId);
      drop = tempo && blocks ? findDrop(tempo, blocks) : undefined;
      showInfo(tempo ?? undefined);
      dropButton.disabled = drop === undefined;
      dropButton.title =
        drop === undefined ? t(key('drop-none')) : t(key('drop-help'));
      update();
    };
    loadPeaks(videoId)
      .then(async (loaded) => {
        if (this.modal !== host || !loaded) return;
        peaks = loaded;
        update();
        // Its waveform can outlive its analysis (they're kept apart):
        // analyse it again.
        if (!tempoCache.has(videoId) || !loudnessCache.has(videoId)) {
          await loadTempo(videoId);
        }
        showAnalysis();
      })
      .catch(() => {});

    const details = await fetchDetails(videoId);
    if (this.modal !== host) return;
    length = details.length;
    if (img) {
      if (details.thumbnail) img.src = details.thumbnail;
      img.alt = details.title;
    }
    update();
  }

  /**
   * Add `videoId` to the queue with YouTube Music's own action, and play
   * only `interval` of it when its turn comes.
   */
  /**
   * Queue `videoId` without a menu (e.g. from the MCP bridge): builds the
   * same "Play next" / "Add to queue" action the song menu has.
   */
  enqueueSong(
    videoId: string,
    interval: Interval,
    position: InsertPosition,
    transition?: TransitionOverride,
  ) {
    this.enqueue(
      videoId,
      interval,
      {
        serviceEndpoint: {
          queueAddEndpoint: {
            queueTarget: {
              videoId,
              onEmptyQueue: { watchEndpoint: { videoId } },
            },
            queueInsertPosition: position,
          },
        },
      },
      transition,
    );
  }

  private enqueue(
    videoId: string,
    interval: Interval,
    data: unknown,
    override?: TransitionOverride,
  ) {
    this.autoTransitions.delete(videoId);
    if (override) this.transitions.set(videoId, override);
    else this.transitions.delete(videoId);
    const item = document.createElement(
      'ytmusic-menu-service-item-renderer',
    ) as HTMLElement & { data?: unknown; onTap?: () => void };
    item.hidden = true;
    document.body.append(item);
    item.data = data;
    try {
      item.onTap?.();
    } finally {
      setTimeout(() => item.remove(), 1000);
    }
    if (interval.start >= 1 || interval.end !== undefined) {
      this.scheduled.set(videoId, interval);
    } else if (!this.bestParts.has(videoId)) {
      // Whole songs of a best-parts run stay in it (they keep it going).
      this.scheduled.delete(videoId);
    }
  }

  /**
   * Play only these parts of their songs while a playlist plays (replaces
   * an earlier best-parts session).
   */
  startBestParts(
    parts: Map<string, Interval>,
    titles: Map<string, string> = new Map(),
  ) {
    this.endBestParts();
    for (const [videoId, interval] of parts) {
      this.scheduled.set(videoId, interval);
      this.bestParts.add(videoId);
      const title = normalizeTitle(titles.get(videoId));
      if (title) this.bestPartTitles.set(videoId, title);
    }
  }

  private endBestParts() {
    this.snapped.clear();
    for (const videoId of this.bestParts) this.scheduled.delete(videoId);
    this.bestParts.clear();
    this.bestPartTitles.clear();
  }

  /** Play `interval` of `videoId` now, crossfading from the current song. */
  play(
    videoId: string,
    interval: Interval,
    endpoint?: WatchEndpoint,
    override?: TransitionOverride,
  ) {
    const { api } = this;
    const seconds = interval.start;
    // Same song: just jump there.
    if (api.getVideoData()?.video_id === videoId) {
      this.activePart = { videoId, start: interval.start, end: interval.end };
      api.seekTo(seconds);
      return;
    }
    this.playNow = { interval, key: videoId, at: performance.now() };
    // Inside the current queue, keep the queue (play it from its position).
    const queueItem = [
      ...document.querySelectorAll<
        HTMLElement & {
          data?: {
            videoId?: string;
            navigationEndpoint?: { watchEndpoint?: WatchEndpoint };
          };
        }
      >('ytmusic-player-queue-item'),
    ].find((item) => item.data?.videoId === videoId);
    const watchEndpoint: WatchEndpoint = {
      ...(endpoint ??
        queueItem?.data?.navigationEndpoint?.watchEndpoint ?? { videoId }),
      startTimeSeconds: Math.floor(seconds),
    };

    this.prepareCrossfade(seconds, override, videoId);
    document.querySelector('ytmusic-app')?.dispatchEvent(
      new CustomEvent('yt-navigate', {
        bubbles: true,
        composed: true,
        detail: { endpoint: { watchEndpoint } },
      }),
    );
  }

  /**
   * Make the song actually play from `seconds`. YouTube Music sometimes
   * ignores the start time, and while loading it may report the requested
   * time before playing from 0:00, so only trust the position once the song
   * is really playing, and keep checking until it has stayed there.
   */
  private ensurePosition(videoId: string, seconds: number) {
    this.cancelEnsure?.();
    const { api } = this;
    const started = performance.now();
    let settledSince: number | undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Stops this check only (never a newer one), and for good even if the
    // page's timers misbehave.
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      if (this.cancelEnsure === stop) this.cancelEnsure = undefined;
    };
    const check = () => {
      if (stopped) return;
      const now = performance.now();
      if (now - started > ENSURE_TIMEOUT) {
        stop();
        return;
      }
      const video = document.querySelector('video');
      const playing =
        video &&
        !video.paused &&
        video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
      if (api.getVideoData()?.video_id === videoId && playing) {
        if (!nearStart(api.getCurrentTime(), seconds)) {
          api.seekTo(seconds);
          settledSince = undefined;
        } else {
          settledSince ??= now;
          if (now - settledSince > SETTLE_TIME) {
            stop();
            return;
          }
        }
      }
      timer = setTimeout(check, 50);
    };
    this.cancelEnsure = stop;
    timer = setTimeout(check, 50);
  }
}

/**
 * Put the dropdown under `anchor`, or above it if there's more room there,
 * always inside the window (scrolling inside if it's taller than the room).
 * Follows its own size (its content loads after it opens) and the window's.
 * Returns a function that stops following.
 */
export const placeDropdown = (dialog: HTMLElement, anchor: HTMLElement) => {
  const margin = 8;
  const gap = 6;
  const place = () => {
    const rect = anchor.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    // Its natural height, without the limit set last time.
    dialog.style.maxHeight = '';
    const height = dialog.scrollHeight;
    const width = dialog.offsetWidth;
    const downwards = height <= below || below >= above;
    const room = Math.max(0, downwards ? below : above);
    dialog.style.maxHeight = `${room}px`;
    dialog.style.overflowY = height > room ? 'auto' : '';
    const shown = Math.min(height, room);
    const top = downwards ? rect.bottom + gap : rect.top - gap - shown;
    // Start at the anchor's left edge; near the right side, end at its
    // right edge instead; always inside the window.
    let left = rect.left;
    if (left + width > window.innerWidth - margin) left = rect.right - width;
    left = Math.min(window.innerWidth - width - margin, Math.max(margin, left));
    dialog.style.top = `${Math.max(margin, top)}px`;
    dialog.style.left = `${left}px`;
  };
  place();
  const observer = new ResizeObserver(() => place());
  observer.observe(dialog);
  window.addEventListener('resize', place);
  return () => {
    observer.disconnect();
    window.removeEventListener('resize', place);
  };
};

const styles = `
  :host { position: fixed; inset: 0; z-index: 10000; font-family: Roboto, Arial, sans-serif; }
  .backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); }
  .dialog {
    position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
    width: min(440px, calc(100vw - 32px)); padding: 20px; box-sizing: border-box;
    background: #212121; border-radius: 12px; color: #fff; outline: none;
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.6);
  }
  .cover { width: 100%; aspect-ratio: 1; border-radius: 8px; overflow: hidden; background: #333; }
  .cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .waveform { display: block; width: 100%; height: 72px; margin-top: 16px; cursor: pointer; touch-action: none; }
  .time { margin-top: 6px; font-size: 13px; color: rgba(255, 255, 255, 0.7); font-variant-numeric: tabular-nums; }
  .buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
  /* Its space is kept while empty, so the dropdown doesn't grow later. */
  .info { min-height: 16px; margin-top: 4px; font-size: 12px; line-height: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: rgba(255, 255, 255, 0.55); font-variant-numeric: tabular-nums; }
  .info .fits { color: #7bd88f; }
  .info .clashes { color: #ffb86b; }
  .transition { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-top: 10px; font-size: 13px; color: rgba(255, 255, 255, 0.7); }
  .transition label { display: flex; align-items: center; gap: 8px; }
  /* Hidden but keeping its space: the dropdown keeps its size. */
  .transition label[hidden] { display: flex; visibility: hidden; }
  .transition select { min-width: 130px; }
  .transition select { background: #2a2a2a; color: #fff; border: 1px solid rgba(255, 255, 255, 0.2); border-radius: 6px; padding: 4px 6px; font: inherit; }
  .transition input[type=range] { width: 120px; accent-color: #f03; }
  .length-value { min-width: 40px; font-variant-numeric: tabular-nums; }
  button {
    border: none; border-radius: 18px; padding: 9px 18px; font: inherit; font-size: 14px;
    font-weight: 500; cursor: pointer;
  }
  .cancel { background: transparent; color: #fff; }
  .cancel:hover { background: rgba(255, 255, 255, 0.1); }
  .buttons { flex-wrap: wrap; }
  .cancel { margin-right: auto; }
  .secondary { background: rgba(255, 255, 255, 0.1); color: #fff; }
  .secondary:hover { background: rgba(255, 255, 255, 0.18); }
  .secondary:disabled { opacity: 0.4; cursor: default; }
  .confirm { background: #fff; color: #000; }
  .best-part { margin-right: auto; }
  .best-part:disabled { opacity: 0.4; cursor: default; }
  .confirm:disabled { opacity: 0.5; cursor: default; }
  :host(.dropdown) .backdrop { background: transparent; }
  :host(.dropdown) .dialog {
    transform: none; width: min(380px, calc(100vw - 16px)); padding: 14px;
    border-radius: 10px;
  }
  :host(.dropdown) .waveform { margin-top: 0; height: 64px; }
  :host(.dropdown) .buttons { margin-top: 12px; }
  :host(.dropdown) button { padding: 8px 14px; font-size: 13px; }
`;
