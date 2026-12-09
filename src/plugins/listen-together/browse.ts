/**
 * Any YouTube Music page (home, explore, library, search, an album, an
 * artist, a playlist…) as the friends' page draws it: a header, then
 * sections (shelves, carousels, chips) of items. Read from YouTube Music's
 * own responses, under the host's account; only reading.
 */
import { findAll, parseContinuation } from '@/plugins/utils/renderer/innertube';

type Json = Record<string, unknown>;

/** Where an item leads (a page), or what it plays (a song / video). */
export interface BrowseItem {
  title: string;
  subtitle: string;
  thumbnail?: string;
  /** Round (an artist). */
  round?: boolean;
  /** A wide (16:9) picture: a video. */
  wide?: boolean;
  videoId?: string;
  browseId?: string;
  params?: string;
  /** Its length, for songs (e.g. "3:41"). */
  length?: string;
}

export interface BrowseSection {
  kind: 'carousel' | 'list' | 'chips' | 'text';
  title?: string;
  /** For `text`: a description. */
  text?: string;
  items: BrowseItem[];
}

export interface BrowsePage {
  header?: {
    title: string;
    subtitle: string;
    description?: string;
    thumbnail?: string;
    round?: boolean;
  };
  sections: BrowseSection[];
  /** More of it (a continuation token). */
  next?: string;
}

const obj = (value: unknown) =>
  value && typeof value === 'object' ? (value as Json) : undefined;

const text = (value: unknown) => {
  const node = obj(value) as
    | { runs?: { text?: string }[]; simpleText?: string }
    | undefined;
  return (
    node?.runs?.map((run) => run.text ?? '').join('') ?? node?.simpleText ?? ''
  );
};

/** The best picture in a thumbnail object, around `width` wide. */
const picture = (value: unknown, width = 544) => {
  const list = findAll(value, 'thumbnails')[0] as
    | { url?: string; width?: number }[]
    | undefined;
  if (!list?.length) return undefined;
  const sorted = [...list].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  const url = (sorted.find((it) => (it.width ?? 0) >= width) ?? sorted.at(-1))
    ?.url;
  return url?.startsWith('//') ? `https:${url}` : url;
};

const browseOf = (endpoint: unknown) => {
  const browse = obj(obj(endpoint)?.browseEndpoint);
  if (!browse || typeof browse.browseId !== 'string') return undefined;
  const pageType = (
    obj(
      obj(browse.browseEndpointContextSupportedConfigs)
        ?.browseEndpointContextMusicConfig,
    ) as { pageType?: string } | undefined
  )?.pageType;
  return {
    browseId: browse.browseId,
    params: typeof browse.params === 'string' ? browse.params : undefined,
    round:
      pageType === 'MUSIC_PAGE_TYPE_ARTIST' ||
      pageType === 'MUSIC_PAGE_TYPE_USER_CHANNEL',
  };
};

const videoOf = (endpoint: unknown) => {
  const watch = obj(obj(endpoint)?.watchEndpoint);
  return typeof watch?.videoId === 'string' ? watch.videoId : undefined;
};

/** A card (carousels, grids). */
const twoRowItem = (item: Json): BrowseItem | undefined => {
  const browse = browseOf(item.navigationEndpoint);
  const videoId = videoOf(item.navigationEndpoint);
  if (!browse && !videoId) return undefined;
  return {
    title: text(item.title),
    subtitle: text(item.subtitle),
    thumbnail: picture(item.thumbnailRenderer),
    videoId,
    ...browse,
    ...(typeof item.aspectRatio === 'string' && item.aspectRatio.includes('16_9')
      ? { wide: true }
      : {}),
  };
};

/** A row (songs, and lists of albums / artists in search). */
const listItem = (item: Json): BrowseItem | undefined => {
  const columns = (item.flexColumns as Json[] | undefined) ?? [];
  const cell = (index: number) =>
    obj(columns[index]?.musicResponsiveListItemFlexColumnRenderer)?.text;
  const titleRuns = (obj(cell(0))?.runs as Json[] | undefined) ?? [];
  const browse = browseOf(item.navigationEndpoint);
  // A row leading to a page (an album, an artist…) opens it, even with a
  // play button on its picture; a song's row plays.
  const videoId =
    (obj(item.playlistItemData)?.videoId as string | undefined) ??
    videoOf(titleRuns[0]?.navigationEndpoint) ??
    (browse
      ? undefined
      : findAll(item.overlay, 'watchEndpoint')
          .map((it) => obj(it)?.videoId)
          .find((it): it is string => typeof it === 'string'));
  if (!videoId && !browse) return undefined;
  const fixed = (item.fixedColumns as Json[] | undefined) ?? [];
  const length = text(
    obj(fixed[0]?.musicResponsiveListItemFixedColumnRenderer)?.text,
  );
  return {
    title: text(cell(0)),
    subtitle: columns
      .slice(1)
      .map((_, i) => text(cell(i + 1)))
      .filter(Boolean)
      .join(' • '),
    thumbnail: picture(item.thumbnail, 120),
    videoId,
    // A song's row leads nowhere: it plays.
    ...(videoId ? {} : browse),
    length: length || undefined,
  };
};

const navigationButton = (item: Json): BrowseItem | undefined => {
  const browse = browseOf(item.clickCommand);
  return browse && { title: text(item.buttonText), subtitle: '', ...browse };
};

const chip = (item: Json): BrowseItem | undefined => {
  const browse = browseOf(item.navigationEndpoint);
  return browse && { title: text(item.text), subtitle: '', ...browse };
};

/** The items directly in a list of renderers. */
const itemsOf = (contents: unknown): BrowseItem[] => {
  const list = Array.isArray(contents) ? (contents as Json[]) : [];
  return list.flatMap((entry) => {
    const two = obj(entry.musicTwoRowItemRenderer);
    if (two) return twoRowItem(two) ?? [];
    const row = obj(entry.musicResponsiveListItemRenderer);
    if (row) return listItem(row) ?? [];
    const button = obj(entry.musicNavigationButtonRenderer);
    if (button) return navigationButton(button) ?? [];
    const cloud = obj(entry.chipCloudChipRenderer);
    if (cloud) return chip(cloud) ?? [];
    return [];
  });
};

const shelfTitle = (shelf: Json) =>
  text(shelf.title) ||
  text(obj(obj(shelf.header)?.musicCarouselShelfBasicHeaderRenderer)?.title) ||
  text(obj(obj(shelf.header)?.musicSideAlignedItemRenderer)) ||
  undefined;

/** A shelf renderer as a section (none: not one, or empty). */
const section = (key: string, shelf: Json): BrowseSection | undefined => {
  switch (key) {
    case 'musicCarouselShelfRenderer':
    case 'musicImmersiveCarouselShelfRenderer': {
      const contents = (shelf.contents as Json[] | undefined) ?? [];
      // Rows of songs (e.g. "Quick picks") stay rows; cards scroll sideways.
      const cards = contents.some(
        (entry) => entry.musicTwoRowItemRenderer || entry.musicNavigationButtonRenderer,
      );
      return {
        kind: cards ? 'carousel' : 'list',
        title: shelfTitle(shelf),
        items: itemsOf(contents),
      };
    }
    case 'gridRenderer':
      return {
        kind: 'carousel',
        title: text(obj(obj(shelf.header)?.gridHeaderRenderer)?.title) || undefined,
        items: itemsOf(shelf.items),
      };
    case 'musicShelfRenderer':
    case 'musicPlaylistShelfRenderer':
      return { kind: 'list', title: shelfTitle(shelf), items: itemsOf(shelf.contents) };
    case 'musicCardShelfRenderer': {
      // Search's top result: the result, then what's under it.
      const top: BrowseItem | undefined = (() => {
        const browse = browseOf(shelf.onTap ?? obj(shelf.title)?.runs);
        const runs = (obj(shelf.title)?.runs as Json[] | undefined) ?? [];
        const videoId =
          videoOf(shelf.onTap) ?? videoOf(runs[0]?.navigationEndpoint);
        const target = browse ?? browseOf(runs[0]?.navigationEndpoint);
        if (!videoId && !target) return undefined;
        return {
          title: text(shelf.title),
          subtitle: text(shelf.subtitle),
          thumbnail: picture(shelf.thumbnail),
          videoId,
          ...(videoId ? {} : target),
        };
      })();
      return {
        kind: 'list',
        title: text(obj(obj(shelf.header)?.musicCardShelfHeaderBasicRenderer)?.title) || 'Top result',
        items: [...(top ? [top] : []), ...itemsOf(shelf.contents)],
      };
    }
    case 'musicDescriptionShelfRenderer':
      return {
        kind: 'text',
        title: text(shelf.header) || undefined,
        text: text(shelf.description),
        items: [],
      };
    case 'chipCloudRenderer':
      return { kind: 'chips', items: itemsOf(shelf.chips) };
    default:
      return undefined;
  }
};

const SECTIONS = new Set([
  'musicCarouselShelfRenderer',
  'musicImmersiveCarouselShelfRenderer',
  'gridRenderer',
  'musicShelfRenderer',
  'musicPlaylistShelfRenderer',
  'musicCardShelfRenderer',
  'musicDescriptionShelfRenderer',
  'chipCloudRenderer',
]);

const HEADERS = [
  'musicImmersiveHeaderRenderer',
  'musicVisualHeaderRenderer',
  'musicResponsiveHeaderRenderer',
  'musicDetailHeaderRenderer',
];

const headerOf = (json: unknown): BrowsePage['header'] => {
  for (const key of HEADERS) {
    const header = obj(findAll(json, key)[0]);
    if (!header) continue;
    const description =
      text(header.description) ||
      text(obj(obj(header.description)?.musicDescriptionShelfRenderer)?.description);
    return {
      title: text(header.title),
      subtitle: [
        text(header.straplineTextOne),
        text(header.subtitle),
        text(header.secondSubtitle),
      ]
        .filter(Boolean)
        .join(' • '),
      description: description || undefined,
      thumbnail: picture(header.thumbnail ?? header.foregroundThumbnail, 544),
      round: key === 'musicImmersiveHeaderRenderer' || key === 'musicVisualHeaderRenderer',
    };
  }
  return undefined;
};

/**
 * The sections, in order: every shelf found (not looking inside one), and
 * rows / cards found outside any (a continuation's) as one list.
 */
const sectionsOf = (json: unknown) => {
  const sections: BrowseSection[] = [];
  const looseRows: unknown[] = [];
  const looseCards: unknown[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const value = obj(node);
    if (!value) return;
    for (const [key, child] of Object.entries(value)) {
      if (SECTIONS.has(key)) {
        const found = obj(child) && section(key, child as Json);
        if (found && (found.items.length || found.text)) sections.push(found);
      } else if (key === 'musicResponsiveListItemRenderer') {
        looseRows.push({ [key]: child });
      } else if (key === 'musicTwoRowItemRenderer') {
        looseCards.push({ [key]: child });
      } else if (!HEADERS.includes(key)) {
        walk(child);
      }
    }
  };
  walk(json);
  const rows = itemsOf(looseRows);
  if (rows.length) sections.push({ kind: 'list', items: rows });
  const cards = itemsOf(looseCards);
  if (cards.length) sections.push({ kind: 'carousel', items: cards });
  // Cards without pictures (Explore's "New releases", moods) are buttons.
  for (const found of sections) {
    if (
      found.kind === 'carousel' &&
      found.items.every((it) => !it.thumbnail && it.browseId)
    ) {
      found.kind = 'chips';
    }
  }
  // Untitled chips (home's moods) go first, as they're shown.
  return [
    ...sections.filter((it) => it.kind === 'chips' && !it.title),
    ...sections.filter((it) => !(it.kind === 'chips' && !it.title)),
  ];
};

export const toPage = (json: unknown): BrowsePage => {
  const header = headerOf(json);
  const sections = sectionsOf(json);
  // An album's songs have no pictures of their own: the album's.
  if (header?.thumbnail) {
    for (const found of sections) {
      if (found.kind !== 'list') continue;
      for (const item of found.items) item.thumbnail ??= header.thumbnail;
    }
  }
  return { header, sections, next: parseContinuation(json) };
};

/** Search's filters (as YouTube Music's chips under the search box). */
export const SEARCH_FILTERS: Record<string, string> = {
  songs: 'EgWKAQIIAWoKEAkQBRAKEAMQBA==',
  videos: 'EgWKAQIQAWoKEAkQChAFEAMQBA==',
  albums: 'EgWKAQIYAWoKEAkQChAFEAMQBA==',
  artists: 'EgWKAQIgAWoKEAkQChAFEAMQBA==',
  playlists: 'EgeKAQQoAEABagoQCRAKEAUQAxAE',
};
