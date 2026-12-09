/**
 * The player queue, from YouTube Music's own queue state (the page's queue
 * rows can lag behind, e.g. marking an old song as playing). With autoplay
 * on, its suggestions (`automixItems`) play once the queue runs out: they
 * count as upcoming too (but can't be moved), unless Auto DJ keeps to the
 * queue.
 *
 * A queue entry can hold two versions of a song (the song and its music
 * video): either may be the one that plays, so they count as one.
 */
import { queueDrag } from '@/plugins/utils/renderer/queue-drag';

interface Renderer {
  videoId?: string;
  selected?: boolean;
  title?: { runs?: { text?: string }[] };
  thumbnail?: { thumbnails?: { url?: string; width?: number }[] };
  shortBylineText?: unknown;
  lengthText?: unknown;
}
interface Item {
  playlistPanelVideoRenderer?: Renderer;
  playlistPanelVideoWrapperRenderer?: {
    primaryRenderer?: { playlistPanelVideoRenderer?: Renderer };
    counterpart?: {
      counterpartRenderer?: { playlistPanelVideoRenderer?: Renderer };
    }[];
  };
}

interface Entry {
  /** Its versions' video ids (the main one first). */
  ids: string[];
  selected: boolean;
}

type QueueElement = HTMLElement & {
  queue?: {
    store?: {
      store?: {
        getState(): {
          queue?: {
            items?: Item[];
            automixItems?: Item[];
            autoplay?: boolean;
            repeatMode?: string;
            nextQueueItemId?: unknown;
          };
        };
      };
    };
  };
  dispatch?: (action: { type: string; payload: unknown }) => void;
};

const queueElement = () => document.querySelector<QueueElement>('#queue');
const queueState = () => queueElement()?.queue?.store?.store?.getState().queue;
const queueItems = () => queueState()?.items ?? [];
let autoplayCounted = true;
/** Whether autoplay's songs count as upcoming (Auto DJ's "only my queue"). */
export const countAutoplay = (counted: boolean) => {
  autoplayCounted = counted;
};

/** Autoplay's songs, played after the queue (none if it's off or repeats). */
const autoplayItems = () => {
  if (!autoplayCounted) return [];
  const state = queueState();
  return state?.autoplay && (state.repeatMode ?? 'NONE') === 'NONE'
    ? (state.automixItems ?? [])
    : [];
};

const toEntries = (items: Item[]): Entry[] =>
  items.map((item) => {
    const wrapper = item.playlistPanelVideoWrapperRenderer;
    const versions = [
      item.playlistPanelVideoRenderer ??
        wrapper?.primaryRenderer?.playlistPanelVideoRenderer,
      ...(wrapper?.counterpart ?? []).map(
        (counterpart) => counterpart.counterpartRenderer?.playlistPanelVideoRenderer,
      ),
    ];
    return {
      ids: versions.flatMap((version) =>
        version?.videoId ? [version.videoId] : [],
      ),
      selected: versions.some((version) => version?.selected),
    };
  });

const queueEntries = () => toEntries(queueItems());

/** All versions of this song in the queue (just itself if not there). */
export const versionsOf = (videoId: string) =>
  [...queueEntries(), ...toEntries(autoplayItems())].find((entry) =>
    entry.ids.includes(videoId),
  )?.ids ?? [videoId];

/** A queued song's title (any version's id), if it's in the queue. */
export const titleOf = (videoId: string) => {
  for (const item of [...queueItems(), ...autoplayItems()]) {
    const wrapper = item.playlistPanelVideoWrapperRenderer;
    const versions = [
      item.playlistPanelVideoRenderer ??
        wrapper?.primaryRenderer?.playlistPanelVideoRenderer,
      ...(wrapper?.counterpart ?? []).map(
        (counterpart) => counterpart.counterpartRenderer?.playlistPanelVideoRenderer,
      ),
    ];
    if (!versions.some((version) => version?.videoId === videoId)) continue;
    const runs = versions.find((version) => version?.title)?.title?.runs;
    return runs?.map((run) => run.text ?? '').join('') || undefined;
  }
  return undefined;
};

/**
 * A song's cover: its queue item's (any version's id), else YouTube's
 * thumbnail for it.
 */
export const thumbnailOf = (videoId: string) => {
  for (const item of queueItems()) {
    const version =
      item.playlistPanelVideoRenderer ??
      item.playlistPanelVideoWrapperRenderer?.primaryRenderer
        ?.playlistPanelVideoRenderer;
    if (!versionsOf(videoId).includes(version?.videoId ?? '')) continue;
    const url = version?.thumbnail?.thumbnails?.at(-1)?.url;
    if (url) return url;
  }
  return `https://i.ytimg.com/vi/${videoId}/default.jpg`;
};

/** Whether two ids are versions of the same song. */
export const sameSong = (a: string, b: string) =>
  a === b || versionsOf(a).includes(b);

/**
 * Where the playing song is in the queue. By its id when known: the
 * queue's own "selected" mark can still be on the previous song.
 */
const playingIndex = (entries: Entry[], playing?: string) => {
  if (playing) {
    const marked = entries.findIndex(
      (entry) => entry.selected && entry.ids.includes(playing),
    );
    if (marked >= 0) return marked;
    const found = entries.findIndex((entry) => entry.ids.includes(playing));
    if (found >= 0) return found;
  }
  return entries.findIndex((entry) => entry.selected);
};

/** The song after the playing one (`playing`: its id, if known). */
export const nextInQueue = (playing?: string) =>
  upcomingSongs(playing)[0]?.[0];

/** The songs after the playing one (each: its versions' ids), autoplay's last. */
export const upcomingSongs = (playing?: string) => {
  const entries = queueEntries();
  const current = playingIndex(entries, playing);
  if (current < 0) return [];
  return [
    ...entries.slice(current + 1),
    ...toEntries(autoplayItems()),
  ].map((entry) => entry.ids);
};

/** The queued songs after the playing one (not autoplay's). */
export const queuedSongs = (playing?: string) => {
  const entries = queueEntries();
  const current = playingIndex(entries, playing);
  if (current < 0) return [];
  return entries.slice(current + 1).map((entry) => entry.ids);
};

/** Take every song after the playing one out of the queue; how many. */
export const clearUpNext = (playing?: string) => {
  const queue = queueElement();
  if (!queue?.dispatch) return 0;
  const entries = queueEntries();
  const current = playingIndex(entries, playing);
  if (current < 0) return 0;
  for (let i = entries.length - 1; i > current; i--) {
    queue.dispatch({ type: 'REMOVE_ITEM', payload: i });
  }
  return entries.length - 1 - current;
};

/**
 * The song after the playing one plays next: take its later copies (any
 * version) out of the queue. How many were taken out.
 */
export const dropLaterCopies = (playing?: string) => {
  const queue = queueElement();
  // (Not while a queue row is held: it would land in the wrong place.)
  if (!queue?.dispatch || queueDrag()) return 0;
  const entries = queueEntries();
  const current = playingIndex(entries, playing);
  const next = entries[current + 1];
  if (current < 0 || !next) return 0;
  let dropped = 0;
  for (let i = entries.length - 1; i > current + 1; i--) {
    if (entries[i].ids.some((id) => next.ids.includes(id))) {
      queue.dispatch({ type: 'REMOVE_ITEM', payload: i });
      dropped++;
    }
  }
  return dropped;
};

/**
 * Move this song (any version's id) to play right after the playing one.
 * False if it isn't queued after it, or the queue can't be changed.
 */
export const moveToNext = (videoId: string, playing?: string) => {
  const queue = queueElement();
  if (!queue?.dispatch || queueDrag()) return false;
  const entries = queueEntries();
  const current = playingIndex(entries, playing);
  const index = entries.findIndex(
    (entry, i) => i > current && entry.ids.includes(videoId),
  );
  if (current < 0 || index < 0) return false;
  if (index === current + 1) return true;
  const item = queueItems()[index];
  queue.dispatch({ type: 'REMOVE_ITEM', payload: index });
  queue.dispatch({
    type: 'ADD_ITEMS',
    payload: {
      nextQueueItemId:
        queue.queue?.store?.store?.getState().queue?.nextQueueItemId,
      index: current + 1,
      items: [item],
      shuffleEnabled: false,
      shouldAssignIds: true,
    },
  });
  dropLaterCopies(playing);
  return true;
};

/** A queue row as a list shows it. */
export interface QueueRow {
  /** Its place in the queue (counting the songs that played). */
  index: number;
  /** Its versions' video ids (the main one first). */
  ids: string[];
  title: string;
  artist: string;
  thumbnail?: string;
  length?: string;
  /** It's the playing song. */
  playing: boolean;
  /** Autoplay's (after the queue): can't be moved or taken out here. */
  autoplay?: boolean;
}

const runsText = (value: unknown) => {
  const node = value as
    | { runs?: { text?: string }[]; simpleText?: string }
    | undefined;
  return (
    node?.runs?.map((run) => run.text ?? '').join('') ?? node?.simpleText ?? ''
  );
};

/**
 * The playing song, the queued ones after it, then autoplay's (as "Up
 * next" shows them).
 */
export const queueRows = (playing?: string): QueueRow[] => {
  const items = queueItems();
  const entries = toEntries(items);
  const current = playingIndex(entries, playing);
  const from = Math.max(0, current);
  const autoplay = autoplayItems();
  const autoplayEntries = toEntries(autoplay);
  return [...items.slice(from), ...autoplay].map((item, i) => {
    const queued = from + i < items.length;
    const index = queued ? from + i : -1;
    const version =
      item.playlistPanelVideoRenderer ??
      item.playlistPanelVideoWrapperRenderer?.primaryRenderer
        ?.playlistPanelVideoRenderer;
    return {
      index,
      ids: queued
        ? entries[index].ids
        : autoplayEntries[from + i - items.length].ids,
      title: runsText(version?.title),
      artist: runsText(version?.shortBylineText),
      thumbnail: version?.thumbnail?.thumbnails?.at(-1)?.url,
      length: runsText(version?.lengthText) || undefined,
      playing: queued && index === current,
      ...(queued ? {} : { autoplay: true }),
    };
  });
};

/**
 * The queue entry at `index`, if it still holds `videoId` (any version)
 * and comes after the playing song: the queue can change in between.
 */
const laterEntry = (index: number, videoId: string, playing?: string) => {
  const entries = queueEntries();
  const current = playingIndex(entries, playing);
  return current >= 0 && index > current && entries[index]?.ids.includes(videoId);
};

/** Take a song after the playing one out of the queue. */
export const removeFromQueue = (
  index: number,
  videoId: string,
  playing?: string,
) => {
  const queue = queueElement();
  if (!queue?.dispatch || queueDrag() || !laterEntry(index, videoId, playing)) {
    return false;
  }
  queue.dispatch({ type: 'REMOVE_ITEM', payload: index });
  return true;
};

/**
 * Move a song after the playing one to `to` (also after the playing one).
 */
export const moveInQueue = (
  index: number,
  videoId: string,
  to: number,
  playing?: string,
) => {
  const queue = queueElement();
  if (!queue?.dispatch || queueDrag() || !laterEntry(index, videoId, playing)) {
    return false;
  }
  const current = playingIndex(queueEntries(), playing);
  const last = queueItems().length - 1;
  const target = Math.min(last, Math.max(current + 1, to));
  if (target === index) return true;
  const item = queueItems()[index];
  queue.dispatch({ type: 'REMOVE_ITEM', payload: index });
  queue.dispatch({
    type: 'ADD_ITEMS',
    payload: {
      nextQueueItemId:
        queue.queue?.store?.store?.getState().queue?.nextQueueItemId,
      index: target,
      items: [item],
      shuffleEnabled: false,
      shouldAssignIds: true,
    },
  });
  return true;
};
