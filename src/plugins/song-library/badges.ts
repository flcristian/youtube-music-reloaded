/**
 * A small badge on each analysed song's row, card and queue item: its
 * tempo and key (more in its tooltip), or how its analysis is going.
 */
import { t } from '@/i18n';

import type { LibrarySong, SongLibrary } from './library';

const key = (name: string) => `plugins.song-library.badge.${name}`;

const CLASS = 'song-library-badge';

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
`;

type Rendered = HTMLElement & { data?: Record<string, unknown> };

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

  constructor(private readonly library: SongLibrary) {}

  start() {
    this.style = document.createElement('style');
    this.style.textContent = styles;
    document.head.append(this.style);
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(document.body, { childList: true, subtree: true });
    this.unlisten = this.library.onChange(() => this.schedule());
    this.schedule();
  }

  stop() {
    this.observer?.disconnect();
    this.unlisten?.();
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

  private render() {
    for (const { videoId, parent } of targets()) {
      let badge = parent.querySelector<HTMLElement>(`:scope > .${CLASS}`);
      const song = this.library.get(videoId);
      const status = this.library.status(videoId);
      let text = '';
      let title = '';
      if (status) {
        text = t(key(status));
      } else if (song?.failed) {
        text = t(key('failed'));
      } else if (song?.bpm) {
        text = song.key
          ? `${Math.round(song.bpm)} BPM · ${song.key.name} ${song.key.camelot}`
          : `${Math.round(song.bpm)} BPM`;
        title = describe(song);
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
    }
  }
}
