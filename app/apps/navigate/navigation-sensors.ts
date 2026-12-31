import { type LocationAccess } from '../../native/location-types'
import { type NavigationSensorEvent } from './navigation-sensors-messages'
export { LocationTracker, type TrackedLocation } from '../../native/location-tracker'
export { addCompassListener, setCompassEnabled, COMPASS_CHANGED, type CompassEvent } from '../../native/compass'
import { magneticDeclinationDegrees as calculate } from '../../native/geomagnetic'
let cached: { latitude: number; longitude: number; degrees: number | null } | null = null
export function magneticDeclinationDegrees(latitude: number, longitude: number): number | null {
  if (!cached || Math.abs(latitude - cached.latitude) > 0.5 || Math.abs(longitude - cached.longitude) > 0.5)
    cached = { latitude, longitude, degrees: calculate(latitude, longitude) }
  return cached.degrees
}

/** Android starts tracking behind a locked phone by itself, and asks for what is missing when the app opens. */
export function watchLocationAccess(_listener: (access: LocationAccess) => void): void {}
export function openLocationSettings(): void {}

/** Android delivers native callbacks directly on the worker's Looper. */
export function handleNavigationSensorEvent(_event: NavigationSensorEvent): void {}
