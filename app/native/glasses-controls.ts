import type { HeadUpStatus } from "./glasses-controls-types";

export type { HeadUpStatus } from "./glasses-controls-types";

declare const com: any;

/**
 * Head-up (look-up wake) trigger on the active glasses session
 * (GlassesSessionCore.setHeadUpTrigger / getHeadUpStatus). With no session the
 * setter does nothing and the getter returns null. iOS: glasses-controls.ios.ts.
 */

function activeCommunicator(): any {
  try {
    return com.faceclaw.app.FaceclawBleCommunicator.getActive();
  } catch {
    return null;
  }
}

/**
 * Ask the session to keep the head-up trigger at `degrees` (1..90); 0 stops
 * managing it and writes back `original` (or what the session saved itself)
 * if Faceclaw changed the glasses' values.
 */
export function setHeadUpTrigger(degrees: number, original: { switch: number; angle: number } | null = null): boolean {
  const active = activeCommunicator();
  if (!active) return false;
  try {
    active.setHeadUpTrigger(Math.round(degrees), original ? original.switch : -1, original ? Math.round(original.angle) : 0);
    return true;
  } catch (error) {
    console.warn(`setHeadUpTrigger failed: ${error}`);
    return false;
  }
}

export function getHeadUpStatus(): HeadUpStatus | null {
  const active = activeCommunicator();
  if (!active) return null;
  try {
    return JSON.parse(String(active.getHeadUpStatus())) as HeadUpStatus;
  } catch (error) {
    console.warn(`getHeadUpStatus failed: ${error}`);
    return null;
  }
}
