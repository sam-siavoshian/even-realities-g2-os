/** The signs of turn-by-turn guidance, drawn at any size: bright what to do, dim the road that isn't taken. */
import type { GrayImage } from "../../graphics/image";
import type { Maneuver, Ring, Side, Turn } from "./route-types";
import { fillCircle, fillConvex, strokePath, type Dot } from "./stroke";

/** What a sign shows of a maneuver. */
export type Sign = Pick<Maneuver, "turn" | "ring">;

/** All lengths are fractions of the sign's box, with y going down. */
const LINE_WIDTH = 0.15;
const HEAD_LENGTH = 0.31;
const HEAD_HALF_WIDTH = 0.235;
/** The road before the turn, and after it up to the arrow's tip. */
const STEM_LENGTH = 0.5;
const EXIT_LENGTH = 0.5;
/** Turning back on itself, the arrow needs to get clear of the road it came by. */
const SHARP_EXIT_LENGTH = 0.74;
const SHARP_FROM_DEG = 100;
const STRAIGHT_LENGTH = 0.95;
/** How much of the corner is rounded off, and in how many pieces. */
const CORNER = 0.17;
const CURVE_STEPS = 12;
/** The road not taken, as a share of the sign's brightness; below this size in pixels it would only blur the sign. */
const GHOST = 0.3;
const GHOST_MIN_SIZE = 40;
const RADIANS = Math.PI / 180;

/** Degrees the road bends at a plain turn; right is positive. */
const BENDS: Partial<Record<Turn, number>> = {
  straight: 0, "slight-left": -45, left: -90, "sharp-left": -135, "slight-right": 45, right: 90, "sharp-right": 135,
};

type Arrow = { path: Dot[]; ghosts?: Dot[][] };

const mirrored = (path: Dot[]): Dot[] => path.map(([x, y]): Dot => [-x, y]);

/** Draw the sign for a maneuver centered in a size x size box at (x, y). */
export function drawSign(image: GrayImage, x: number, y: number, size: number, { turn, ring }: Sign, value: number): void {
  const bend = BENDS[turn];
  if (bend !== undefined) return drawArrow(image, x, y, size, { path: bendPath(bend) }, value);
  switch (turn) {
    case "roundabout":
      return drawRoundabout(image, x, y, size, ring ?? null, value);
    case "stairs":
      return drawStairs(image, x, y, size, value);
    case "arrive":
      return drawPin(image, x, y, size, value);
    case "arrive-left":
    case "arrive-right":
      return drawArrival(image, x, y, size, turn === "arrive-left" ? "left" : "right", value);
    default: {
      const [kind, side] = turn.split("-") as [keyof typeof ARROWS, Side];
      const { path, ghosts = [] } = ARROWS[kind];
      drawArrow(image, x, y, size, side === "right" ? { path, ghosts } : { path: mirrored(path), ghosts: ghosts.map(mirrored) }, value);
    }
  }
}

/** Up the road, around the bend, and on: in box fractions from the bend. */
function bendPath(bendDeg: number): Dot[] {
  if (bendDeg === 0) return [[0, STRAIGHT_LENGTH], [0, 0]];
  const out: Dot = [Math.sin(bendDeg * RADIANS), -Math.cos(bendDeg * RADIANS)];
  const length = Math.abs(bendDeg) > SHARP_FROM_DEG ? SHARP_EXIT_LENGTH : EXIT_LENGTH;
  return [[0, STEM_LENGTH + (length - EXIT_LENGTH)], ...curve([0, CORNER], [0, 0], [out[0] * CORNER, out[1] * CORNER]), [out[0] * length, out[1] * length]];
}

/** A quadratic curve. */
function curve(from: Dot, control: Dot, to: Dot): Dot[] {
  return Array.from({ length: CURVE_STEPS + 1 }, (_, i): Dot => {
    const t = i / CURVE_STEPS;
    const at = (axis: 0 | 1): number => (1 - t) ** 2 * from[axis] + 2 * t * (1 - t) * control[axis] + t ** 2 * to[axis];
    return [at(0), at(1)];
  });
}

function arc([cx, cy]: Dot, radius: number, fromDeg: number, toDeg: number): Dot[] {
  const steps = Math.max(2, Math.ceil(Math.abs(toDeg - fromDeg) / 10));
  return Array.from({ length: steps + 1 }, (_, i): Dot => {
    const angle = (fromDeg + ((toDeg - fromDeg) * i) / steps) * RADIANS;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });
}

/** Sideways from one lane to the one beside it, still heading on. */
const LANE = 0.3;
const lane = (fromX: number, toX: number): Dot[] => [
  ...curve([fromX, 0.62], [fromX, 0.5], [(fromX + toX) / 2, 0.46]), ...curve([(fromX + toX) / 2, 0.46], [toX, 0.42], [toX, 0.3]),
];
const UTURN_RADIUS = 0.21;
const RAMP_BEND = 40;
const RAMP_LENGTH = 0.58;

/** The signs with two sides, for the right. */
const ARROWS: Record<"uturn" | "keep" | "merge" | "exit", Arrow> = {
  uturn: { path: [[-UTURN_RADIUS, 0.6], ...arc([0, 0], UTURN_RADIUS, 180, 360), [UTURN_RADIUS, 0.44]] },
  // The road parts in two; the other branch is dim.
  keep: { path: [[0, 0.9], ...lane(0, LANE / 1.2), [LANE / 1.2, 0]], ghosts: [[[0, 0.62], ...lane(0, -LANE / 1.2), [-LANE / 1.2, 0.06]]] },
  // From the side into a road that goes straight on.
  merge: { path: [[-LANE, 0.9], ...lane(-LANE, 0), [0, 0]], ghosts: [[[0, 0.9], [0, 0.3]]] },
  // Off a road that goes straight on.
  exit: {
    path: [[0, 0.92], ...curve([0, 0.6], [0, 0.5], [Math.sin(RAMP_BEND * RADIANS) * 0.1, 0.5 - Math.cos(RAMP_BEND * RADIANS) * 0.1]),
      [Math.sin(RAMP_BEND * RADIANS) * RAMP_LENGTH, 0.5 - Math.cos(RAMP_BEND * RADIANS) * RAMP_LENGTH]],
    ghosts: [[[0, 0.6], [0, 0]]],
  },
};

function drawArrow(image: GrayImage, x: number, y: number, size: number, { path, ghosts = [] }: Arrow, value: number): void {
  const shown = size >= GHOST_MIN_SIZE ? ghosts : [];
  const head = arrowHead(path);
  // Centered by what is drawn, so every sign sits in the middle of its box.
  const all = [...path, ...head, ...shown.flat()];
  const middle = (axis: 0 | 1): number => (Math.min(...all.map((dot) => dot[axis])) + Math.max(...all.map((dot) => dot[axis]))) / 2;
  const [mx, my] = [middle(0), middle(1)];
  const place = ([px, py]: Dot): Dot => [x + size * (0.5 + px - mx), y + size * (0.5 + py - my)];
  for (const ghost of shown) strokePath(image, ghost.map(place), size * LINE_WIDTH, value * GHOST);
  paintArrow(image, path.map(place), head.map(place), size, value);
}

/** Tip and wings of the head at the end of a path. */
function arrowHead(path: readonly Dot[], scale = 1): Dot[] {
  const tip = path[path.length - 1]!;
  const [dx, dy] = direction(path);
  const length = HEAD_LENGTH * scale;
  const wing = HEAD_HALF_WIDTH * scale;
  const neck: Dot = [tip[0] - dx * length, tip[1] - dy * length];
  return [tip, [neck[0] - dy * wing, neck[1] + dx * wing], [neck[0] + dy * wing, neck[1] - dx * wing]];
}

function direction(path: readonly Dot[]): Dot {
  const tip = path[path.length - 1]!;
  const before = path[path.length - 2]!;
  const length = Math.hypot(tip[0] - before[0], tip[1] - before[1]);
  return [(tip[0] - before[0]) / length, (tip[1] - before[1]) / length];
}

function paintArrow(image: GrayImage, path: readonly Dot[], head: readonly Dot[], size: number, value: number): void {
  const tip = path[path.length - 1]!;
  const [dx, dy] = direction(path);
  // The line stops inside the head, whose tip stays sharp.
  const overlap = size * HEAD_LENGTH * 0.8;
  strokePath(image, [...path.slice(0, -1), [tip[0] - dx * overlap, tip[1] - dy * overlap]], size * LINE_WIDTH, value);
  fillConvex(image, head, value);
}

/** The middle of the roundabout in its box, for the exit's number. */
export const ROUNDABOUT_CENTER: Dot = [0.5, 0.56];
const RING_RADIUS = 0.195;
const RING_WIDTH = 0.11;
const RING_HEAD_SCALE = 0.85;
/** From the middle to where the road enters, and to the arrow's tip. */
const RING_ENTER = 0.44;
const RING_EXIT = 0.56;
/** An exit further around than this would lie on top of the way in. */
const RING_MAX_EXIT_DEG = 140;
/** In degrees from the right, going down: where the road enters. */
const RING_ENTRY_DEG = 90;
/** Without knowing the exit, how much of the ring the arrow goes around. */
const RING_UNKNOWN_DEG = 250;

function drawRoundabout(image: GrayImage, x: number, y: number, size: number, ring: Ring | null, value: number): void {
  const place = ([px, py]: Dot): Dot => [x + size * (ROUNDABOUT_CENTER[0] + px), y + size * (ROUNDABOUT_CENTER[1] + py)];
  const way = ring?.clockwise ? 1 : -1;
  const enter: Dot[] = [[0, RING_ENTER], [0, RING_RADIUS]];
  if (size >= GHOST_MIN_SIZE) strokePath(image, arc([0, 0], RING_RADIUS, 0, 360).map(place), size * RING_WIDTH, value * GHOST);
  if (!ring) {
    const around = arc([0, 0], RING_RADIUS, RING_ENTRY_DEG, RING_ENTRY_DEG + way * RING_UNKNOWN_DEG);
    strokePath(image, [...enter, ...around].map(place), size * RING_WIDTH, value);
    const [dx, dy] = direction(around);
    const end = around[around.length - 1]!;
    // The head sits on the ring's end, pointing the way it goes on.
    const tip: Dot = [end[0] + dx * HEAD_LENGTH * RING_HEAD_SCALE, end[1] + dy * HEAD_LENGTH * RING_HEAD_SCALE];
    fillConvex(image, arrowHead([end, tip], RING_HEAD_SCALE).map(place), value);
    return;
  }
  const exitDeg = Math.max(-RING_MAX_EXIT_DEG, Math.min(RING_MAX_EXIT_DEG, ring.exitDeg));
  const out: Dot = [Math.sin(exitDeg * RADIANS), -Math.cos(exitDeg * RADIANS)];
  // Around the way traffic goes, from the way in to the way out.
  const turn = way * exitDeg + 180;
  const path = [...enter, ...arc([0, 0], RING_RADIUS, RING_ENTRY_DEG, RING_ENTRY_DEG + way * turn), [out[0] * RING_EXIT, out[1] * RING_EXIT] as Dot];
  const head = arrowHead(path.slice(-2), RING_HEAD_SCALE);
  const base = RING_EXIT - HEAD_LENGTH * RING_HEAD_SCALE * 0.8;
  strokePath(image, [...path.slice(0, -1), [out[0] * base, out[1] * base] as Dot].map(place), size * RING_WIDTH, value);
  fillConvex(image, head.map(place), value);
}

const STAIR_STEPS = 4;

function drawStairs(image: GrayImage, x: number, y: number, size: number, value: number): void {
  const step = 0.8 / STAIR_STEPS;
  const path: Dot[] = [[x + size * 0.1, y + size * 0.9]];
  for (let i = 1; i <= STAIR_STEPS; i++) {
    const rise = y + size * (0.9 - i * step);
    path.push([x + size * (0.1 + (i - 1) * step), rise], [x + size * (0.1 + i * step), rise]);
  }
  strokePath(image, path, size * LINE_WIDTH * 0.8, value);
}

function drawPin(image: GrayImage, x: number, y: number, size: number, value: number): void {
  const center: Dot = [x + size * 0.5, y + size * 0.36];
  const radius = size * 0.32;
  fillConvex(image, [[center[0] - radius * 0.93, center[1] + radius * 0.38], [center[0] + radius * 0.93, center[1] + radius * 0.38],
    [center[0], y + size * 0.98]], value);
  fillCircle(image, center, radius, value);
  fillCircle(image, center, radius * 0.42, 0);
}

/** The pin beside the road it is on; too small for the road, just the pin. */
const ARRIVAL_PIN_SIZE = 0.74;
const ARRIVAL_ROAD_X = 0.12;

function drawArrival(image: GrayImage, x: number, y: number, size: number, side: Side, value: number): void {
  if (size < GHOST_MIN_SIZE) return drawPin(image, x, y, size, value);
  const road = x + size * (side === "left" ? 1 - ARRIVAL_ROAD_X : ARRIVAL_ROAD_X);
  strokePath(image, [[road, y + size * 0.96], [road, y + size * 0.04]], size * LINE_WIDTH, value * GHOST);
  const pin = size * ARRIVAL_PIN_SIZE;
  drawPin(image, side === "left" ? x - size * 0.06 : x + size - pin + size * 0.06, y + (size - pin) / 2, pin, value);
}
