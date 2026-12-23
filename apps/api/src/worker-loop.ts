export interface WorkerLoopOptions {
  intervalMs: number;
  run: () => Promise<unknown>;
  onError?: ((error: unknown) => void) | undefined;
}

/**
 * Powtarza `run` co `intervalMs`, pierwszy raz od razu. Przebiegi nie nakładają się, błąd nie zatrzymuje pętli,
 * a zwracana funkcja zatrzymuje ją i czeka na bieżący przebieg.
 */
export function startWorkerLoop({ intervalMs, run, onError }: WorkerLoopOptions): () => Promise<void> {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      inFlight = tick().finally(() => {
        inFlight = null;
      });
    }, delayMs);
    timer.unref?.();
  };

  const tick = async () => {
    try {
      await run();
    } catch (error) {
      onError?.(error);
    }
    schedule(intervalMs);
  };

  schedule(0);

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (inFlight) await inFlight;
  };
}
