/**
 * YouTube Music's queue drag: from the press on a row it puts a copy of the
 * row in <body> (hidden until the drag really starts) and removes it when
 * the drag ends.
 */
export const DRAG_COPY =
  'body > ytmusic-player-queue-item, body > ytmusic-playlist-panel-video-wrapper-renderer';

/** 'pressed': a queue row is held; 'dragging': it's being moved. */
export const queueDrag = (): 'pressed' | 'dragging' | undefined => {
  const copy = document.querySelector<HTMLElement>(DRAG_COPY);
  if (!copy) return undefined;
  return copy.style.visibility === 'hidden' ? 'pressed' : 'dragging';
};
