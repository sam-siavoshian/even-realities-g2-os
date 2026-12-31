import type { AndroidNotification } from '../native/notification-types'

export const ANCS_FIRMWARE_VERSION = 16
export const ANCS_CONNECT_MESSAGE = 'Connect glasses to receive iPhone notifications.'
const MAX_ACTIVE = 128
const MAX_RESPONSE = 2048
const MAX_COMMAND = 80 // Firmware relay limit, including its 8-byte header.
const HEADER = 11
/** The iPhone's own Clear, which removes a notification there; other negative actions (declining a call) do more. */
const CLEAR_ACTION = 1
const CLEAR_ACTION_TITLE = 'Clear'
/** ANCS CategoryID of a call that is ringing (see app/ui/notification-groups.ts). */
const CATEGORY_INCOMING_CALL = 1
/** How soon to look again whether notifications that can wait may be asked about (see AncsHost.busy). */
const BUSY_RETRY_MS = 250
const read32 = (b: Uint8Array, i: number) => (b[i] | b[i+1]<<8 | b[i+2]<<16 | b[i+3]<<24) >>> 0
const le32 = (n: number) => [n & 255, n>>>8 & 255, n>>>16 & 255, n>>>24]
// NativeScript does not supply TextDecoder in every isolate.
function utf8(bytes: Uint8Array): string {
  let result = ''
  for (let i=0; i<bytes.length;) {
    const first = bytes[i]
    if (first < 128) { result += String.fromCharCode(first); i++; continue }
    const count = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0
    if (!count) { result += '\uFFFD'; i++; continue }
    let code = first & (0x7f >> count), valid = i+count <= bytes.length
    for (let j=1; j<count && valid; j++) {
      if ((bytes[i+j] & 0xc0) !== 0x80) valid = false
      else code = (code << 6) | (bytes[i+j] & 63)
    }
    if (!valid || code < (count === 2 ? 128 : count === 3 ? 2048 : 65536) ||
        code > 0x10ffff || code >= 0xd800 && code <= 0xdfff) {
      result += '\uFFFD'; i++; continue
    }
    result += String.fromCodePoint(code); i += count
  }
  return result
}
function fallbackAppName(identifier: string): string {
  return identifier.split('.').filter(Boolean).pop() || 'Unknown app'
}
function notificationDate(value: string): number | undefined {
  const parts = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(value)
  if (!parts) return undefined
  const [year,month,day,hour,minute,second] = parts.slice(1).map(Number)
  const date = new Date(year,month-1,day,hour,minute,second)
  return date.getFullYear() === year && date.getMonth() === month-1 && date.getDate() === day &&
    date.getHours() === hour && date.getMinutes() === minute && date.getSeconds() === second ? date.getTime() : undefined
}
type Source = { flags: number; category: number; revision: number; postTime: number; popup: boolean
  /** Not new, so it stays out of sight until its date says whether it was cleared earlier. */
  undated: boolean
  /** Whether the iPhone offers its own Clear for it. */
  clearable?: boolean }
type Request = { uid: number; revision: number; action?: number; metadata?: boolean; appId?: string
  /** An action that goes out although its notification has been cleared here. */
  cleared?: boolean
  /** For an action: hears once whether the iPhone took it. */
  settled?: (sent: boolean) => void }
/** What the client asks of the app around it; every part is optional. */
export type AncsHost = {
  /** App names learned in earlier sessions, by bundle ID: those apps aren't asked about again. */
  appNames?: () => Iterable<[string, string]>
  /** Whether the link is wanted for something else: notifications that don't pop up then wait. */
  busy?: () => boolean
  /** Whether notifications that don't pop up are shown anywhere. While not, they aren't asked about (see resume). */
  listed?: () => boolean
  /** When the wearer last cleared the notifications (ms): older ones stay away, whatever session they come back in. 0 for never. */
  clearedAt?: () => number
  /** Whether the wearer cleared this one by itself, in this session or an earlier one. */
  wasCleared?: (notification: AndroidNotification) => boolean
}
export type AncsState = 'disconnected' | 'starting' | 'ready' | 'unavailable'

/** Owns one phone/lens BLE session, and persists nothing itself. Firmware enforces
 * peer ownership; token/sequence checks here additionally reject stale chunks. */
export class AncsClient {
  state: AncsState = 'disconnected'
  statusMessage = ANCS_CONNECT_MESSAGE
  private resetReceived = false
  private token = 0
  private lastStartToken = 0
  private sequence = 0
  private packetKind = -1
  private fragments: number[] = []
  private response: number[] = []
  private sources = new Map<number, Source>()
  private notifications = new Map<number, AndroidNotification>()
  private appNames = new Map<string, string>()
  private maxWrite = 20
  private queue: Request[] = []
  private acknowledged = false
  private responseDone = false
  private pending: Request | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private waiting: ReturnType<typeof setTimeout> | null = null
  private revision = 0
  private disposed = true
  constructor(private readonly send: (packet: Uint8Array) => Promise<void>,
    private readonly changed: (key?: string, popup?: boolean) => void,
    private readonly log: (message: string) => void = () => {},
    private readonly host: AncsHost = {}) {}

  private status(state: AncsState, message: string): void {
    this.state = state; this.statusMessage = message; this.log(message); this.changed()
  }

  start(token: number, maxWrite = 20): void {
    this.stop(); this.disposed = false; this.token = token >>> 0 || 1
    this.maxWrite = Math.min(MAX_COMMAND, maxWrite)
    this.begin()
  }
  private begin(): void {
    if (this.disposed) return
    this.clear(); this.resetReceived = false
    // A name that is only the fallback was never answered, so it is asked for again.
    for (const [id, name] of this.host.appNames?.() ?? []) if (name !== fallbackAppName(id)) this.appNames.set(id, name)
    this.status('starting', 'Connecting to iPhone notifications…')
    this.deadline()
    const token = this.token
    this.lastStartToken = token
    void this.send(this.command(0)).catch(() => { if (token === this.token) this.recover() })
  }
  stop(message = ANCS_CONNECT_MESSAGE): void {
    this.disposed = true
    if (this.retry !== null) clearTimeout(this.retry)
    this.retry = null; this.clear(); this.token = 0
    this.status('disconnected', message)
  }
  stopCommand(): Uint8Array { return new Uint8Array([65,78,1,1,...le32(this.lastStartToken)]) }
  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    if (this.waiting !== null) clearTimeout(this.waiting)
    this.waiting = null
    const dropped = this.pending ? [this.pending, ...this.queue] : this.queue
    this.timer = null; this.sources.clear(); this.notifications.clear(); this.appNames.clear(); this.queue = []
    this.pending = null; this.response = []; this.fragments = []; this.packetKind = -1; this.sequence = 0
    for (const request of dropped) request.settled?.(false)
  }
  /** Forget what is waiting to be asked about a notification that went away. */
  private dropQueued(uid: number): void {
    const dropped = this.queue.filter(r => r.uid === uid)
    this.queue = this.queue.filter(r => r.uid !== uid)
    for (const request of dropped) request.settled?.(false)
  }
  private recover(message = 'Notification relay interrupted. Retrying…'): void {
    if (this.disposed || this.retry !== null) return
    this.clear(); this.status('unavailable', message)
    // New token rejects every queued packet/response from the previous attempt.
    this.token = (this.token + 1) >>> 0 || 1
    this.retry = setTimeout(() => { this.retry = null; this.begin() }, 5000)
  }
  private deadline(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.recover(this.state === 'starting'
      ? this.resetReceived ? 'Glasses did not finish subscribing to iPhone notifications. Retrying…'
        : 'No notification relay response. Check Share System Notifications on the right lens. Retrying…'
      : 'Notification retrieval timed out. Retrying…'), 10000)
  }
  private command(op: number, payload: number[] = []): Uint8Array {
    return new Uint8Array([65,78,1,op,...le32(this.token),...payload])
  }
  read(limit = 50): AndroidNotification[] {
    return [...this.notifications].filter(([uid]) => !this.sources.get(uid)?.undated).map(([,n]) => n).sort((a,b) => b.postTime-a.postTime).slice(0, Math.max(0,limit))
      .map(n => ({...n, lines: [...n.lines], actions: n.actions.map(a => ({...a}))}))
  }
  /** Returns whether the action was taken on; if so, `settled` hears once whether the iPhone took it. */
  action(key: string, action: number, settled?: (sent: boolean) => void): boolean {
    const notification = [...this.notifications.entries()].find(([,n]) => n.key === key)
    if (this.state !== 'ready' || this.queue.filter(r => r.action !== undefined).length >= MAX_ACTIVE || !notification || ![0,1].includes(action) ||
        !notification[1].actions.some(a => a.index === action && a.enabled)) return false
    const [uid] = notification, source = this.sources.get(uid)!
    this.queue.push({uid, revision: source.revision, action, settled}); this.pump(); return true
  }
  /** Local hide: ANCS negative action can decline a call, so Dismiss must never
   * silently translate into a destructive negative action. */
  dismiss(key: string): boolean {
    const entry = [...this.notifications.entries()].find(([,n]) => n.key === key)
    if (!entry) return false
    this.notifications.delete(entry[0]); this.sources.delete(entry[0]); this.changed(); return true
  }
  /** Clear these from the glasses, and from the iPhone too where it offers that. Returns the ones there were. */
  clearSome(keys: readonly string[]): AndroidNotification[] {
    const wanted = new Set(keys), cleared: AndroidNotification[] = []
    for (const [uid, notification] of [...this.notifications]) {
      if (!wanted.has(notification.key)) continue
      // Actions already asked for still go out; nothing more needs to be read.
      this.queue = this.queue.filter(r => r.uid !== uid || r.action !== undefined).map(r => r.uid === uid ? {...r, cleared: true} : r)
      if (this.sources.get(uid)?.clearable) this.queue.push({uid, revision: 0, action: CLEAR_ACTION, cleared: true})
      this.sources.delete(uid); this.notifications.delete(uid); cleared.push(notification)
    }
    if (cleared.length) { this.changed(); this.pump() }
    return cleared
  }
  /** Clear every notification from the glasses. The iPhone keeps its own. */
  clearAll(): boolean {
    if (!this.sources.size) return false
    this.queue = this.queue.filter(r => r.action !== undefined).map(r => ({...r, cleared: true}))
    this.sources.clear(); this.notifications.clear(); this.changed(); this.pump(); return true
  }
  receive(packet: Uint8Array): boolean {
    if (packet[0] !== 65 || packet[1] !== 78) return false
    if (this.disposed || this.state === 'unavailable' || packet.length < HEADER || packet[2] !== 1 || read32(packet,4) !== this.token) return true
    const sequence = packet[8] | packet[9]<<8, flags = packet[10], kind = packet[3]
    if (sequence !== this.sequence || flags > 3 || kind > 3 || packet.length > 244) { this.recover(); return true }
    this.sequence = (sequence + 1) & 65535
    if (flags & 1) {
      if (this.packetKind !== -1) { this.recover(); return true }
      this.packetKind = kind; this.fragments = []
    }
    if (this.packetKind !== kind || this.fragments.length + packet.length - HEADER > 512) { this.recover(); return true }
    this.fragments.push(...packet.subarray(HEADER))
    if (flags & 2) {
      const data = new Uint8Array(this.fragments); this.fragments = []; this.packetKind = -1
      if (kind === 0) {
        if (data.length !== 1 || data[0] > 3) { this.recover(); return true }
        if (data[0] === 2) { this.recover('Glasses reported a notification relay error. Retrying…'); return true }
        // Only a G1's firmware looks for ANCS itself, so only it can say the phone isn't offering it.
        if (data[0] === 3) { this.recover('iPhone is not sharing notifications with the glasses. Enable Share System Notifications in Settings → Bluetooth → right arm. Retrying…'); return true }
        if (data[0] === 0) { this.resetReceived = true; this.log('Glasses accepted notification relay START; awaiting subscription') }
        if (data[0] === 1) {
          if (this.timer !== null) clearTimeout(this.timer)
          this.timer = null; this.status('ready', 'No current iOS notifications.'); this.pump()
        }
      } else if (kind === 1) this.source(data)
      else if (kind === 2) this.attributes(data)
      else if (this.pending) {
        this.acknowledged = true
        if (this.pending.action !== undefined || this.responseDone) this.complete()
      }
    }
    return true
  }
  private source(data: Uint8Array): void {
    if (data.length !== 8 || data[0] > 2) { this.recover(); return }
    const uid = read32(data,4)
    if (data[0] === 2) {
      this.sources.delete(uid); this.notifications.delete(uid)
      this.dropQueued(uid); this.changed(); return
    }
    const old = this.sources.get(uid)
    const popup = !old && data[0] === 0 && !(data[1] & 4)
    const source: Source = {flags: data[1], category: data[2], revision: ++this.revision,
      postTime: old?.postTime ?? Date.now(), popup, undated: old ? old.undated : !popup && (this.clearedAt() > 0 || !!this.host.wasCleared)}
    this.sources.set(uid, source)
    while (this.sources.size > MAX_ACTIVE) {
      const oldest = this.sources.keys().next().value!
      this.sources.delete(oldest); this.notifications.delete(oldest)
      this.dropQueued(oldest)
    }
    this.queue = this.queue.filter(r => r.uid !== uid || r.action !== undefined)
    this.queue.push({uid, revision: source.revision}); this.pump()
  }
  private clearedAt(): number { return this.host.clearedAt?.() ?? 0 }
  /** The answer of AncsHost.listed may have changed: ask about what was left waiting. */
  resume(): void { this.pump() }
  private pump(): void {
    if (this.state !== 'ready' || this.pending) return
    while (this.queue.length) {
      let next = this.queue.findIndex(r => r.action !== undefined || this.sources.get(r.uid)?.popup)
      if (next < 0 && this.host.listed?.() === false) {
        // Already read, so an open popup may be showing it: keep it current.
        next = this.queue.findIndex(r => this.notifications.has(r.uid))
        if (next < 0) return
      }
      if (next < 0 && this.host.busy?.()) {
        this.waiting ??= setTimeout(() => { this.waiting = null; this.pump() }, BUSY_RETRY_MS)
        return
      }
      const [request] = this.queue.splice(Math.max(0, next), 1)
      if (!request.cleared && this.sources.get(request.uid)?.revision !== request.revision) { request.settled?.(false); continue }
      this.pending = request; this.response = []; this.acknowledged = this.responseDone = false; this.deadline()
      // Notification attributes use two requests, each fitting a 20-byte ATT
      // payload. App IDs cannot be fragmented by this firmware's CP relay.
      const cp = request.appId !== undefined
        ? [1,...Array.from(request.appId, c => c.charCodeAt(0)),0,0]
        : request.action === undefined
        ? request.metadata ? [0,...le32(request.uid),2,128,0,4,5,6,7] : [0,...le32(request.uid),0,1,128,0,3,0,2]
        : [2,...le32(request.uid),request.action]
      const token = this.token
      void this.send(this.command(2,cp)).catch(() => { if (token === this.token) this.recover() })
      return
    }
  }
  private attributes(data: Uint8Array): void {
    if (!this.pending || this.pending.action !== undefined) return
    if (this.response.length + data.length > MAX_RESPONSE) { this.recover(); return }
    this.response.push(...data)
    const b = new Uint8Array(this.response)
    if (!b.length) return
    const appId = this.pending.appId
    let cursor: number
    if (appId !== undefined) {
      if (b[0] !== 1) { this.recover(); return }
      const end = b.indexOf(0,1)
      if (end < 0) { if (b.length > appId.length+1) this.recover(); return }
      if (utf8(b.subarray(1,end)) !== appId) { this.recover(); return }
      cursor = end+1
    } else {
      if (b.length < 5) return
      if (b[0] !== 0 || read32(b,1) !== this.pending.uid) { this.recover(); return }
      cursor = 5
    }
    const expected = appId !== undefined ? [0] : this.pending.metadata ? [2,4,5,6,7] : [0,1,3]
    const attrs = new Map<number,string>()
    while (cursor < b.length) {
      if (cursor+3 > b.length) return
      const id = b[cursor], length = b[cursor+1] | b[cursor+2]<<8
      if (!expected.includes(id) || attrs.has(id) || length > 512) { this.recover(); return }
      if (cursor+3+length > b.length) return
      attrs.set(id,utf8(b.subarray(cursor+3,cursor+3+length))); cursor += 3+length
    }
    if (attrs.size !== expected.length) return
    const {uid,revision} = this.pending, source = this.sources.get(uid)
    if (appId !== undefined) {
      const displayName = attrs.get(0)!.trim()
      const name = displayName && displayName !== appId ? displayName : fallbackAppName(appId)
      this.appNames.set(appId,name)
      while (this.appNames.size > MAX_ACTIVE) this.appNames.delete(this.appNames.keys().next().value!)
      for (const notification of this.notifications.values()) {
        if (notification.packageName === appId) notification.appName = name
      }
    }
    if (source?.revision === revision) {
      const key = `ancs:${this.token}:${uid}`
      if (appId !== undefined) {
        this.publish(uid,source)
      } else if (this.pending.metadata) {
        const notification = this.notifications.get(uid), date = notificationDate(attrs.get(5)!)
        if (source.undated && (date !== undefined && date <= this.clearedAt()
            || notification && this.host.wasCleared?.({...notification, when: date ?? 0}))) {
          this.sources.delete(uid); this.notifications.delete(uid)
        } else if (notification) {
          source.undated = false
          notification.subText = attrs.get(2)!
          notification.when = date ?? source.postTime
          const size = attrs.get(4)!
          if (/^\d+$/.test(size) && Number.isSafeInteger(Number(size))) notification.messageSize = Number(size)
          source.clearable = !!(source.flags & 16) && attrs.get(7) === CLEAR_ACTION_TITLE
          // The iPhone's Clear is part of the glasses' own (see clearAll).
          notification.actions = [
            ...(source.flags & 8 && attrs.get(6) ? [{index:0,title:attrs.get(6)!,enabled:true}] : []),
            ...(source.flags & 16 && attrs.get(7) && !source.clearable ? [{index:1,title:attrs.get(7)!,enabled:true}] : []),
          ]
          const id = notification.packageName
          // Bundle IDs are ASCII. Reject embedded NULs/invalid IDs and use the
          // readable fallback if the entire command cannot fit either link.
          if (!this.appNames.has(id) && /^[A-Za-z0-9.-]+$/.test(id) && id.length+11 <= this.maxWrite) {
            this.queue.unshift({uid,revision,appId:id})
          } else this.publish(uid,source)
        }
      } else {
        const packageName = attrs.get(0)!, title = attrs.get(1)!, text = attrs.get(3)!
        this.notifications.set(uid,{key,packageName,appName:this.appNames.get(packageName) || fallbackAppName(packageName),title,text,bigText:text,
          subText:'',infoText:'',summaryText:'',category:String(source.category),lines:[],postTime:source.postTime,when:source.postTime,actions:[],dismissLabel:'Clear'})
        this.queue.unshift({uid,revision,metadata:true})
        // A ringing call shows as soon as it says who it is; what it can be answered with follows.
        if (source.popup && source.category === CATEGORY_INCOMING_CALL) this.publish(uid,source)
        else if (!source.undated) this.changed(key,false)
      }
    }
    this.responseDone = true
    if (this.acknowledged) this.complete()
  }
  private publish(uid: number, source: Source): void {
    const popup = source.popup; source.popup = false
    this.changed(`ancs:${this.token}:${uid}`,popup)
  }
  private complete(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    const settled = this.pending?.settled
    this.timer = null; this.pending = null; this.response = []; this.pump(); settled?.(true)
  }
}
