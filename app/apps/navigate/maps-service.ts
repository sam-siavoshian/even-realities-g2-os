/** Places and routes from Mapbox, with the token from Settings (Android; iOS uses Apple Maps, see maps-service.ios.ts). */
import { fetchRoute, geocodeForward, isMapboxConfigured, type Route as MapboxRoute, type RouteProfile } from "../../native/mapbox";
import { feedText } from "./feed-text";
import { cumulativeMeters, haversineMeters, ringAt, snapToLine } from "./geo";
import { NavigateError } from "./navigate-error";
import type { Maneuver, Place, Point, RoadMode, Route, Side, Turn } from "./route-types";

const PROFILES: Record<RoadMode, RouteProfile> = { walk: "walking", bike: "cycling", drive: "driving" };
const SEARCH_LIMIT = 8;

export function mapsProblem(): NavigateError | null {
  return isMapboxConfigured() ? null : new NavigateError("needs-token");
}

const at = ([longitude, latitude]: Point) => ({ longitude, latitude });

export async function searchPlaces(query: string, near: Point): Promise<Place[]> {
  const found = await geocodeForward(query, at(near), SEARCH_LIMIT);
  return found.map((place) => ({
    name: feedText(place.name),
    address: feedText(place.placeFormatted),
    longitude: place.longitude,
    latitude: place.latitude,
    distanceMeters: place.distanceMeters ?? haversineMeters(near, [place.longitude, place.latitude]),
  }));
}

export async function findRoutes(from: Point, to: Point, mode: RoadMode): Promise<Route[]> {
  return [fromMapbox(await fetchRoute(at(from), at(to), PROFILES[mode]))];
}

/** Mapbox has no public transport; the mode shows its time once its own trips are in. */
export async function transitSeconds(_from: Point, _to: Point): Promise<number> {
  throw new NavigateError("no-route");
}

export async function roadSeconds(from: Point, to: Point, mode: RoadMode): Promise<number> {
  return (await fetchRoute(at(from), at(to), PROFILES[mode])).durationSec;
}

const MODIFIERS: Record<string, Turn> = {
  uturn: "uturn-left", "sharp left": "sharp-left", left: "left", "slight left": "slight-left",
  straight: "straight", "slight right": "slight-right", right: "right", "sharp right": "sharp-right",
};
const ROUNDABOUTS = new Set(["roundabout", "rotary", "roundabout turn"]);
/** Told with the roundabout they end. */
const ROUNDABOUT_EXITS = new Set(["exit roundabout", "exit rotary"]);

/** What a Mapbox maneuver asks for; "straight" when there is nothing to do. */
export function turnFromMapbox(type: string, modifier: string): Turn {
  const side: Side | null = modifier.endsWith("left") ? "left" : modifier.endsWith("right") ? "right" : null;
  if (type === "arrive") return side ? `arrive-${side}` : "arrive";
  if (ROUNDABOUTS.has(type)) return "roundabout";
  if (ROUNDABOUT_EXITS.has(type)) return "straight";
  if (type === "merge") return `merge-${side ?? "left"}`;
  if (type === "off ramp" || type === "on ramp") return `exit-${side ?? "right"}`;
  if (type === "fork" && side) return `keep-${side}`;
  return MODIFIERS[modifier] ?? "straight";
}

/** Mapbox maneuvers start their step, and some only name a road that goes on straight. */
export function fromMapbox(route: MapboxRoute): Route {
  const cumulative = cumulativeMeters(route.coordinates);
  const total = cumulative[cumulative.length - 1]!;
  const maneuvers: Maneuver[] = [];
  let reached = 0;
  let arrival: Turn = "arrive";
  for (const step of route.steps) {
    const type = step.maneuverType;
    if (type === "arrive") arrival = turnFromMapbox(type, step.maneuverModifier);
    if (type === "depart" || type === "arrive") continue;
    const snap = snapToLine(route.coordinates, cumulative, step.location, reached);
    if (!snap) continue;
    reached = snap.alongMeters;
    const turn = turnFromMapbox(type, step.maneuverModifier);
    if (turn === "straight") continue;
    const ring = turn === "roundabout" ? ringAt(route.coordinates, cumulative, snap.alongMeters) : null;
    maneuvers.push({ atMeters: snap.alongMeters, turn, street: feedText(step.name), exit: turn === "roundabout" ? step.exit : null, ...(ring && { ring }) });
  }
  maneuvers.push({ atMeters: total, turn: arrival, street: "", exit: null });
  return {
    name: "", distanceMeters: route.distanceMeters, durationSec: route.durationSec,
    coordinates: route.coordinates, maneuvers, tolls: false,
  };
}
