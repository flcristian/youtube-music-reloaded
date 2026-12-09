import { DEFAULT_PORT } from './protocol';

export interface ListenTogetherConfig {
  enabled: boolean;
  port: number;
  /** In the link: only people given the link can listen and control. */
  token: string;
}

export const defaultConfig: ListenTogetherConfig = {
  enabled: false,
  port: DEFAULT_PORT,
  token: '',
};
