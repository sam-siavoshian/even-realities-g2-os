import { requestFreshPull, syncLiveRecords } from "../health/health-live";
import { isFixtureData, seedFixturesIfNeeded } from "../health/health-seed";
import { healthDayStarts, type HealthSnapshot } from "../health/health-snapshot";
import type { HealthPhase, HealthSource } from "../health/health-source";
import { healthStore } from "../health/health-store-files";
import { nextBucketStart } from "../health/health-derive";
import { ringHealthSnapshot } from "../health/ring-health";

/** Cheap enough to re-read on a timer; the store is a few hundred rows a day. */
const REFRESH_MS = 60_000;

/** The ring's readings, from the store the communicator fills. (health.ios.ts reads Apple Health.) */
class RingHealthSource implements HealthSource {
  private current: HealthSnapshot | null = null;
  private failed = false;

  phase(): HealthPhase {
    return this.current ? "ready" : this.failed ? "error" : "loading";
  }

  snapshot(): HealthSnapshot | null {
    return this.current;
  }

  locked(): boolean {
    return false;
  }

  requestAccess(): void {}

  watch(onChange: () => void): () => void {
    // Real records first: they wipe any sample data, which only fills an empty store.
    syncLiveRecords();
    // Asks the ring for something current; it lands in the store some 15 s on.
    requestFreshPull();
    seedFixturesIfNeeded();
    const refresh = () => {
      this.reload();
      onChange();
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }

  private reload(): void {
    try {
      syncLiveRecords();
      const store = healthStore();
      const nowMs = Date.now();
      const days = healthDayStarts(nowMs);
      const samples = store.samplesInRange(days[0]!, nextBucketStart(days[days.length - 1]!, "day"));
      this.current = ringHealthSnapshot(samples, store.sleepSessions(), isFixtureData(), nowMs);
    } catch (error) {
      console.warn("health reload failed", error);
      this.failed = true;
    }
  }
}

let source: HealthSource | null = null;

export function healthSource(): HealthSource {
  source ??= new RingHealthSource();
  return source;
}
