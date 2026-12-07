/**
 * "Analyze song" in a song's menu, "Analyze playlist" in a playlist's (or
 * album's) menu: their songs go into the song library, analysed in the
 * background.
 */
import { t } from '@/i18n';
import {
  menuPlaylist,
  playlistTracks,
} from '@/plugins/seamless-crossfade/best-parts-playlist';
import { menuVideoId } from '@/plugins/seamless-crossfade/play-from';

import type { SongLibrary } from './library';

// Material "analytics" icon.
const ICON =
  'M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM9 17H7v-7h2v7zm4 0h-2V7h2v10zm4 0h-2v-4h2v4z';

const key = (name: string) => `plugins.song-library.menu.${name}`;

const createItem = (label: string, action: () => void) => {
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
  item.querySelector('span')!.textContent = label;
  item.addEventListener('mouseenter', () => {
    item.style.background =
      'var(--ytmusic-menu-item-hover-background-color, rgba(255,255,255,0.1))';
  });
  item.addEventListener('mouseleave', () => {
    item.style.background = '';
  });
  item.addEventListener('click', () => {
    document
      .querySelector<HTMLElement & { close?: () => void }>(
        'ytmusic-popup-container tp-yt-iron-dropdown',
      )
      ?.close?.();
    action();
  });
  return item;
};

export class AnalyzeMenu {
  private observer?: MutationObserver;
  private songItem?: HTMLElement;
  private playlistItem?: HTMLElement;
  private videoId?: string;
  private playlistId?: string;

  constructor(private readonly library: SongLibrary) {}

  install() {
    const container = document.querySelector('ytmusic-popup-container');
    if (!container) return;
    this.songItem = createItem(t(key('song')), () => {
      if (this.videoId) this.library.add([{ videoId: this.videoId }]);
    });
    this.playlistItem = createItem(t(key('playlist')), () => {
      if (this.playlistId) this.analysePlaylist(this.playlistId);
    });
    this.observer = new MutationObserver(() => this.addToMenu());
    this.observer.observe(container, { childList: true, subtree: true });
  }

  uninstall() {
    this.observer?.disconnect();
    this.songItem?.remove();
    this.playlistItem?.remove();
  }

  private addToMenu() {
    const listbox = document.querySelector(
      'ytmusic-menu-popup-renderer tp-yt-paper-listbox',
    );
    if (!listbox || !this.songItem || !this.playlistItem) return;
    const videoId = menuVideoId(listbox);
    const playlistId = videoId ? undefined : menuPlaylist(listbox);
    this.videoId = videoId;
    this.playlistId = playlistId;
    const shown = videoId
      ? this.songItem
      : playlistId
        ? this.playlistItem
        : undefined;
    for (const item of [this.songItem, this.playlistItem]) {
      if (item !== shown) item.remove();
    }
    // Last in the menu (other plugins place theirs relative to YouTube
    // Music's own items).
    if (shown && listbox.lastElementChild !== shown) listbox.append(shown);
  }

  private analysePlaylist(playlistId: string) {
    playlistTracks(playlistId)
      .then((tracks) =>
        this.library.add(
          tracks.map((track) => ({
            videoId: track.videoId,
            title: track.title,
            // "Artist • Album • 3:12": the artist.
            artist: track.subtitle.split(' • ')[0] ?? '',
          })),
        ),
      )
      .catch(console.warn);
  }
}
