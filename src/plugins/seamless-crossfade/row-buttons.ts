/**
 * Song rows (playlists, albums, …): in place of the select checkbox, two
 * icon buttons on hover: play next, and add to the queue.
 */
import { t } from '@/i18n';

import type { InsertPosition } from './play-from';

const STYLE_ID = 'seamless-crossfade-row-buttons-style';
const CLASS = 'sc-row-buttons';
const ROW = 'ytmusic-responsive-list-item-renderer';

export const ICONS = {
  // Material "playlist_play" and "playlist_add": a list with a play
  // triangle, a list with a plus.
  next: 'M19 9H2v2h17V9zm0-4H2v2h17V5zM2 15h13v-2H2v2zm15-2v6l5-3-5-3z',
  queue: 'M14 10H3v2h11v-2zm0-4H3v2h11V6zm4 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM3 16h7v-2H3v2z',
};
/** A tick, drawn as a line (so it can draw itself in). */
export const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
/** How long (ms) the tick stays before the icon comes back. */
export const DONE_FOR = 1400;

const CSS = `
  ${ROW}[show-checkbox] yt-checkbox-renderer { display: none !important; }
  .${CLASS} {
    position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
    display: flex; gap: 2px; opacity: 0; pointer-events: none;
  }
  ${ROW}[show-checkbox]:hover .${CLASS},
  ${ROW}[show-checkbox][focus-within] .${CLASS} { opacity: 1; pointer-events: auto; }
  .${CLASS} button {
    position: relative; width: 32px; height: 32px; padding: 0; border: 0;
    border-radius: 50%; background: none; color: rgb(170, 170, 170);
    cursor: pointer; display: flex; align-items: center; justify-content: center;
    transition: background-color 0.25s, color 0.2s, transform 0.15s;
  }
  .${CLASS} button:hover { color: #fff; background: rgba(255, 255, 255, 0.1); }
  .${CLASS} button:active { transform: scale(0.88); }
  .${CLASS} svg { position: absolute; width: 22px; height: 22px; }
  .${CLASS} .icon {
    fill: currentColor;
    transition: opacity 0.2s, transform 0.3s cubic-bezier(0.3, 0, 0.2, 1);
  }
  .${CLASS} .check {
    fill: none; stroke: #1ed760; stroke-width: 2.6;
    stroke-linecap: round; stroke-linejoin: round;
    stroke-dasharray: 22; stroke-dashoffset: 22; opacity: 0;
    transition: stroke-dashoffset 0.35s 0.1s cubic-bezier(0.3, 0, 0.2, 1), opacity 0.1s 0.1s;
  }
  .${CLASS} button.done { background: rgba(30, 215, 96, 0.16); }
  .${CLASS} button.done .icon { opacity: 0; transform: scale(0.4) rotate(-45deg); }
  .${CLASS} button.done .check { stroke-dashoffset: 0; opacity: 1; }
  /* Coming back: the tick fades, the icon grows back in. */
  .${CLASS} button:not(.done) .check { transition: opacity 0.2s; }
  /* Shown while it's ticked, even off the row. */
  .${CLASS}:has(button.done) { opacity: 1; }
`;

type Row = HTMLElement & {
  data?: {
    playlistItemData?: { videoId?: string };
    overlay?: {
      musicItemThumbnailOverlayRenderer?: {
        content?: {
          musicPlayButtonRenderer?: {
            playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
          };
        };
      };
    };
  };
};

/** The song a row plays. */
const videoIdOf = (row: Row) =>
  row.data?.playlistItemData?.videoId ??
  row.data?.overlay?.musicItemThumbnailOverlayRenderer?.content
    ?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId;

export class RowButtons {
  constructor(
    private readonly enqueue: (videoId: string, position: InsertPosition) => void,
  ) {}

  install() {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.append(style);
    }
    // Added to a row when the pointer first comes over it.
    document.addEventListener('pointerover', this.onOver, true);
  }

  uninstall() {
    document.removeEventListener('pointerover', this.onOver, true);
    document.getElementById(STYLE_ID)?.remove();
    for (const buttons of document.querySelectorAll(`.${CLASS}`)) {
      buttons.remove();
    }
  }

  private readonly onOver = (event: Event) => {
    const row = event
      .composedPath()
      .find(
        (node): node is Row =>
          node instanceof HTMLElement && node.tagName === ROW.toUpperCase(),
      );
    if (!row?.hasAttribute('show-checkbox')) return;
    const columns = row.querySelector<HTMLElement>('.fixed-columns');
    if (!columns || columns.querySelector(`.${CLASS}`)) return;
    columns.append(this.create(row));
  };

  private create(row: Row) {
    const box = document.createElement('div');
    box.className = CLASS;
    const button = (
      icon: keyof typeof ICONS,
      label: string,
      position: InsertPosition,
    ) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.title = label;
      element.setAttribute('aria-label', label);
      element.innerHTML =
        `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[icon]}"/></svg>` +
        `<svg class="check" viewBox="0 0 24 24" aria-hidden="true"><path d="${CHECK}"/></svg>`;
      let undo: ReturnType<typeof setTimeout> | undefined;
      // The row never sees it (no select, no play).
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        element.addEventListener(type, (event) => event.stopPropagation());
      }
      element.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        // Read now: rows are reused for other songs as the list scrolls.
        const videoId = videoIdOf(row);
        if (!videoId) return;
        this.enqueue(videoId, position);
        // A tick draws itself in, then the icon comes back.
        clearTimeout(undo);
        element.classList.remove('done');
        // (A reflow, so a quick second click plays it again.)
        element.getBoundingClientRect();
        element.classList.add('done');
        undo = setTimeout(() => element.classList.remove('done'), DONE_FOR);
      });
      return element;
    };
    box.append(
      button(
        'next',
        t('plugins.seamless-crossfade.row-buttons.next'),
        'INSERT_AFTER_CURRENT_VIDEO',
      ),
      button(
        'queue',
        t('plugins.seamless-crossfade.row-buttons.queue'),
        'INSERT_AT_END',
      ),
    );
    return box;
  }
}
