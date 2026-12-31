import type { TrackedLocation, TrackingActivity, TrackingEffort } from "../../native/location-types";
import { isArrival, TURN_LABELS } from "./instruction";
import { toNavigateError } from "./navigate-error";
import type { Sign } from "./maneuver-icons";
import { RouteFollower, type RouteProgress } from "./route-follower";
import type { Maneuver, Place, RoadMode, Route, Turn } from "./route-types";
import { fixPoint, pointOf, Retry, type Guidance, type StepRow, type Trip, type TripLine, type TripServices } from "./trip";
import { followsClosely, isCalm, turnStage, type TurnStage } from "./turn-alert";
import type { RideLeg } from "./transit";

/** GPS ticks every second: silent this long is a tunnel, or worse. */
const NO_GPS_AFTER_MS = 15_000;
/** GPS that comes and goes is told once in this long. */
const NO_GPS_AGAIN_MS = 60_000;
/** At least this long between two new routes, so a wearer finding their own way isn't fought over every corner. */
const REROUTE_INTERVAL_MS = 6_000;
/** The distance counts down between fixes: quickly with a turn coming up, else as often as it can be seen to change. */
const NEAR_TICK_MS = 250;
const FAR_TICK_MS = 1_000;
/** With the next turn further off than this, a rougher position will do; back to the best in good time. */
const RELAX_FROM_SEC = 180;
const RELAX_UNTIL_SEC = 120;
/** GPS moving the wearer back by less than this doesn't make the distance count up again. */
const COUNT_UP_FROM_M = 15;
/** Instead it counts down at this share of the pace until the wearer has caught up. */
const CATCH_UP_PACE = 0.5;
/** Standing still for longer than at any traffic light: the turn ahead can wait, and is told again on moving off. */
const REST_AFTER_MS = 120_000;
const STILL_MPS = 0.5;
/** How often a drive's arrival time is asked again for the traffic there is now. */
const TRAFFIC_INTERVAL_MS = 4 * 60_000;
const MAX_STEPS = 40;

const signOf = ({ turn, ring }: Maneuver): Sign => (ring ? { turn, ring } : { turn });

/** A trip on foot, by bike or by car; also each walk of a trip by public transport. */
export class RoadTrip implements Trip {
  private follower: RouteFollower;
  private progress: RouteProgress | null = null;
  private lastFix: TrackedLocation | null = null;
  private stopped = false;
  /** The turn and how near it was when the wearer was last told. */
  private told = "";
  private stage: TurnStage = "far";
  /** The distance on show, for the maneuver it counts down to. */
  private shown = { instruction: "", meters: Infinity };
  private routes = 0;
  private isAstray = false;
  private isRelaxed = false;
  private stillSinceMs: number | null = null;
  private silenceToldMs = -Infinity;
  private isSilent = false;
  private readonly reroute: Retry;
  private readonly traffic: Retry;
  private readonly startedAtMs: number;
  arrived = false;
  /** The ride this walk leads to, to keep its time in sight. */
  ride: RideLeg | null = null;

  constructor(readonly destination: Place, readonly mode: RoadMode, route: Route, private readonly services: TripServices) {
    this.follower = new RouteFollower(route, mode);
    this.reroute = new Retry(REROUTE_INTERVAL_MS, services.now);
    this.traffic = new Retry(TRAFFIC_INTERVAL_MS, services.now);
    this.startedAtMs = services.now();
  }

  get activity(): TrackingActivity {
    return this.mode;
  }

  get effort(): TrackingEffort {
    return this.isRelaxed ? "relaxed" : "precise";
  }

  get instruction(): string {
    return this.arrived ? "arrived" : this.progress?.offRoute ? "off-route" : `${this.routes}:${this.progress?.nextIndex ?? 0}`;
  }

  get tickMs(): number {
    return this.isCalm() ? FAR_TICK_MS : NEAR_TICK_MS;
  }

  /** Seconds and meters left, or the whole route before the first fix. */
  get remaining(): { sec: number; meters: number } {
    const { route } = this.follower;
    return { sec: this.progress?.remainingSec ?? route.durationSec, meters: this.progress?.remainingMeters ?? route.distanceMeters };
  }

  onFix(fix: TrackedLocation): void {
    if (this.arrived || this.stopped) return;
    this.lastFix = fix;
    this.isSilent = false;
    const progress = this.follower.update(fix);
    if (!progress) return;
    if (progress.arrived) {
      this.progress = progress;
      this.arrived = true;
      this.services.alert();
    } else if (progress.offRoute) {
      this.progress = progress;
      if (!this.isAstray && this.follower.isJoined) this.services.alert();
      this.isAstray = true;
      // From a position the follower didn't trust, the new route could start streets away.
      if (this.follower.lastFixAtMs === fix.timestampMs) void this.findNewRoute(fix);
    } else {
      this.isAstray = false;
      // The fix is a moment old already.
      this.advance(this.follower.predict(this.services.now()) ?? progress);
    }
    this.services.changed();
  }

  tick(): void {
    if (this.arrived || this.stopped) return;
    const progress = this.progress?.offRoute ? null : this.follower.predict(this.services.now());
    if (progress) this.advance(progress);
    if (this.silentMs() > NO_GPS_AFTER_MS) this.tellSilence();
    // The first estimate is as fresh as the route; ask again only once it has aged.
    if (this.mode === "drive" && this.lastFix && !this.progress?.offRoute
      && this.services.now() - this.startedAtMs >= TRAFFIC_INTERVAL_MS) void this.refreshTraffic(this.lastFix);
  }

  guidance(): Guidance {
    if (this.arrived) return { kind: "arrived" };
    const { progress } = this;
    if (progress?.offRoute) {
      return { kind: "message", title: "Off route", hint: this.reroute.error ? this.reroute.error.title : "Finding a new way" };
    }
    const index = progress?.nextIndex ?? 0;
    const maneuver = this.follower.maneuver(index)!;
    const after = this.follower.maneuver(index + 1);
    const speed = progress?.speedMps ?? 0;
    const isClose = after !== null && followsClosely(this.mode, after.atMeters - maneuver.atMeters, speed);
    const { sec, meters } = this.remaining;
    return {
      kind: "turn", mode: this.mode, sign: signOf(maneuver), exit: maneuver.exit,
      meters: progress ? this.shown.meters : maneuver.atMeters,
      label: this.label(maneuver.turn, maneuver.street),
      following: isClose ? signOf(after) : null,
      isCalm: this.isCalm(),
      remainingMeters: meters, remainingSec: sec, ride: this.ride,
      note: this.silentMs() > NO_GPS_AFTER_MS ? "No GPS" : "",
    };
  }

  steps(): StepRow[] {
    const from = this.progress?.nextIndex ?? 0;
    let at = this.progress?.alongMeters ?? 0;
    return this.follower.route.maneuvers.slice(from, from + MAX_STEPS).map((maneuver): StepRow => {
      const meters = Math.max(0, maneuver.atMeters - at);
      at = maneuver.atMeters;
      return { kind: "turn", sign: signOf(maneuver), label: this.label(maneuver.turn, maneuver.street), meters };
    });
  }

  line(): TripLine {
    const { route } = this.follower;
    return {
      coordinates: route.coordinates,
      alongMeters: this.progress?.alongMeters ?? 0,
      marks: this.follower.turnPoints,
      position: this.progress?.position ?? (this.lastFix ? fixPoint(this.lastFix) : route.coordinates[0]!),
    };
  }

  needsAttention(): boolean {
    return !this.arrived && this.stage !== "far" && !this.progress?.offRoute && !this.isResting();
  }

  isCalm(): boolean {
    const { progress } = this;
    if (!progress || progress.offRoute || this.isResting()) return true;
    return this.stage === "far" && !this.follower.isStraying && isCalm(this.mode, progress.metersToNext, progress.speedMps);
  }

  stop(): void {
    this.stopped = true;
  }

  private label(turn: Turn, street: string): string {
    return isArrival(turn) ? this.destination.name : street || TURN_LABELS[turn];
  }

  private silentMs(): number {
    return this.services.now() - Math.max(this.follower.lastFixAtMs, this.startedAtMs);
  }

  /** Further along the route, by GPS or by the speed there was. */
  private advance(progress: RouteProgress): void {
    const coveredMeters = Math.max(0, progress.alongMeters - (this.progress?.alongMeters ?? progress.alongMeters));
    this.progress = progress;
    const { instruction } = this;
    const { metersToNext } = progress;
    const isSame = this.shown.instruction === instruction;
    const isWobble = isSame && metersToNext > this.shown.meters && metersToNext - this.shown.meters < COUNT_UP_FROM_M;
    this.shown = { instruction, meters: isWobble ? Math.max(0, this.shown.meters - coveredMeters * CATCH_UP_PACE) : metersToNext };
    this.relax(progress);
    this.noteRest(progress.speedMps);
    this.tellTurn(progress, isSame);
  }

  private noteRest(speedMps: number): void {
    if (speedMps < STILL_MPS) this.stillSinceMs ??= this.services.now();
    else {
      if (this.isResting()) this.told = "";
      this.stillSinceMs = null;
    }
  }

  private isResting(): boolean {
    return this.stillSinceMs !== null && this.services.now() - this.stillSinceMs > REST_AFTER_MS;
  }

  private relax({ metersToNext, speedMps }: RouteProgress): void {
    const seconds = metersToNext / Math.max(speedMps, 1);
    this.isRelaxed = !this.follower.isStraying && seconds > (this.isRelaxed ? RELAX_UNTIL_SEC : RELAX_FROM_SEC);
  }

  private tellTurn(progress: RouteProgress, isSameTurn: boolean): void {
    const stage = turnStage(this.mode, progress.metersToNext, progress.speedMps);
    // Slowing down for a turn that was told doesn't take it back; only driving well away from it does.
    const isStillNear = isSameTurn && this.stage !== "far" && !isCalm(this.mode, progress.metersToNext, progress.speedMps);
    this.stage = stage === "far" && isStillNear ? "soon" : stage;
    if (this.stage === "far") return;
    const telling = `${this.instruction}:${this.stage}`;
    // Once "now", a wobble back to "soon" is no news.
    if (telling === this.told || (this.stage === "soon" && this.told === `${this.instruction}:now`)) return;
    this.told = telling;
    this.services.alert();
  }

  private tellSilence(): void {
    if (this.isSilent) return;
    this.isSilent = true;
    const now = this.services.now();
    if (now - this.silenceToldMs < NO_GPS_AGAIN_MS) return;
    this.silenceToldMs = now;
    this.services.alert();
  }

  private findNewRoute(fix: TrackedLocation): Promise<void> {
    return this.reroute.run(async () => {
      const [route] = await this.services.findRoutes(fixPoint(fix), pointOf(this.destination), this.mode);
      if (this.stopped || !route) return;
      const hasLeft = this.follower.isJoined;
      this.follower = new RouteFollower(route, this.mode);
      this.routes++;
      this.isAstray = false;
      this.told = "";
      this.stage = "far";
      this.progress = null;
      const progress = this.follower.update(this.lastFix ?? fix);
      if (progress) this.advance(this.follower.predict(this.services.now()) ?? progress);
      // News only to someone who was following the last one.
      if (hasLeft) this.services.alert();
      this.services.changed();
    }, toNavigateError);
  }

  private refreshTraffic(fix: TrackedLocation): Promise<void> {
    const { follower } = this;
    return this.traffic.run(async () => {
      follower.setRemainingSeconds(await this.services.roadSeconds(fixPoint(fix), pointOf(this.destination), this.mode));
    }, toNavigateError);
  }
}
