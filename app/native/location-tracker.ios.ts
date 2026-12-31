import { type LocationTrackerCallbacks, type TrackingActivity, type TrackingEffort } from './location-types'
export { type TrackedLocation, type LocationTrackerCallbacks } from './location-types'
declare const FaceclawLocationUpdates: any

/** Owned by the main-thread iOS sensor host; JSON fixes are relayed to app workers. */
export class LocationTracker {
  private native: any = null
  constructor(private readonly callbacks: LocationTrackerCallbacks) {}
  isRunning(): boolean { return this.native !== null }
  /** Core Location sets the pace: every fix is passed on, whatever the interval. */
  start(_intervalMs = 1000, activity: TrackingActivity = 'walk'): void {
    if (this.native) return
    const native = this.native = FaceclawLocationUpdates.new()
    native.eventHandler = (json: string) => {
      if (this.native !== native) return
      const event = JSON.parse(json)
      if (event.error) { this.stop(); this.callbacks.onError(event.error, event.code) }
      else if (event.waiting) this.callbacks.onWaitingForPhone?.()
      else this.callbacks.onLocation(event)
    }
    native.startTracking(activity)
  }
  setActivity(activity: TrackingActivity, effort: TrackingEffort = 'precise'): void { this.native?.changeActivityEffort(activity, effort) }
  stop(): void {
    const native = this.native; this.native = null
    native?.stop()
  }
}
