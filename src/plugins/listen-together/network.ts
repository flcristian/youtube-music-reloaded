import { networkInterfaces } from 'node:os';

import type { ListenTogetherConfig } from './config';

/** Private (LAN) IPv4 ranges. */
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * This computer's address on the local network: a private IPv4 one,
 * Wi-Fi / Ethernet first (not VPNs, VMs or Docker bridges).
 */
export const lanAddress = () => {
  const found: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && PRIVATE.test(entry.address)) {
        found.push({ name, address: entry.address });
      }
    }
  }
  const preferred = found.find(({ name }) =>
    /^(en|eth|wlan|wl|Wi-?Fi|Ethernet)/i.test(name),
  );
  return (preferred ?? found[0])?.address;
};

/** The link friends open (none: not on a local network). */
export const shareLink = (config: ListenTogetherConfig) => {
  const address = lanAddress();
  return address && config.token
    ? `http://${address}:${config.port}/?k=${config.token}`
    : undefined;
};
