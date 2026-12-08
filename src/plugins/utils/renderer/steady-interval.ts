/**
 * An interval that keeps its pace while the window is hidden (covered by
 * another window, minimized): the page's own timers are slowed down then,
 * a worker's are not. Returns how to stop it.
 */
export const steadyInterval = (callback: () => void, every: number) => {
  let worker: Worker | undefined;
  let address: string | undefined;
  try {
    address = URL.createObjectURL(
      new Blob([`setInterval(() => postMessage(0), ${every});`], {
        type: 'text/javascript',
      }),
    );
    worker = new Worker(address);
  } catch {
    if (address) URL.revokeObjectURL(address);
    const timer = setInterval(callback, every);
    return () => clearInterval(timer);
  }
  worker.onmessage = () => callback();
  return () => {
    worker.terminate();
    URL.revokeObjectURL(address);
  };
};
