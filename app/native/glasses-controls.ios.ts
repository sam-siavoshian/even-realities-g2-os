import { FaceclawCommunicatorBridge } from "./faceclaw-communicator.ios";
import type { HeadUpStatus } from "./glasses-controls-types";

export type { HeadUpStatus } from "./glasses-controls-types";

/** The look-up wake on iOS: the same API as glasses-controls.ts over the running shared-Kotlin session. */

export function setHeadUpTrigger(degrees: number, original: { switch: number; angle: number } | null = null): boolean {
  const active = FaceclawCommunicatorBridge.getActive();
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
  const active = FaceclawCommunicatorBridge.getActive();
  if (!active) return null;
  try {
    return JSON.parse(active.getHeadUpStatus()) as HeadUpStatus;
  } catch (error) {
    console.warn(`getHeadUpStatus failed: ${error}`);
    return null;
  }
}
