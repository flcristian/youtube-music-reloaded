/**
 * A DJ mixer knob: turned by dragging up / down, by the keyboard (the
 * panel's two hands), or by typing its value. Bipolar: its arc grows from
 * the middle (12 o'clock).
 */
import { ValueField } from './field';

/** The knob turns this far each way from 12 o'clock, in degrees. */
const SWEEP = 135;
/** Dragging this many pixels turns it end to end. */
const DRAG_PIXELS = 240;

const SVG = 'http://www.w3.org/2000/svg';

const point = (degrees: number, radius: number) => {
  const radians = ((degrees - 90) * Math.PI) / 180;
  return `${50 + radius * Math.cos(radians)} ${50 + radius * Math.sin(radians)}`;
};

const arc = (from: number, to: number, radius: number) => {
  const [start, end] = from <= to ? [from, to] : [to, from];
  const large = end - start > 180 ? 1 : 0;
  return `M ${point(start, radius)} A ${radius} ${radius} 0 ${large} 1 ${point(end, radius)}`;
};

const svg = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string>,
) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, value);
  }
  return node;
};

export interface KnobOptions {
  label: string;
  /** -max to max. */
  max: number;
  value: number;
  /** One keyboard tap (and the value's precision). */
  step: number;
  /** Snaps to 0 this close to it (a centre detent). */
  detent: number;
  format: (value: number) => string;
  /** A typed value (`undefined`: not one). */
  parse: (text: string) => number | undefined;
  onChange: (value: number) => void;
}

export class Knob {
  readonly element: HTMLElement;
  private raw: number;
  private readonly valueArc: SVGPathElement;
  private readonly pointer: SVGLineElement;
  private readonly readout: ValueField;

  constructor(private readonly options: KnobOptions) {
    this.raw = options.value;
    const element = document.createElement('div');
    element.className = 'knob';
    const dial = svg('svg', { viewBox: '0 0 100 100', class: 'dial' });
    dial.append(
      svg('path', { d: arc(-SWEEP, SWEEP, 42), class: 'track' }),
    );
    this.valueArc = svg('path', { d: '', class: 'level' });
    dial.append(
      this.valueArc,
      svg('circle', { cx: '50', cy: '50', r: '32', class: 'cap' }),
    );
    this.pointer = svg('line', {
      x1: '50',
      y1: '50',
      x2: '50',
      y2: '24',
      class: 'pointer',
    });
    dial.append(this.pointer);
    const label = document.createElement('span');
    label.className = 'knob-label';
    label.textContent = options.label;
    this.readout = new ValueField({
      value: options.value,
      label: options.label,
      className: 'knob-value',
      show: options.format,
      parse: options.parse,
      onCommit: (typed) => {
        const before = this.value;
        this.raw = Math.min(options.max, Math.max(-options.max, typed));
        this.draw();
        if (this.value !== before) options.onChange(this.value);
      },
    });
    const hands = document.createElement('div');
    hands.className = 'hands';
    hands.innerHTML =
      '<span class="hand left">W/S</span><span class="hand right">↑/↓</span>';
    element.append(label, dial, this.readout.input, hands);
    this.element = element;
    this.drag(dial);
    this.draw();
  }

  get value() {
    return this.round(this.raw);
  }

  /** Turn it by `delta` (in its own units). */
  turn(delta: number) {
    const { max } = this.options;
    const before = this.value;
    this.raw = Math.min(max, Math.max(-max, this.raw + delta));
    this.draw();
    if (this.value !== before) this.options.onChange(this.value);
  }

  /** One keyboard tap. */
  tap(direction: 1 | -1) {
    this.turn(direction * this.options.step);
    // Taps land on whole steps.
    this.raw = this.value;
  }

  get range() {
    return 2 * this.options.max;
  }

  /** Which hands have it (each hand's colour). */
  setHands(left: boolean, right: boolean) {
    this.element.classList.toggle('left', left);
    this.element.classList.toggle('right', right);
  }

  private round(value: number) {
    const { step, detent } = this.options;
    if (Math.abs(value) < detent) return 0;
    // To a tenth of a step (smooth, but tidy numbers).
    const precision = step / 10;
    return Number((Math.round(value / precision) * precision).toFixed(3));
  }

  private draw() {
    const value = this.value;
    const angle = (value / this.options.max) * SWEEP;
    this.valueArc.setAttribute('d', value === 0 ? '' : arc(0, angle, 42));
    this.pointer.setAttribute('transform', `rotate(${angle} 50 50)`);
    this.readout.set(value);
  }

  private drag(dial: SVGSVGElement) {
    dial.addEventListener('pointerdown', (event) => {
      dial.setPointerCapture(event.pointerId);
      let lastY = event.clientY;
      const move = (moved: PointerEvent) => {
        this.turn(((lastY - moved.clientY) / DRAG_PIXELS) * this.range);
        lastY = moved.clientY;
      };
      const up = () => {
        dial.removeEventListener('pointermove', move);
        dial.removeEventListener('pointerup', up);
        dial.removeEventListener('pointercancel', up);
      };
      dial.addEventListener('pointermove', move);
      dial.addEventListener('pointerup', up);
      dial.addEventListener('pointercancel', up);
    });
  }
}
