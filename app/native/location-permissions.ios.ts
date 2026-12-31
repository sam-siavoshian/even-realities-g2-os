import { type LocationAccess } from './location-types'
declare const FaceclawLocation: any
export const locationAccess = (): LocationAccess => FaceclawLocation.shared().access()
/** One listener: Navigate's sensor host. */
export function onLocationAccessChanged(listener: ((access: LocationAccess) => void) | null): void {
  FaceclawLocation.shared().accessChanged = listener
}
export const openLocationSettings = (): void => FaceclawLocation.shared().openSettings()
export const hasLocationPermission = (): boolean => FaceclawLocation.shared().hasPermission()
export function ensureLocationPermission(): Promise<boolean> {
  return new Promise(resolve => FaceclawLocation.shared().requestPermission(resolve))
}

export function ensureFineLocationPermission(): Promise<boolean> {
  return new Promise(resolve => FaceclawLocation.shared().requestPrecisePermission(resolve))
}
