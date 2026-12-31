/** A global of the NativeScript iOS runtime: V8 drops the isolate's cached time zone. */
declare function __dateTimeConfigurationChangeNotification(): void

/** How often to look, for a change iOS did not announce (the app was suspended) and in workers, which get no notifications. */
const CHECK_MS = 10_000

function systemZone(): string {
  // Foundation caches it too.
  NSTimeZone.resetSystemTimeZone()
  return NSTimeZone.systemTimeZone.name
}

/**
 * Keep this isolate's local time right while the wearer travels: V8 reads the
 * time zone once and keeps it. onChange runs after a change, to repaint. Runs
 * for the isolate's lifetime.
 */
export function followTimeZone(onChange: () => void): void {
  let zone = systemZone()
  const check = (): void => {
    const now = systemZone()
    if (now === zone) return
    zone = now
    __dateTimeConfigurationChangeNotification()
    onChange()
  }
  if (NSThread.isMainThread) {
    for (const name of [NSSystemTimeZoneDidChangeNotification, UIApplicationDidBecomeActiveNotification]) {
      NSNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(name, null, NSOperationQueue.mainQueue, check)
    }
  }
  setInterval(check, CHECK_MS)
}
