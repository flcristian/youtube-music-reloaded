/**
 * Audio worklet for Auto DJ's beat roll. It passes the music through while
 * remembering the last few seconds, and plays scheduled stretches (audio
 * clock seconds) from that memory instead: each repeats the slice that
 * started with it (`length` long) until it ends, so the song keeps its time
 * underneath and comes back on the beat. Going in and out of a stretch is
 * crossfaded (no clicks).
 */
export const ROLL_PROCESSOR = 'auto-dj-roll';

export interface RollSegment {
  kind: 'roll';
  /** Audio clock seconds. */
  start: number;
  end: number;
  /** Roll: the repeated slice (s). */
  length?: number;
}

const source = `
const SEAM = 64; // samples faded at each repeat (~1.5 ms)
const FADE = 256; // samples to cross into / out of a stretch (~5 ms)
class AutoDjRoll extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.floor(sampleRate * 8);
    this.ring = [new Float32Array(this.size), new Float32Array(this.size)];
    this.segments = [];
    this.active = null;
    this.wet = 0;
    this.port.onmessage = ({ data }) => {
      if (data.clear) this.segments = [];
      if (data.segments) {
        for (const s of data.segments) {
          this.segments.push({
            kind: s.kind,
            start: Math.round(s.start * sampleRate),
            end: Math.round(s.end * sampleRate),
            length: Math.max(SEAM * 4, Math.round((s.length || 0) * sampleRate)),
          });
        }
        this.segments.sort((a, b) => a.start - b.start);
      }
    };
  }
  /** What the stretch plays at frame f (one channel). */
  sample(s, c, f) {
    const into = f - s.start;
    const k = into % s.length;
    const edge = Math.min(k, s.length - 1 - k);
    const seam = into >= s.length && edge < SEAM ? edge / SEAM : 1;
    return this.ring[c][(s.start + k) % this.size] * seam;
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    const frames = output[0].length;
    for (let i = 0; i < frames; i++) {
      const f = currentFrame + i;
      const at = ((f % this.size) + this.size) % this.size;
      for (let c = 0; c < 2; c++) {
        const channel = input[c] || input[0];
        this.ring[c][at] = channel ? channel[i] : 0;
      }
      while (this.segments.length && this.segments[0].end <= f) {
        this.segments.shift();
      }
      const now = this.segments.length && this.segments[0].start <= f ? this.segments[0] : null;
      if (now) this.active = now;
      const target = now ? 1 : 0;
      if (this.wet !== target) {
        this.wet = target > this.wet ? Math.min(1, this.wet + 1 / FADE) : Math.max(0, this.wet - 1 / FADE);
      }
      const s = this.active;
      for (let c = 0; c < output.length; c++) {
        const live = this.ring[Math.min(c, 1)][at];
        output[c][i] = this.wet > 0 && s ? live * (1 - this.wet) + this.sample(s, Math.min(c, 1), f) * this.wet : live;
      }
      if (this.wet === 0) this.active = null;
    }
    return true;
  }
}
registerProcessor('${ROLL_PROCESSOR}', AutoDjRoll);
`;

/** Loads the worklet into `context`. */
export const loadRollWorklet = (context: BaseAudioContext) => {
  const url = URL.createObjectURL(
    new Blob([source], { type: 'text/javascript' }),
  );
  return context.audioWorklet
    .addModule(url)
    .finally(() => URL.revokeObjectURL(url));
};
