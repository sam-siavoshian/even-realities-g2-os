/**
 * Follows a route by GPS: where along it the wearer is, also between two
 * fixes, what comes next, and whether they left it. Pure geometry, no network;
 * asking for a new route is the app's job.
 */
import type { TrackedLocation } from "../../native/location-types";
import { cumulativeMeters, haversineMeters, pointAlong, snapToLine, turnDegrees, type Snap } from "./geo";
import type { Maneuver, Point, RoadMode, Route } from "./route-types";

type FollowProfile = {
  /** This far from the line, for this long, is off the route. */
  offRouteMeters: number;
  offRouteMs: number;
  /** Long enough when they are plainly going another way. */
  leavingMs: number;
  /** Over how long getting away from the road is judged: on foot GPS wobbles more in a second than one walks. */
  leavingWindowMs: number;
  /** This close to the end is there. */
  arriveMeters: number;
  /** Going back this far along the line is the wrong way, not GPS noise. */
  reverseMeters: number;
  /** Slower than this, GPS can't tell which way the wearer is heading. */
  headingMinMps: number;
  /** A speed to go by until GPS reports one. */
  usualMps: number;
  /** Nobody gets around faster than this: a fix that says so is wrong. */
  topMps: number;
  /** Without a fix the wearer is taken to go on as before for this long. */
  predictMs: number;
};
const PROFILES: Record<RoadMode, FollowProfile> = {
  walk: { offRouteMeters: 30, offRouteMs: 8_000, leavingMs: 5_000, leavingWindowMs: 6_000, arriveMeters: 18, reverseMeters: 35, headingMinMps: 0.8, usualMps: 1.3, topMps: 8, predictMs: 3_000 },
  bike: { offRouteMeters: 35, offRouteMs: 6_000, leavingMs: 2_000, leavingWindowMs: 2_000, arriveMeters: 25, reverseMeters: 50, headingMinMps: 2, usualMps: 4.5, topMps: 25, predictMs: 4_000 },
  drive: { offRouteMeters: 45, offRouteMs: 4_000, leavingMs: 2_000, leavingWindowMs: 1_000, arriveMeters: 40, reverseMeters: 70, headingMinMps: 3, usualMps: 13, topMps: 75, predictMs: 120_000 },
};

/** A fix vaguer than this says too little to move the guidance or to call anyone lost. */
const USABLE_ACCURACY_M = 80;
/** GPS reports the radius it is right about two times in three; twice that is nearly always. */
const ACCURACY_MARGIN = 1.5;
/** It takes at least this many fixes to be off the route, however long they are apart. */
const OFF_ROUTE_FIXES = 3;
/** Heading this far from the road's direction, a little away from it, is a wrong turn being taken. */
const WRONG_TURN_DEG = 60;
const WRONG_TURN_MIN_METERS = 15;
/** So is getting away from the road by this much of every meter covered: past a missed turn, say. */
const LEAVING_SHARE = 0.5;
/** By itself that takes a distance GPS is hardly ever wrong by: this many times its accuracy. */
const LEAVING_MARGIN = 2.6;
const COMING_BACK_M = 1;
/** A jump GPS makes beyond what its own accuracy explains; it is believed once this many fixes in a row agree. */
const JUMP_SLACK_M = 20;
const JUMP_FIXES = 3;
/** How far off, in m/s, the speed GPS gives is as a measure of the way made between two fixes. */
const SPEED_ERROR_MPS = 1;
/** GPS is never better than this, whatever it says. */
const BEST_ACCURACY_M = 3;
/** A fix this many times further along than speed and accuracy allow is taken as it is: the wearer rejoined elsewhere. */
const GATE = 3;
/** What moving against a road's direction costs in meters when choosing between two that lie side by side. */
const OPPOSITE_PENALTY_M = 40;
const HALF_TURN_DEG = 180;
/** The stretch around the last position where the next is looked for: this far back, and as far on as could be covered. */
const LOOK_BACK_M = 80;
const LOOK_AHEAD_M = 150;
const LOOK_AHEAD_SPEED_FACTOR = 2;
/** A turn counts as taken this far past it, and stays taken until this far before it (and GPS's own error more). */
const PASSED_METERS = 4;
const UNPASSED_METERS = 25;
/** Standing longer than any red light lasts, a car is parked; this close to the end, that is there. */
const PARKED_METERS = 90;
const PARKED_MPS = 0.6;
const PARKED_MS = 120_000;
/** Longer than a moment, only a car that was really moving is taken to go on (a tunnel); others may just have stopped. */
const MOMENT_MS = 3_000;
const COAST_MIN_MPS = 3;

export type RouteProgress = {
  /** On the route when on it, else where GPS says. */
  position: Point;
  alongMeters: number;
  /** Index into route.maneuvers of the next one. */
  nextIndex: number;
  metersToNext: number;
  remainingMeters: number;
  remainingSec: number;
  speedMps: number;
  offRoute: boolean;
  arrived: boolean;
};

export class RouteFollower {
  private readonly cumulative: number[];
  private readonly total: number;
  private readonly profile: FollowProfile;
  private along = 0;
  private furthest = 0;
  private nextIndex = 0;
  /** Since when the fixes say another way, and how many of them say so plainly. */
  private straying: { atMs: number; fixes: number; plain: number } | null = null;
  /** How far from the route the last fixes were, oldest first. */
  private crossTracks: { atMs: number; meters: number }[] = [];
  /** How uncertain `along` is, in square meters. */
  private variance = Infinity;
  private lastPosition: { point: Point; accuracy: number } | null = null;
  private jumps = 0;
  /** Whether the wearer has been on the route, and until then how near it they came. */
  private joined = false;
  private nearestMeters = Infinity;
  private stoppedSince: number | null = null;
  private speed: number;
  private lastFixMs: number | null = null;
  /** Real over planned time, from a fresh estimate on the way (traffic). */
  private pace = 1;
  private last: RouteProgress | null = null;

  constructor(readonly route: Route, readonly mode: RoadMode) {
    this.profile = PROFILES[mode];
    this.cumulative = cumulativeMeters(route.coordinates);
    this.total = this.cumulative[this.cumulative.length - 1]!;
    this.speed = this.profile.usualMps;
  }

  get lastFixAtMs(): number {
    return this.lastFixMs ?? -Infinity;
  }

  /** Whether the wearer has been on this route at all. */
  get isJoined(): boolean {
    return this.joined;
  }

  /** The maneuver after the next one, or null. */
  maneuver(index: number): Maneuver | null {
    return this.route.maneuvers[index] ?? null;
  }

  /** Where each turn is, for a map. */
  get turnPoints(): Point[] {
    return this.route.maneuvers.map((maneuver) => pointAlong(this.route.coordinates, this.cumulative, maneuver.atMeters));
  }

  /** The remaining trip takes this long by a fresh estimate. */
  setRemainingSeconds(seconds: number): void {
    const planned = this.plannedSeconds(this.along);
    if (seconds > 0 && planned > 0) this.pace = seconds / planned;
  }

  /** Take in a fix; null while GPS is too vague to say anything. */
  update(fix: TrackedLocation): RouteProgress | null {
    const accuracy = fix.accuracyMeters ?? 0;
    const position: Point = [fix.longitude, fix.latitude];
    if (accuracy > USABLE_ACCURACY_M || fix.timestampMs < this.lastFixAtMs) return this.last;
    const gapSec = this.lastFixMs !== null ? (fix.timestampMs - this.lastFixMs) / 1000 : 0;
    if (this.isJump(position, accuracy, gapSec)) return this.last;
    this.lastPosition = { point: position, accuracy };
    this.lastFixMs = fix.timestampMs;
    const speedBefore = this.speed;
    if (fix.speedMps !== null) this.speed = fix.speedMps;
    const heading = fix.bearingDeg !== null && this.speed >= this.profile.headingMinMps ? fix.bearingDeg : null;

    const snap = this.locate(position, heading, gapSec);
    const isAway = snap.crossTrackMeters > Math.max(WRONG_TURN_MIN_METERS, accuracy);
    const drift = this.drift(snap.crossTrackMeters, fix.timestampMs);
    const isWrongTurn = isAway && drift > -LEAVING_SHARE && heading !== null && Math.abs(turnDegrees(snap.bearingDeg, heading)) > WRONG_TURN_DEG;
    const isLeaving = drift > LEAVING_SHARE && snap.crossTrackMeters > Math.max(WRONG_TURN_MIN_METERS, accuracy * LEAVING_MARGIN);
    const allowed = Math.max(this.profile.offRouteMeters, accuracy * ACCURACY_MARGIN);
    const isOn = snap.crossTrackMeters <= allowed;
    const isPlain = isWrongTurn || isLeaving;
    if (isOn && !isPlain) {
      const covered = fix.speedMps === null ? null : ((speedBefore + this.speed) / 2) * gapSec;
      this.along = this.blend(snap.alongMeters, covered, gapSec, accuracy);
      this.furthest = Math.max(this.furthest, this.along);
    }
    // Setting out from a car park or a courtyard is no wrong turn: before joining, only going away from the route is.
    this.nearestMeters = Math.min(this.nearestMeters, snap.crossTrackMeters);
    if (snap.crossTrackMeters <= this.profile.offRouteMeters && !isAway) this.joined = true;
    const isBackwards = this.furthest - this.along > this.profile.reverseMeters + accuracy;
    const isFollowing = this.joined ? isOn && !isPlain && !isBackwards : snap.crossTrackMeters <= this.nearestMeters + allowed;
    if (isFollowing) this.straying = null;
    else {
      this.straying ??= { atMs: fix.timestampMs, fixes: 0, plain: 0 };
      this.straying.fixes++;
      if (isPlain) this.straying.plain++;
    }
    const offRoute = this.isOffRoute(fix.timestampMs);
    const shown = isOn && !isPlain ? pointAlong(this.route.coordinates, this.cumulative, this.along) : isOn ? snap.point : position;
    this.findNext(accuracy);
    this.last = this.describe(this.along, this.nextIndex, shown, offRoute, this.hasArrived(position, accuracy, fix.timestampMs));
    return this.last;
  }

  /**
   * Where the wearer is by now, going on along the route at the speed of the
   * last fix: a fix is up to a second old when it comes, and the next one is a
   * second away. By car this also carries on through a tunnel. Null when there
   * is nothing to go by any more.
   */
  predict(nowMs: number): RouteProgress | null {
    const silentMs = nowMs - this.lastFixAtMs;
    if (!this.last || this.last.arrived) return null;
    if (!this.joined || this.straying || silentMs <= 0) return this.last;
    if (this.mode === "drive" && silentMs > this.profile.predictMs) return null;
    const isMoving = silentMs <= MOMENT_MS || this.mode !== "drive" || this.speed >= COAST_MIN_MPS;
    const aheadSec = Math.min(silentMs, isMoving ? this.profile.predictMs : MOMENT_MS) / 1000;
    // Never past the next turn: whether it was taken only GPS can tell.
    const next = this.maneuver(this.last.nextIndex)?.atMeters ?? this.total;
    const along = Math.max(this.along, Math.min(next, this.along + this.speed * aheadSec));
    return this.describe(along, this.last.nextIndex, pointAlong(this.route.coordinates, this.cumulative, along), false, false);
  }

  /** Whether the last fixes point another way than the route, though not surely yet. */
  get isStraying(): boolean {
    return this.straying !== null;
  }

  /** Meters further from the route for every meter covered lately; negative is coming back to it. */
  private drift(crossTrack: number, atMs: number): number {
    const tracks = this.crossTracks;
    tracks.push({ atMs, meters: crossTrack });
    // Keep one that is as old as the window, to compare with.
    while (tracks.length > 2 && atMs - tracks[1]!.atMs >= this.profile.leavingWindowMs) tracks.shift();
    const { atMs: sinceMs, meters } = tracks[0]!;
    if (atMs - sinceMs < this.profile.leavingWindowMs || this.speed < this.profile.headingMinMps) return 0;
    return (crossTrack - meters) / ((this.speed * (atMs - sinceMs)) / 1000);
  }

  private isJump(position: Point, accuracy: number, gapSec: number): boolean {
    if (!this.lastPosition) return false;
    const possible = this.profile.topMps * gapSec + (accuracy + this.lastPosition.accuracy) * ACCURACY_MARGIN + JUMP_SLACK_M;
    if (haversineMeters(this.lastPosition.point, position) <= possible || ++this.jumps >= JUMP_FIXES) {
      this.jumps = 0;
      return false;
    }
    return true;
  }

  /** Weigh where a fix is on the route against where the wearer must have got to by their speed, which is far steadier. */
  private blend(measured: number, covered: number | null, gapSec: number, accuracy: number): number {
    const fixVariance = Math.max(BEST_ACCURACY_M, accuracy) ** 2;
    if (covered === null || this.variance === Infinity) {
      this.variance = fixVariance;
      return measured;
    }
    const expected = this.along + covered;
    const variance = this.variance + (SPEED_ERROR_MPS * gapSec) ** 2;
    if (Math.abs(measured - expected) > GATE * Math.sqrt(variance + fixVariance)) {
      this.variance = fixVariance;
      return measured;
    }
    const gain = variance / (variance + fixVariance);
    this.variance = (1 - gain) * variance;
    return Math.max(0, Math.min(this.total, expected + gain * (measured - expected)));
  }

  private isOffRoute(atMs: number): boolean {
    if (!this.straying) return false;
    const { fixes, plain } = this.straying;
    const lasted = atMs - this.straying.atMs;
    // Someone who looked down the wrong street and is on the way back needs no other route.
    const lately = this.crossTracks.map(({ meters }) => meters);
    const isComingBack = lately[lately.length - 1]! < Math.max(...lately) - COMING_BACK_M;
    return fixes >= OFF_ROUTE_FIXES && (lasted >= this.profile.offRouteMs
      || (plain >= OFF_ROUTE_FIXES && lasted >= this.profile.leavingMs && !isComingBack));
  }

  private locate(position: Point, heading: number | null, gapSec: number): Snap {
    const penalty = (bearing: number): number =>
      heading === null ? 0 : (Math.abs(turnDegrees(bearing, heading)) / HALF_TURN_DEG) * OPPOSITE_PENALTY_M;
    const line = this.route.coordinates;
    const ahead = LOOK_AHEAD_M + this.speed * gapSec * LOOK_AHEAD_SPEED_FACTOR;
    const near = snapToLine(line, this.cumulative, position, this.along - LOOK_BACK_M, this.along + ahead, penalty);
    if (near && near.crossTrackMeters <= this.profile.offRouteMeters) return near;
    // Not where expected: perhaps a shortcut onto a later stretch, if clearly on it and going its way.
    const anywhere = snapToLine(line, this.cumulative, position, 0, Infinity, penalty);
    const isRejoining = anywhere !== null && anywhere.crossTrackMeters <= this.profile.offRouteMeters / 2
      && (heading === null || Math.abs(turnDegrees(anywhere.bearingDeg, heading)) < WRONG_TURN_DEG);
    return (isRejoining ? anywhere : near ?? anywhere)
      ?? { point: line[0]!, alongMeters: 0, crossTrackMeters: haversineMeters(position, line[0]!), bearingDeg: 0 };
  }

  private hasArrived(position: Point, accuracy: number, atMs: number): boolean {
    const remaining = this.total - this.along;
    const direct = haversineMeters(position, this.route.coordinates[this.route.coordinates.length - 1]!);
    const { arriveMeters } = this.profile;
    if (remaining <= arriveMeters && direct <= 2 * arriveMeters + accuracy) return true;
    const isLastStretch = this.nextIndex === this.route.maneuvers.length - 1;
    if (this.mode !== "drive" || !isLastStretch || remaining > PARKED_METERS || this.speed > PARKED_MPS) {
      this.stoppedSince = null;
      return false;
    }
    this.stoppedSince ??= atMs;
    return atMs - this.stoppedSince >= PARKED_MS;
  }

  private findNext(accuracy: number): void {
    const { maneuvers } = this.route;
    let next = maneuvers.findIndex((maneuver) => maneuver.atMeters > this.along - PASSED_METERS);
    if (next < 0) next = maneuvers.length - 1;
    // GPS wobbles around a turn: one that was taken comes back only once the wearer is well before it.
    const isStillTaken = next < this.nextIndex && maneuvers[next]!.atMeters - this.along < UNPASSED_METERS + accuracy;
    this.nextIndex = isStillTaken ? this.nextIndex : next;
  }

  private describe(along: number, nextIndex: number, position: Point, offRoute: boolean, arrived: boolean): RouteProgress {
    return {
      position,
      alongMeters: along,
      nextIndex,
      metersToNext: Math.max(0, this.route.maneuvers[nextIndex]!.atMeters - along),
      remainingMeters: Math.max(0, this.total - along),
      remainingSec: this.plannedSeconds(along) * this.pace,
      speedMps: this.speed,
      offRoute,
      arrived,
    };
  }

  private plannedSeconds(along: number): number {
    return this.total > 0 ? this.route.durationSec * Math.max(0, 1 - along / this.total) : 0;
  }
}
