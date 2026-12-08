/**
 * The Auto DJ view's own window (opened by `backend.ts`): only the view,
 * filling the window, showing what the app's window streams over.
 */
import { t } from '@/i18n';

import { AUTO_DJ_CHANNELS } from './auto-dj-channels';
import { AutoDjPanel } from './auto-dj-panel';
import { type AutoDjSnapshot, RemoteSource } from './auto-dj-source';

import type { AutoDjEvent } from '@/plugins/utils/renderer/dj-registry';

export const startAutoDjWindow = () => {
  document.title = t('plugins.sound.auto-dj.title');
  document.documentElement.style.background = '#212121';
  let source: RemoteSource | undefined;
  // Log entries that came before the first snapshot (the past, first).
  const early: AutoDjEvent[] = [];
  window.ipcRenderer.on(AUTO_DJ_CHANNELS.log, (_, events) => {
    for (const event of events as AutoDjEvent[]) {
      if (source) source.receiveLog(event);
      else early.push(event);
    }
  });
  window.ipcRenderer.on(AUTO_DJ_CHANNELS.snapshot, (_, snapshot) => {
    if (source) {
      source.receive(snapshot as AutoDjSnapshot);
      return;
    }
    source = new RemoteSource(snapshot as AutoDjSnapshot);
    for (const event of early) source.receiveLog(event);
    new AutoDjPanel(source, { ownWindow: true }).open();
  });
  window.ipcRenderer.send(AUTO_DJ_CHANNELS.ready);
};
