import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { AutoDjSound } from './auto-dj';
import { AutoDjPanel, isAutoDjShortcut } from './auto-dj-panel';
import { SoundChain } from './chain';
import { isToggleShortcut, SoundPanel } from './panel';
import {
  DEFAULT_SOUND,
  heardSound,
  loadSettings,
  SETTINGS_VERSION,
} from './settings';

import type { Sound, SoundSettings } from './settings';
import type { MusicPlayer } from '@/types/music-player';

type SoundConfig = { enabled: boolean; sound: SoundSettings };

/**
 * What a sound adds to the lows (dB): the low knob, and the graphic EQ's
 * bands under 150 Hz on average.
 */
const userLows = (sound: Sound | undefined) => {
  if (!sound) return 0;
  const lows = sound.bands.slice(0, 3);
  return sound.bass + (lows.reduce((sum, gain) => sum + gain, 0) / lows.length);
};

/** How long after the last change it's saved, in ms. */
const SAVE_DELAY = 300;

export default createPlugin<
  unknown,
  unknown,
  {
    chain?: SoundChain;
    autoDj?: AutoDjSound;
    autoDjPanel?: AutoDjPanel;
    api?: MusicPlayer;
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
      const autoDj = new AutoDjSound();
      this.autoDj = autoDj;
      autoDj.start();
      if (this.api) autoDj.setApi(this.api);
      autoDj.configure(settings);
      autoDj.set(settings.autoDj);
      autoDj.setUserLows(userLows(heardSound(settings)));
      this.panel = new SoundPanel(settings, (changed, fade) => {
        chain.set(heardSound(changed), fade);
        autoDj.configure(changed);
        autoDj.set(changed.autoDj);
        autoDj.setUserLows(userLows(heardSound(changed)));
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => {
          const sound = { ...changed, version: SETTINGS_VERSION };
          Promise.resolve(setConfig({ sound })).catch(console.warn);
        }, SAVE_DELAY);
      });
      const panel = this.panel;
      this.autoDjPanel = new AutoDjPanel(
        autoDj,
        () => panel.current,
        (patch) => panel.patch(patch),
      );
      this.onKeyDown = (event) => {
        const sound = isToggleShortcut(event);
        if (!sound && !isAutoDjShortcut(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (sound) this.panel?.toggle();
        else this.autoDjPanel?.toggle();
      };
      window.addEventListener('keydown', this.onKeyDown, true);
    },

    onPlayerApiReady(api) {
      this.api = api;
      this.autoDj?.setApi(api);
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
      this.autoDjPanel?.close();
      this.autoDjPanel = undefined;
      this.chain?.stop();
      this.autoDj?.stop();
      this.autoDj = undefined;
      this.panel = undefined;
      this.chain = undefined;
    },
  },
});
