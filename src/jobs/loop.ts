import type { JobLogger } from './context.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `tick` repeatedly until stopped. `tick` returns how many items it handled:
 * keep going quickly while there is work, and poll gently when idle.
 */
export function startLoop(
  name: string,
  tick: () => Promise<number>,
  log: JobLogger,
  opts: { idleMs?: number; busyMs?: number } = {},
) {
  const idleMs = opts.idleMs ?? 1000;
  const busyMs = opts.busyMs ?? 50;
  let running = true;

  const finished = (async () => {
    while (running) {
      try {
        const handled = await tick();
        if (running) await sleep(handled > 0 ? busyMs : idleMs);
      } catch (err) {
        log.error({ err, loop: name }, 'Loop iteration failed');
        if (running) await sleep(5000);
      }
    }
  })();

  return async () => {
    running = false;
    await finished;
  };
}
