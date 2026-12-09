/**
 * Dragging something by a handle, ended for sure: on release, on cancel,
 * when the pointer capture is lost (released outside the window, another
 * app focused) or when a move comes with no button held. Only one drag at a
 * time; presses on controls (buttons, inputs, labels, links, selects) are
 * left to them.
 */
export interface DragHandlers {
  /** The press, at (x, y). Return false to not drag. */
  start: (event: PointerEvent) => boolean | void;
  move: (event: PointerEvent) => void;
  end?: () => void;
}

const CONTROLS = 'button, input, label, select, textarea, a, [role="button"]';

export const draggable = (handle: HTMLElement, handlers: DragHandlers) => {
  let active: number | undefined;
  const finish = () => {
    if (active === undefined) return;
    const pointer = active;
    active = undefined;
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
    handle.classList.remove('dragging');
    handlers.end?.();
  };
  const onDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const target = event.composedPath()[0];
    if (target instanceof Element && target.closest(CONTROLS)) return;
    finish();
    if (handlers.start(event) === false) return;
    active = event.pointerId;
    // No text selection or native drag (either would cancel this one).
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== active) return;
    if (event.buttons === 0) {
      finish();
      return;
    }
    handlers.move(event);
  };
  const onEnd = (event: PointerEvent) => {
    if (event.pointerId === active) finish();
  };
  handle.addEventListener('pointerdown', onDown);
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onEnd);
  handle.addEventListener('pointercancel', onEnd);
  handle.addEventListener('lostpointercapture', onEnd);
  window.addEventListener('blur', finish);
  return () => {
    finish();
    handle.removeEventListener('pointerdown', onDown);
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onEnd);
    handle.removeEventListener('pointercancel', onEnd);
    handle.removeEventListener('lostpointercapture', onEnd);
    window.removeEventListener('blur', finish);
  };
};
