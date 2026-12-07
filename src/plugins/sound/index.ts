import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { SoundChain } from './chain';
import { isToggleShortcut, SoundPanel } from './panel';
import {
  DEFAULT_SOUND,
  heardSound,
  loadSettings,
  SETTINGS_VERSION,
} from './settings';

import type { SoundSettings } from './settings';

type SoundConfig = { enabled: boolean; sound: SoundSettings };

/** How long after the last change it's saved, in ms. */
const SAVE_DELAY = 300;

export default createPlugin<
  unknown,
  unknown,
  {
    chain?: SoundChain;
    panel?: SoundPanel;
    onKeyDown?: (event: KeyboardEvent) => void;
    saveTimer?: ReturnType<typeof setTimeout>;
    teardown: () => void;
  },
  SoundConfig
>({
  name: () => t('plugins.sound.name'),
  description: () => t('plugins.sound.description'),
  restartNeeded: false,
  config: { enabled: true, sound: DEFAULT_SOUND },
  renderer: {
    async start({ getConfig, setConfig }) {
      const config = await getConfig();
      // Started again without a stop (the app does that the first time
      // its settings are saved): one shortcut, one panel, one chain.
      this.teardown();
      const settings = loadSettings(config.sound);
      const chain = new SoundChain();
      this.chain = chain;
      chain.set(heardSound(settings));
      chain.start();
      this.panel = new SoundPanel(settings, (changed, fade) => {
        chain.set(heardSound(changed), fade);
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => {
          const sound = { ...changed, version: SETTINGS_VERSION };
          Promise.resolve(setConfig({ sound })).catch(console.warn);
        }, SAVE_DELAY);
      });
      this.onKeyDown = (event) => {
        if (!isToggleShortcut(event)) return;
        event.preventDefault();
        event.stopPropagation();
        this.panel?.toggle();
      };
      window.addEventListener('keydown', this.onKeyDown, true);
    },

    stop() {
      this.teardown();
    },

    teardown() {
      if (this.onKeyDown) {
        window.removeEventListener('keydown', this.onKeyDown, true);
        this.onKeyDown = undefined;
      }
      this.panel?.close();
      this.chain?.stop();
      this.panel = undefined;
      this.chain = undefined;
    },
  },
});
