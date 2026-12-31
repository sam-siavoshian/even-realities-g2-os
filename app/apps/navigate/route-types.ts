/** What the Navigate app calls places, routes and turns, whichever service they came from. */

/** [longitude, latitude] */
export type Point = [number, number];

/** Ways to get somewhere that follow a road or path all the way. */
export type RoadMode = "walk" | "bike" | "drive";
export type TravelMode = RoadMode | "transit";
export const TRAVEL_MODES: readonly TravelMode[] = ["walk", "transit", "drive", "bike"];

export type Place = {
  name: string;
  /** Street and town, "" when unknown. */
  address: string;
  longitude: number;
  latitude: number;
  /** Straight-line meters from the wearer, or null. */
  distanceMeters: number | null;
};

export type Side = "left" | "right";
/** Everything there is to do on a route; each has its icon (maneuver-icons.ts) and its words (instruction.ts). */
export type Turn =
  | "straight" | Side | `slight-${Side}` | `sharp-${Side}` | `uturn-${Side}`
  /** One of two roads that part; a road joined; a ramp or exit off the road. */
  | `keep-${Side}` | `merge-${Side}` | `exit-${Side}`
  | "roundabout" | "stairs"
  /** The place itself, and the side of the road it is on. */
  | "arrive" | `arrive-${Side}`;

/** How a roundabout is gone around. */
export type Ring = {
  /** Which way it is left compared to the way it is entered: 0 is straight on, right is positive. */
  exitDeg: number;
  /** Where traffic keeps left. */
  clockwise: boolean;
};

export type Maneuver = {
  /** How far along the route it happens. */
  atMeters: number;
  turn: Turn;
  /** What to look for: the street turned onto, or the exit and where it leads. "" when it has no name. */
  street: string;
  /** Roundabout exit, counted from where it is entered. */
  exit: number | null;
  /** For a roundabout whose shape is known. */
  ring?: Ring;
};

export type Route = {
  /** The road that tells this route from the others, e.g. "Pine St". */
  name: string;
  distanceMeters: number;
  durationSec: number;
  coordinates: Point[];
  /** In order; the last one is the arrival. */
  maneuvers: Maneuver[];
  tolls: boolean;
};
