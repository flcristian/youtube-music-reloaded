/**
 * A small badge on each analysed song's row, card and queue item: its
 * tempo and key (more in its tooltip), or how its analysis is going. Songs
 * that would mix well after the playing one (as Auto DJ sees it) are green:
 * filled when tempo and key fit, outlined when only the tempo does.
 */
import { t } from '@/i18n';
import { getDjFeatures, songFit } from '@/plugins/utils/renderer/dj-registry';
import { DRAG_COPY, queueDrag } from '@/plugins/utils/renderer/queue-drag';

import type { LibrarySong, SongLibrary } from './library';

const key = (name: string) => `plugins.song-library.badge.${name}`;

const CLASS = 'song-library-badge';
/** How often it looks whether another song plays, in ms. */
const WATCH_EVERY = 1000;

const styles = `
.${CLASS} {
  flex: none;
  display: inline-block;
  margin-left: 8px;
  padding: 0 6px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 8px;
  font-size: 11px;
  line-height: 16px;
  color: var(--ytmusic-text-secondary, #aaa);
  white-space: nowrap;
  vertical-align: middle;
}
ytmusic-two-row-item-renderer .${CLASS},
ytmusic-player-queue-item .${CLASS} {
  margin: 2px 0 0;
  align-self: flex-start;
}
.${CLASS}.pending { border-style: dashed; }
/* The queue's rows are a fixed height: with the badge as a third line,
   they grow (with room around it, like the other rows). */
/* YouTube Music shifts the dragged row's copy so its left edge is at the
   mouse: keep it where it was picked up instead. */
${DRAG_COPY} {
  transform: none !important;
}
ytmusic-player-queue-item:has(.${CLASS}) {
  height: auto !important;
  min-height: 56px;
  padding-top: 8px !important;
  padding-bottom: 8px !important;
}
.${CLASS}.fit-great {
  border-color: #3ddc84;
  background: rgba(61, 220, 132, 0.18);
  color: #3ddc84;
}
.${CLASS}.fit-tempo { border-color: #3ddc84; color: #3ddc84; }
`;

type Rendered = HTMLElement & { data?: Record<string, unknown> };
type Player = HTMLElement & { getVideoData?: () => { video_id?: string } };

const formatTime = (seconds: number) => {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** The song a row, card or queue item shows, and where its badge goes. */
const targets = () => {
  const found: { videoId: string; parent: Element }[] = [];
  for (const row of document.querySelectorAll<Rendered>(
    'ytmusic-responsive-list-item-renderer',
  )) {
    const data = row.data;
    const videoId =
      (data?.playlistItemData as { videoId?: string } | undefined)?.videoId ??
      (
        (
          (
            (data?.overlay as Record<string, unknown> | undefined)
              ?.musicItemThumbnailOverlayRenderer as
              | Record<string, unknown>
              | undefined
          )?.content as Record<string, unknown> | undefined
        )?.musicPlayButtonRenderer as
          | { playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } } }
          | undefined
      )?.playNavigationEndpoint?.watchEndpoint?.videoId;
    const parent = row.querySelector('.title-column');
    if (videoId && parent) found.push({ videoId, parent });
  }
  for (const card of document.querySelectorAll<Rendered>(
    'ytmusic-two-row-item-renderer',
  )) {
    // Songs only (albums, playlists, artists… open a page).
    const videoId = (
      card.data?.navigationEndpoint as
        | { watchEndpoint?: { videoId?: string } }
        | undefined
    )?.watchEndpoint?.videoId;
    const parent = card.querySelector('.details');
    if (videoId && parent) found.push({ videoId, parent });
  }
  for (const item of document.querySelectorAll<Rendered>(
    'ytmusic-player-queue-item',
  )) {
    const videoId = item.data?.videoId as string | undefined;
    const parent = item.querySelector('.song-title');
    if (videoId && parent?.parentElement) {
      found.push({ videoId, parent: parent.parentElement });
    }
  }
  return found;
};

const describe = (song: LibrarySong) => {
  const lines: string[] = [];
  if (song.key) lines.push(t(key('key'), { key: song.key.name, camelot: song.key.camelot }));
  if (song.drop !== undefined) lines.push(t(key('drop'), { time: formatTime(song.drop) }));
  if (song.loudness !== undefined) lines.push(t(key('loudness'), { db: song.loudness }));
  lines.push(t(key(`lyrics-${song.lyrics}`)));
  return lines.join('\n');
};

export class Badges {
  private observer?: MutationObserver;
  private style?: HTMLStyleElement;
  private scheduled = false;
  private unlisten?: () => void;
  private watch?: ReturnType<typeof setInterval>;
  /** The playing song (and its tempo / key) the badges were matched to. */
  private matchedTo = '';

  constructor(private readonly library: SongLibrary) {}

  start() {
    this.style = document.createElement('style');
    this.style.textContent = styles;
    document.head.append(this.style);
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(document.body, { childList: true, subtree: true });
    this.unlisten = this.library.onChange(() => this.schedule());
    // Another song plays (or its tempo becomes known): match them again.
    this.watch = setInterval(() => {
      const playing = this.playing();
      const now = playing
        ? `${playing.videoId}/${playing.bpm}/${playing.camelot}`
        : '';
      if (now !== this.matchedTo) this.schedule();
    }, WATCH_EVERY);
    this.schedule();
  }

  stop() {
    this.observer?.disconnect();
    this.unlisten?.();
    clearInterval(this.watch);
    this.style?.remove();
    for (const badge of document.querySelectorAll(`.${CLASS}`)) badge.remove();
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      this.render();
    });
  }

  /** The playing song's id, tempo and key (to match songs against). */
  private playing() {
    const videoId = document
      .querySelector<Player>('#movie_player')
      ?.getVideoData?.()?.video_id;
    if (!videoId) return undefined;
    const tempo = getDjFeatures()?.tempoOf(videoId);
    const song = this.library.get(videoId);
    return {
      videoId,
      bpm: tempo?.bpm ?? song?.bpm,
      camelot: tempo?.key?.camelot ?? song?.key?.camelot,
    };
  }

  private render() {
    // While a queue row is held, only the copy of it that follows the mouse
    // (rows changing height under it would make it land in the wrong place).
    const dragging = !!queueDrag();
    const playing = this.playing();
    this.matchedTo = playing
      ? `${playing.videoId}/${playing.bpm}/${playing.camelot}`
      : '';
    for (const { videoId, parent } of targets()) {
      if (dragging && !parent.closest(DRAG_COPY)) continue;
      let badge = parent.querySelector<HTMLElement>(`:scope > .${CLASS}`);
      const song = this.library.get(videoId);
      const status = this.library.status(videoId);
      let text = '';
      let title = '';
      let fit: ReturnType<typeof songFit>;
      if (status) {
        text = t(key(status));
      } else if (song?.failed) {
        text = t(key('failed'));
      } else if (song?.bpm) {
        text = song.key
          ? `${Math.round(song.bpm)} BPM · ${song.key.name} ${song.key.camelot}`
          : `${Math.round(song.bpm)} BPM`;
        title = describe(song);
        if (playing && videoId !== playing.videoId) {
          fit = songFit(playing, { bpm: song.bpm, camelot: song.key?.camelot });
          if (fit) title = `${t(key(`fit-${fit}`))}\n${title}`;
        }
      }
      if (!text) {
        badge?.remove();
        continue;
      }
      if (!badge) {
        badge = document.createElement('span');
        badge.className = CLASS;
        parent.append(badge);
      }
      // Only real changes (each write is a mutation, which renders again).
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.title !== title) badge.title = title;
      badge.classList.toggle('pending', !!status);
      badge.classList.toggle('fit-great', fit === 'great');
      badge.classList.toggle('fit-tempo', fit === 'tempo');
    }
  }
}
