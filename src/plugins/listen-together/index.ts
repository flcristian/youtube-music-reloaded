import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { backend } from './backend';
import { defaultConfig, type ListenTogetherConfig } from './config';
import { onMenu } from './menu';
import { renderer } from './renderer';

export default createPlugin<unknown, unknown, unknown, ListenTogetherConfig>({
  name: () => t('plugins.listen-together.name'),
  description: () => t('plugins.listen-together.description'),
  restartNeeded: true,
  config: defaultConfig,
  menu: onMenu,
  backend,
  renderer,
});
