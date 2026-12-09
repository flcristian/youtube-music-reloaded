/**
 * The Auto DJ panel's controls (turning it on, its playlist picker…), for
 * other plugins in the renderer: what its view can do, without the view.
 */
import type { AutoDjSource } from '@/plugins/sound/auto-dj-source';

let source: AutoDjSource | undefined;

export const registerAutoDjControl = (value: AutoDjSource | undefined) => {
  source = value;
};

export const getAutoDjControl = () => source;
