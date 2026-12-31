import { LocationTracker } from './location-tracker.ios'
import { locationAccess, onLocationAccessChanged, openLocationSettings } from './location-permissions.ios'
import { addCompassListener, setCompassEnabled } from './compass.ios'
import { getDeclinationDegrees, refreshDeclination } from '../apps/compass/declination'
import { type MapsQuery, type NavigationSensorEvent, type NavigationSensorRequest } from '../apps/navigate/navigation-sensors-messages'
import { type TrackingActivity } from './location-types'
declare const FaceclawMaps: any

/**
 * With While Using permission a stream that ends behind a locked phone can't be
 * started again from the glasses, so between one route and the next it stays on
 * standby this long.
 */
const STANDBY_MS = 10 * 60_000

/** Core Location stays on main; the shared Navigate worker receives only JSON. */
export class IosNavigationSensors {
  /** The worker's stream, or 0 while none is wanted. */
  private id = 0
  private isWaitingForPhone = false
  private standbyTimer: ReturnType<typeof setTimeout> | null = null
  private tracker: LocationTracker | null = null
  private offCompass: (() => void) | null = null
  private readonly owner = 'worker:navigate'
  constructor(private readonly reply: (event: NavigationSensorEvent) => void) {}
  handle(request: NavigationSensorRequest): void {
    if (request.action === 'compass') {
      if (request.enabled && !this.offCompass) {
        refreshDeclination()
        this.offCompass = addCompassListener(event => this.reply({ kind: 'compass', event, declination: getDeclinationDegrees() }))
      } else if (!request.enabled) { this.offCompass?.(); this.offCompass = null }
      setCompassEnabled(request.enabled, this.owner)
    } else if (request.action === 'maps') {
      this.askMaps(request.query, json => this.reply({ kind: 'maps', id: request.id, json }))
    } else if (request.action === 'access') {
      onLocationAccessChanged(access => this.reply({ kind: 'access', access }))
      this.reply({ kind: 'access', access: locationAccess() })
    } else if (request.action === 'open-settings') {
      openLocationSettings()
    } else if (request.action === 'activity') {
      if (request.id === this.id) this.tracker?.setActivity(request.activity, request.effort)
    } else if (request.action === 'stop') {
      if (request.id === this.id) this.standBy()
    } else this.track(request.id, request.intervalMs, request.activity)
  }
  private track(id: number, intervalMs: number, activity: TrackingActivity = 'walk'): void {
    this.id = id
    this.endStandby()
    if (this.tracker) {
      this.tracker.setActivity(activity, 'precise')
      if (this.isWaitingForPhone) this.reply({ kind: 'waiting-for-phone', id })
      return
    }
    refreshDeclination()
    const tracker = this.tracker = new LocationTracker({
      onLocation: location => {
        if (this.tracker !== tracker) return
        this.isWaitingForPhone = false
        if (this.id) this.reply({ kind: 'location', id: this.id, location })
      },
      onError: (message, code) => {
        if (this.tracker !== tracker) return
        const failedId = this.id
        this.stopLocation()
        if (failedId) this.reply({ kind: 'error', id: failedId, message, code })
      },
      onWaitingForPhone: () => {
        if (this.tracker !== tracker) return
        this.isWaitingForPhone = true
        if (this.id) this.reply({ kind: 'waiting-for-phone', id: this.id })
      },
    })
    tracker.start(intervalMs, activity)
  }
  /** Nobody wants fixes now, but perhaps soon. */
  private standBy(): void {
    if (!this.tracker || this.isWaitingForPhone || locationAccess() !== 'in-use') { this.stopLocation(); return }
    this.id = 0
    this.tracker.setActivity('walk', 'standby')
    this.standbyTimer = setTimeout(() => this.stopLocation(), STANDBY_MS)
  }
  private endStandby(): void {
    if (this.standbyTimer !== null) clearTimeout(this.standbyTimer)
    this.standbyTimer = null
  }
  private askMaps(query: MapsQuery, answer: (json: string) => void): void {
    if (query.kind === 'search') {
      FaceclawMaps.searchLatitudeLongitudeRadiusCompletion(query.query, query.near.latitude, query.near.longitude, query.radiusMeters, answer)
      return
    }
    const { mode, from, to } = query
    if (query.kind === 'routes') FaceclawMaps.routesFromLatitudeFromLongitudeToLatitudeToLongitudeCompletion(mode, from.latitude, from.longitude, to.latitude, to.longitude, answer)
    else FaceclawMaps.travelTimeFromLatitudeFromLongitudeToLatitudeToLongitudeCompletion(mode, from.latitude, from.longitude, to.latitude, to.longitude, answer)
  }
  private stopLocation(): void {
    this.endStandby()
    this.id = 0; this.isWaitingForPhone = false
    this.tracker?.stop(); this.tracker = null
  }
  stop(): void {
    this.stopLocation()
    onLocationAccessChanged(null)
    this.offCompass?.(); this.offCompass = null
    setCompassEnabled(false, this.owner)
  }
}
