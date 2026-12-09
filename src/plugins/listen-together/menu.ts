import { clipboard } from 'electron';

import { t } from '@/i18n';

import { shareLink } from './network';

import type { ListenTogetherConfig } from './config';
import type { MenuContext } from '@/types/contexts';

export const onMenu = async ({
  getConfig,
}: MenuContext<ListenTogetherConfig>) => {
  const link = shareLink(await getConfig());
  return [
    {
      label: link
        ? t('plugins.listen-together.menu.copy-link', { link })
        : t('plugins.listen-together.menu.no-network'),
      enabled: !!link,
      click: () => {
        if (link) clipboard.writeText(link);
      },
    },
  ];
};
