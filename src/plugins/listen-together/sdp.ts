/**
 * Music, not a call: Opus in stereo at a high bitrate (WebRTC's default is
 * mono, tuned for voice).
 */
export const tuneOpus = (sdp: string) => {
  const type = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)?.[1];
  if (!type) return sdp;
  return sdp.replace(
    new RegExp(`a=fmtp:${type} ([^\\r\\n]*)`),
    (_, params: string) => {
      const kept = params
        .split(';')
        .map((param) => param.trim())
        .filter(
          (param) =>
            param && !/^(stereo|sprop-stereo|maxaveragebitrate)=/.test(param),
        );
      return `a=fmtp:${type} ${[
        ...kept,
        'stereo=1',
        'sprop-stereo=1',
        'maxaveragebitrate=256000',
      ].join(';')}`;
    },
  );
};

/**
 * Chromium hides its own address behind a random `….local` name, which
 * some devices (Android, Windows) can't look up: use the real one.
 */
export const localAddresses = (sdp: string, address: string) =>
  address
    ? sdp.replace(/ [\da-f-]+\.local /gi, ` ${address} `)
    : sdp;
