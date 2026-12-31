import type { RoadMode } from "./route-types";

/** How near the next turn is, as far as the wearer cares. */
export type TurnStage = "far" | "soon" | "now";

/** Seconds at the current speed, kept between two distances in meters. */
type Lead = { sec: number; min: number; max: number };
/** The turn is told: time to find the street and change lanes. */
const SOON: Record<RoadMode, Lead> = {
  walk: { sec: 25, min: 25, max: 60 },
  bike: { sec: 22, min: 60, max: 250 },
  drive: { sec: 30, min: 150, max: 1_600 },
};
/** The turn is there. */
const NOW: Record<RoadMode, Lead> = {
  walk: { sec: 8, min: 10, max: 20 },
  bike: { sec: 6, min: 18, max: 60 },
  drive: { sec: 7, min: 30, max: 250 },
};
/** The turn after comes too soon to be told on its own. */
const FOLLOWING: Record<RoadMode, Lead> = {
  walk: { sec: 10, min: 12, max: 20 },
  bike: { sec: 8, min: 25, max: 70 },
  drive: { sec: 9, min: 60, max: 300 },
};
/** On a motorway an exit takes longer to get ready for: from the first speed on up to this much longer, at the second. */
const MOTORWAY_MPS = { from: 20, full: 28 };
const MOTORWAY_EXTRA_SEC = 20;
/** Not worth going dark for less than this before the turn is told. */
const CALM_SEC = 20;

const reach = ({ sec, min, max }: Lead, speedMps: number): number => Math.min(max, Math.max(min, speedMps * sec));

function soonMeters(mode: RoadMode, speedMps: number): number {
  const { sec, min, max } = SOON[mode];
  const share = Math.max(0, Math.min(1, (speedMps - MOTORWAY_MPS.from) / (MOTORWAY_MPS.full - MOTORWAY_MPS.from)));
  return reach({ sec: sec + (mode === "drive" ? share * MOTORWAY_EXTRA_SEC : 0), min, max }, speedMps);
}

export function turnStage(mode: RoadMode, metersToTurn: number, speedMps: number): TurnStage {
  if (metersToTurn <= reach(NOW[mode], speedMps)) return "now";
  return metersToTurn <= soonMeters(mode, speedMps) ? "soon" : "far";
}

/** Whether nothing has to be done for a good while. */
export function isCalm(mode: RoadMode, metersToTurn: number, speedMps: number): boolean {
  return metersToTurn > soonMeters(mode, speedMps) + speedMps * CALM_SEC;
}

/** Whether a turn follows the one before so closely that it needs saying with it. */
export function followsClosely(mode: RoadMode, metersBetween: number, speedMps: number): boolean {
  return metersBetween <= reach(FOLLOWING[mode], speedMps);
}
