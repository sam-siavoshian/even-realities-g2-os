import { hypnogram, nextBucketStart } from "./health-derive";
import {
  DEFAULT_HEALTH_UNITS,
  healthDayStarts,
  hourlyCounts,
  type HealthSnapshot,
  type RangePoint,
  type SleepNight,
  type SleepSegment,
  type SleepStage,
} from "./health-snapshot";
import { rollupOf, startOfLocalHour, type HealthSample, type SampleMetric, type SleepSession } from "./health-types";
import type { SleepStageName } from "./sleep-stages";

const SECOND_MS = 1_000;
const STAGE_OF: Readonly<Record<SleepStageName, SleepStage>> = { wake: "awake", rem: "rem", light: "core", deep: "deep" };

/** The ring's stored samples as the Health app shows them. It has no activity goals, distances or workouts. */
export function ringHealthSnapshot(samples: readonly HealthSample[], sessions: readonly SleepSession[], sample: boolean, nowMs: number): HealthSnapshot {
  const dayStarts = healthDayStarts(nowMs);
  const today = dayStarts[dayStarts.length - 1]!;
  const none = dayStarts.map(() => null);
  const inDay = (metric: SampleMetric, start: number) => {
    const end = nextBucketStart(start, "day");
    return samples.filter((entry) => entry.metric === metric && entry.startMs >= start && entry.startMs < end);
  };
  const ranges = (metric: SampleMetric) => dayStarts.map((start) => rollupOf(inDay(metric, start)));
  const latest = (metric: SampleMetric) => {
    const last = samples.filter((entry) => entry.metric === metric && entry.startMs <= nowMs)
      .reduce<HealthSample | null>((newest, entry) => !newest || entry.startMs > newest.startMs ? entry : newest, null);
    return last ? { value: last.avg, atMs: Math.min(nowMs, last.startMs + last.spanMs) } : null;
  };
  const hours = new Map<number, number>();
  for (const entry of inDay("steps", today)) {
    const hour = startOfLocalHour(entry.startMs);
    hours.set(hour, (hours.get(hour) ?? 0) + entry.total);
  }
  const steps = ranges("steps").map((day) => day?.sum ?? null);
  return {
    readAtMs: nowMs,
    sample,
    units: DEFAULT_HEALTH_UNITS,
    dayStarts,
    rings: none,
    heart: {
      latest: latest("heartRate"),
      today: inDay("heartRate", today).sort((a, b) => a.startMs - b.startMs)
        .map(({ startMs, spanMs, min, max, avg }): RangePoint => ({ startMs, endMs: startMs + spanMs, min, max, avg })),
      days: ranges("heartRate"),
    },
    steps: { hours: steps[steps.length - 1] === null ? [] : hourlyCounts(hours, today, nowMs), days: steps, distanceM: none, flights: none },
    sleep: dayStarts.map((start) => ringNight(sessions.filter((session) => session.dayStartMs === start))),
    vitals: ([["hrv", "hrv"], ["oxygen", "spo2"]] as const).map(([kind, metric]) =>
      ({ kind, latest: latest(metric), days: ranges(metric).map((day) => day?.avg ?? null) })),
    workouts: [],
  };
}

function ringNight(sessions: readonly SleepSession[]): SleepNight | null {
  if (sessions.length === 0) return null;
  const inOrder = [...sessions].sort((a, b) => a.startMs - b.startMs);
  return {
    startMs: inOrder[0]!.startMs,
    endMs: inOrder[inOrder.length - 1]!.endMs,
    asleepMs: inOrder.reduce((sum, session) => sum + session.totalSec, 0) * SECOND_MS,
    inBedOnly: false,
    segments: inOrder.flatMap((session) => {
      let at = session.startMs;
      return hypnogram(session).flatMap(({ stage, seconds }): SleepSegment[] => {
        const startMs = at;
        at += seconds * SECOND_MS;
        return stage ? [{ startMs, endMs: at, stage: STAGE_OF[stage] }] : [];
      });
    }),
  };
}
