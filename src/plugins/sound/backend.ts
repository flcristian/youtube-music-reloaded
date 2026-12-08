/**
 * The Auto DJ view's own window: a window of the app's own, separate from
 * YouTube Music's. It runs the app's renderer code, showing only the view;
 * the app's window streams it what to show, and gets back what's clicked
 * (relayed here).
 */
import path from 'node:path';

import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron';
import is from 'electron-is';

import { createBackend } from '@/utils';

import { AUTO_DJ_CHANNELS, AUTO_DJ_WINDOW_HASH } from './auto-dj-channels';

let view: BrowserWindow | undefined;
let relays: [string, (event: IpcMainEvent, ...args: unknown[]) => void][] = [];

const openView = (main: BrowserWindow) => {
  if (view && !view.isDestroyed()) {
    if (view.isMinimized()) view.restore();
    view.focus();
    return;
  }
  const opened = new BrowserWindow({
    width: 760,
    height: 800,
    minWidth: 340,
    minHeight: 260,
    title: 'Auto DJ',
    backgroundColor: '#212121',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      // The app's preload: it brings in the app's renderer code.
      preload: path.join(__dirname, '..', 'preload', 'preload.cjs'),
      sandbox: false,
      session: main.webContents.session,
    },
  });
  view = opened;
  opened.once('ready-to-show', () => opened.show());
  opened.on('closed', () => {
    if (view === opened) view = undefined;
    if (!main.isDestroyed()) main.webContents.send(AUTO_DJ_CHANNELS.closed);
  });
  const devServer = process.env.ELECTRON_RENDERER_URL;
  const address =
    is.dev() && devServer
      ? `${devServer}/index.html${AUTO_DJ_WINDOW_HASH}`
      : `data:text/html;charset=utf-8,<!doctype html><title>Auto DJ</title>${AUTO_DJ_WINDOW_HASH}`;
  opened.loadURL(address).catch(console.warn);
};

export const backend = createBackend<unknown>({
  start({ window }) {
    const toView = (channel: string) => (_: IpcMainEvent, ...args: unknown[]) =>
      view?.webContents.send(channel, ...args);
    const toMain = (channel: string) => (_: IpcMainEvent, ...args: unknown[]) =>
      window.webContents.send(channel, ...args);
    relays = [
      [AUTO_DJ_CHANNELS.open, () => openView(window)],
      [AUTO_DJ_CHANNELS.ready, toMain(AUTO_DJ_CHANNELS.ready)],
      [AUTO_DJ_CHANNELS.action, toMain(AUTO_DJ_CHANNELS.action)],
      [AUTO_DJ_CHANNELS.snapshot, toView(AUTO_DJ_CHANNELS.snapshot)],
      [AUTO_DJ_CHANNELS.log, toView(AUTO_DJ_CHANNELS.log)],
    ];
    for (const [channel, relay] of relays) ipcMain.on(channel, relay);
  },
  stop() {
    for (const [channel, relay] of relays) ipcMain.removeListener(channel, relay);
    relays = [];
    view?.destroy();
    view = undefined;
  },
});
