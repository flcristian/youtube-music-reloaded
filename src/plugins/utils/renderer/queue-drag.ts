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

const QUEUE_ROWS = new Set([
  'YTMUSIC-PLAYER-QUEUE-ITEM',
  'YTMUSIC-PLAYLIST-PANEL-VIDEO-WRAPPER-RENDERER',
]);
const PRESSES = ['pointerdown', 'mousedown', 'touchstart'];

/**
 * A press on a queue row's ⋮ menu button doesn't start dragging the row:
 * the press never reaches YouTube Music's drag (the click still opens the
 * menu). Returns a function that undoes it.
 */
export const keepQueueMenusFromDragging = () => {
  const onPress = (event: Event) => {
    const path = event.composedPath();
    const menu = path.findIndex(
      (node) =>
        node instanceof HTMLElement && node.tagName === 'YTMUSIC-MENU-RENDERER',
    );
    if (menu === -1) return;
    const inRow = path
      .slice(menu)
      .some((node) => node instanceof HTMLElement && QUEUE_ROWS.has(node.tagName));
    if (inRow) event.stopPropagation();
  };
  for (const type of PRESSES) window.addEventListener(type, onPress, true);
  return () => {
    for (const type of PRESSES) window.removeEventListener(type, onPress, true);
  };
};
