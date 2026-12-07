/**
 * A value you can also type: shows the value (formatted); click it, type
 * a new one, then Enter (or click away) to set it, Escape to keep the old.
 */
export interface ValueFieldOptions {
  value: number;
  label: string;
  className: string;
  /** The value as shown. */
  show: (value: number) => string;
  /** What was typed, as a value (`undefined`: not one). */
  parse: (text: string) => number | undefined;
  onCommit: (value: number) => void;
}

/** A typed number: "+3.5 dB", "-2", "1,5 s"… */
export const parseNumber = (text: string) => {
  const match = /[-+]?\d*[.,]?\d+/.exec(text);
  if (!match) return undefined;
  const value = Number(match[0].replace(',', '.'));
  return Number.isFinite(value) ? value : undefined;
};

export class ValueField {
  readonly input: HTMLInputElement;
  private value: number;
  /** Typed into since it was last shown. */
  private dirty = false;

  constructor(private readonly options: ValueFieldOptions) {
    this.value = options.value;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = options.className;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', options.label);
    input.addEventListener('focus', () => input.select());
    input.addEventListener('input', () => {
      this.dirty = true;
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        input.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.dirty = false;
        this.show();
        input.blur();
      }
    });
    input.addEventListener('blur', () => this.commit());
    this.input = input;
    this.show();
  }

  /** Show this value (unless it's being typed into). */
  set(value: number) {
    this.value = value;
    if (!this.focused) this.show();
  }

  private get focused() {
    const root = this.input.getRootNode() as Document | ShadowRoot;
    return root.activeElement === this.input;
  }

  private commit() {
    if (this.dirty) {
      this.dirty = false;
      const value = this.options.parse(this.input.value);
      if (value !== undefined && value !== this.value) {
        this.value = value;
        this.options.onCommit(value);
      }
    }
    this.show();
  }

  private show() {
    this.input.value = this.options.show(this.value);
  }
}
