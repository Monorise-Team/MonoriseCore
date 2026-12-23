export interface WorkerLoopOptions {
  intervalMs: number;
  run: () => Promise<unknown>;
  onError?: ((error: unknown) => void) | undefined;
}

export interface WorkerLoop {
  /** Uruchamia przebieg od razu, a w trakcie przebiegu zaraz po nim. */
  wake: () => void;
  /** Zatrzymuje pętlę i czeka na bieżący przebieg. */
  stop: () => Promise<void>;
}

/** Powtarza `run` co `intervalMs`, pierwszy raz od razu. Przebiegi nie nakładają się, a błąd nie zatrzymuje pętli. */
export function createWorkerLoop({ intervalMs, run, onError }: WorkerLoopOptions): WorkerLoop {
  let stopped = false;
  let woken = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      inFlight = tick().finally(() => {
        inFlight = null;
        schedule(woken ? 0 : intervalMs);
      });
    }, delayMs);
    timer.unref?.();
  };

  const tick = async () => {
    woken = false;
    try {
      await run();
    } catch (error) {
      onError?.(error);
    }
  };

  schedule(0);

  return {
    wake: () => {
      if (inFlight) woken = true;
      else schedule(0);
    },
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      if (inFlight) await inFlight;
    },
  };
}

/** Pętla bez budzenia: zwraca samą funkcję, która ją zatrzymuje. */
export function startWorkerLoop(options: WorkerLoopOptions): () => Promise<void> {
  return createWorkerLoop(options).stop;
}
