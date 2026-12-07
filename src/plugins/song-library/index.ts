import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { Badges } from './badges';
import { SongLibrary } from './library';
import { AnalyzeMenu } from './menu';

import type { MusicPlayer } from '@/types/music-player';

export default createPlugin<
  unknown,
  unknown,
  {
    library?: SongLibrary;
    menu?: AnalyzeMenu;
    badges?: Badges;
    api?: MusicPlayer;
    onVideoData?: (name: 'dataloaded' | 'dataupdated') => void;
  },
  { enabled: boolean }
>({
  name: () => t('plugins.song-library.name'),
  description: () => t('plugins.song-library.description'),
  restartNeeded: false,
  config: { enabled: true },
  renderer: {
    start() {
      const library = new SongLibrary();
      this.library = library;
      library.load().catch(console.warn);
      this.badges = new Badges(library);
      this.badges.start();
    },

    onPlayerApiReady(api) {
      this.api = api;
      const library = this.library;
      if (!library) return;
      // Menus: their container is there by now.
      this.menu = new AnalyzeMenu(library);
      this.menu.install();
      // The playing song is analysed too, before any waiting ones.
      const analysePlaying = () => {
        const data = api.getVideoData();
        if (!data?.video_id) return;
        library.playing = data.video_id;
        library.add(
          [{ videoId: data.video_id, title: data.title, artist: data.author }],
          true,
        );
      };
      this.onVideoData = (name) => {
        if (name === 'dataloaded') analysePlaying();
      };
      api.addEventListener('videodatachange', this.onVideoData);
      analysePlaying();
    },

    stop() {
      if (this.onVideoData) {
        this.api?.removeEventListener('videodatachange', this.onVideoData);
      }
      this.menu?.uninstall();
      this.badges?.stop();
    },
  },
});
