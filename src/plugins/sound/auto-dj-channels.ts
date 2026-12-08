/**
 * The Auto DJ view's own window: messages between it, the app (main
 * process, which relays them) and the app's window.
 */
export const AUTO_DJ_CHANNELS = {
  /** App's window → app: open the view's window (or bring it to front). */
  open: 'sound:auto-dj-window-open',
  /** View's window → app's window (relayed): ready, send it everything. */
  ready: 'sound:auto-dj-window-ready',
  /** App → app's window: the view's window closed. */
  closed: 'sound:auto-dj-window-closed',
  /** App's window → view's window (relayed): what to show now. */
  snapshot: 'sound:auto-dj-window-snapshot',
  /** App's window → view's window (relayed): log entries. */
  log: 'sound:auto-dj-window-log',
  /** View's window → app's window (relayed): something clicked. */
  action: 'sound:auto-dj-window-action',
} as const;

/** The view's window's address ends like so. */
export const AUTO_DJ_WINDOW_HASH = '#auto-dj-window';
