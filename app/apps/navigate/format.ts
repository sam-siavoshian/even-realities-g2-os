import { distanceUnitSetting } from "../../ui/dashboard-settings";
import { formatClockTime } from "../../ui/clock-format";

const FEET_PER_METER = 3.28084;
const FEET_PER_MILE = 5280;
/** Up to here feet and meters; further on miles and kilometers. */
const MAX_FEET = 1000;
const MAX_METERS = 950;
/** From here on, whole miles and kilometers are exact enough. */
const WHOLE_UNITS_FROM = 10;
/** The closer, the finer the steps it counts down in. */
const STEPS = [{ until: 50, step: 5 }, { until: 300, step: 10 }] as const;
const COARSE_STEP = 50;
const MINUTES_PER_HOUR = 60;

const roundTo = (value: number, step: number): number => Math.max(0, Math.round(value / step) * step);

/** Split so the number can be drawn large and its unit small. */
export function distanceParts(meters: number): { value: string; unit: string } {
  const isMetric = distanceUnitSetting.get() === "kilometers";
  const small = isMetric ? meters : meters * FEET_PER_METER;
  if (small < (isMetric ? MAX_METERS : MAX_FEET)) {
    const step = STEPS.find(({ until }) => small < until)?.step ?? COARSE_STEP;
    return { value: String(roundTo(small, step)), unit: isMetric ? "m" : "ft" };
  }
  const large = isMetric ? meters / 1000 : small / FEET_PER_MILE;
  return { value: large >= WHOLE_UNITS_FROM ? String(Math.round(large)) : large.toFixed(1), unit: isMetric ? "km" : "mi" };
}

export function formatDistance(meters: number): string {
  const { value, unit } = distanceParts(meters);
  return `${value} ${unit}`;
}

/** "8 min", "1 h 20" */
export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < MINUTES_PER_HOUR) return `${minutes} min`;
  const rest = minutes % MINUTES_PER_HOUR;
  return `${Math.floor(minutes / MINUTES_PER_HOUR)} h${rest ? ` ${rest}` : ""}`;
}

/** Whole minutes from now until a time, never negative; the minute under way doesn't count. */
export function minutesUntil(atMs: number, nowMs: number): number {
  return Math.max(0, Math.floor((atMs - nowMs) / 60_000));
}

export function formatTime(atMs: number): string {
  return formatClockTime(new Date(atMs));
}
