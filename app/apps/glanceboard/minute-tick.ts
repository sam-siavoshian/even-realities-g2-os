const MINUTE_MS = 60_000;
/** Past the boundary by this much, so a timer that fires early never paints the old minute. */
const SETTLE_MS = 50;

/** Calls `tick` as each minute begins, until the returned stop. */
export function onEveryMinute(tick: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const arm = (): void => {
    timer = setTimeout(() => { arm(); tick(); }, MINUTE_MS - (Date.now() % MINUTE_MS) + SETTLE_MS);
  };
  arm();
  return () => clearTimeout(timer);
}
