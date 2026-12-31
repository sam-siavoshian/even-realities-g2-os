import { type LocationAccess, type LocationErrorCode, type TrackedLocation, type TrackingActivity, type TrackingEffort } from '../../native/location-types'
import { type CompassEvent } from '../../native/compass-types'

export type MapsPoint = { latitude: number; longitude: number }
/** A question for Apple Maps, which only the main thread may ask (FaceclawMaps.h). */
export type MapsQuery =
  | { kind: 'search'; query: string; near: MapsPoint; radiusMeters: number }
  | { kind: 'routes' | 'travel-time'; mode: 'walk' | 'drive' | 'bike' | 'transit'; from: MapsPoint; to: MapsPoint }

export type NavigationSensorRequest =
  | { action: 'start'; id: number; intervalMs: number; activity?: TrackingActivity }
  | { action: 'activity'; id: number; activity: TrackingActivity; effort: TrackingEffort }
  | { action: 'stop'; id: number }
  | { action: 'compass'; enabled: boolean }
  /** Say what the phone's Settings allow, now and whenever it changes. */
  | { action: 'access' }
  | { action: 'open-settings' }
  | { action: 'maps'; id: number; query: MapsQuery }
export type NavigationSensorEvent =
  | { kind: 'location'; id: number; location: TrackedLocation }
  | { kind: 'error'; id: number; message: string; code?: LocationErrorCode }
  | { kind: 'waiting-for-phone'; id: number }
  | { kind: 'access'; access: LocationAccess }
  | { kind: 'compass'; event: CompassEvent; declination: number | null }
  /** The answer to a maps request: FaceclawMaps' JSON as it came. */
  | { kind: 'maps'; id: number; json: string }
