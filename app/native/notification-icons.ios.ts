import type { GrayImage } from '../graphics/image'
import { pebbleIcon } from '../graphics/pebble-icons'
import { AncsClient, ANCS_CONNECT_MESSAGE, type AncsState } from '../g2/ancs-client'
import { notificationAppIcon, notificationCategoryIcon } from './notification-app-icons'
import { notificationHash } from './notification-hash'
import { rememberNotificationSources } from './notification-sources'
import { getStringSetting, setStringSetting } from './settings-store'
import type { AndroidNotification } from './notification-types'
export type { AndroidNotification, AndroidNotificationAction } from './notification-types'
export type { NotificationIconsResult, NotificationIconResult, NotificationImageResult } from './notification-icons'

export const ALL_NOTIFICATIONS = 0x7fffffff
let active: AncsClient | null = null
const listeners = new Set<(key: string) => void>()
const popups = new Set<(key: string) => void>()
export function bindIosNotifications(client: AncsClient): void { active = client }
/** Quiet updates (the notifications already on the phone at connect) arrive several a second; listeners hear of them together. */
const QUIET_CHANGE_MS = 250
let quietChange: ReturnType<typeof setTimeout> | null = null
export function iosNotificationsChanged(key?: string, popup = false): void {
  if (key && !popup) {
    quietChange ??= setTimeout(() => { quietChange = null; notificationsChanged(key, false) }, QUIET_CHANGE_MS)
    return
  }
  if (quietChange !== null) clearTimeout(quietChange)
  quietChange = null
  notificationsChanged(key, popup)
}
function notificationsChanged(key: string | undefined, popup: boolean): void {
  const current = active
  if (current) rememberNotificationSources(current.read(ALL_NOTIFICATIONS))
  for (const listener of listeners) listener(key ?? '')
  if (popup && key) for (const listener of popups) listener(key)
}
export function onIosNotificationPopup(listener: (key: string) => void): () => void {
  popups.add(listener); return () => { popups.delete(listener) }
}
let openLists = 0
/** Whether something lists every notification. While nothing does, only new ones are read from the iPhone. */
export function notificationListOpen(): boolean { return openLists > 0 }
/** Call when a list of every notification opens; the result closes it. */
export function openNotificationList(): () => void {
  openLists++
  active?.resume()
  let open = true
  return () => { if (open) openLists--; open = false }
}
export function iosNotificationMessage(): string { return active?.statusMessage ?? ANCS_CONNECT_MESSAGE }
export function iosNotificationState(): AncsState { return active?.state ?? 'disconnected' }
export function readActiveNotifications(maxNotifications = 50) { return active?.read(maxNotifications) ?? [] }
/** `settled` hears once whether the action was sent, which can take a few seconds. */
export function invokeNotificationAction(key: string, index: number, settled: (sent: boolean) => void): void {
  if (!active?.action(key, index, settled)) settled(false)
}
export function dismissNotification(key: string): boolean { return active?.dismiss(key) ?? false }
const CLEARED_AT_KEY = 'notifications.clearedAtMs'
/** When the wearer last cleared the notifications (ms since the epoch), or 0. */
export function notificationsClearedAt(): number { return Number(getStringSetting(CLEARED_AT_KEY, '0')) || 0 }
/**
 * Clear everything from the glasses, for good. The iPhone sends all it still
 * shows again at each connection, so the time is kept. Notifications that
 * come later show as usual.
 */
export function clearAllNotifications(): boolean {
  const cleared = active?.clearAll() ?? false
  if (cleared) {
    setStringSetting(CLEARED_AT_KEY, String(Date.now()))
    setStringSetting(CLEARED_KEY, '[]')
  }
  return cleared
}
const CLEARED_KEY = 'notifications.cleared'
/** Twice what the iPhone can have waiting (ancs-client.ts MAX_ACTIVE); the oldest are forgotten first. */
const MAX_CLEARED = 256
/** Which notification was cleared, as a hash: what it said isn't kept. */
type Cleared = { id: string; at: number }
function readCleared(): Cleared[] {
  try {
    const saved: unknown = JSON.parse(getStringSetting(CLEARED_KEY, '[]'))
    return Array.isArray(saved) ? saved.filter((c): c is Cleared => typeof c?.id === 'string' && typeof c.at === 'number') : []
  } catch { return [] }
}
/** Clear these for good, from the iPhone too where it offers that. */
export function clearNotifications(keys: readonly string[]): boolean {
  const cleared = active?.clearSome(keys) ?? []
  if (!cleared.length) return false
  const at = Date.now()
  setStringSetting(CLEARED_KEY, JSON.stringify([...readCleared(), ...cleared.map(n => ({ id: notificationHash(n), at }))].slice(-MAX_CLEARED)))
  return true
}
/** Whether this one, back from the iPhone, was cleared by itself. The same words sent again later are new. */
export function wasNotificationCleared(notification: AndroidNotification): boolean {
  const saved = readCleared()
  if (!saved.length) return false
  const id = notificationHash(notification)
  return saved.some(c => c.id === id && notification.when <= c.at)
}
export function onAndroidNotificationPosted(listener: (key: string) => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener) }
}
// ANCS removals carry no key and already reach the posted listeners above
// (they hear every change), and an open popup closes on the repaint that follows.
export function onAndroidNotificationRemoved(_listener: (key: string) => void): () => void { return () => {} }
export function onAndroidNotificationsChanged(listener: () => void): () => void { return onAndroidNotificationPosted(listener) }
// ANCS does not provide app icons, so show a bundled Pebble icon for the
// source app (by bundle ID or display name), else for the notification's
// ANCS category. Never fetch notification sources or content from a
// third-party icon service.
function notificationIcon(notification: AndroidNotification): GrayImage {
  const name = notificationAppIcon(notification.packageName, notification.appName) ?? notificationCategoryIcon(notification.category)
  return pebbleIcon(name).clone()
}
export function readActiveNotificationIcons(maxIcons: number, _allowStale: boolean) {
  // One icon per source, standing for its first notification.
  const sources = new Map<string, AndroidNotification>()
  for (const n of readActiveNotifications(ALL_NOTIFICATIONS)) if (!sources.has(n.packageName)) sources.set(n.packageName, n)
  const shown = Array.from(sources.values()).slice(0,Math.max(0,maxIcons))
  return {icons: shown.map(notificationIcon),keys: shown.map(n => n.key),stale:false}
}
export function readNotificationIconByKey(key: string, _allowStale: boolean) {
  const notification = readActiveNotifications(ALL_NOTIFICATIONS).find(n => n.key === key)
  return {icon: notification ? notificationIcon(notification) : null,stale:false}
}
// ANCS carries no attachments, avatars or custom layouts.
export function readNotificationPicture(_notification: AndroidNotification, _maxWidth: number, _maxHeight: number, _allowStale: boolean) {
  return {image: null,stale:false}
}
export function readNotificationLargeIcon(_notification: AndroidNotification, _size: number, _allowStale: boolean) {
  return {image: null,stale:false}
}
export function readNotificationCustomView(_notification: AndroidNotification, _maxWidth: number, _maxHeight: number, _allowStale: boolean) {
  return {image: null,stale:false}
}
